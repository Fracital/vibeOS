// python3 in dsh runs on a Pyodide of its own in a worker. Dusk's python.*
// calls load Pyodide on the page's main thread, where code that never awaits
// (`while True: pass`) froze the whole page and ^C could not reach it. The
// worker's Pyodide watches an interrupt buffer the page shares with it, so
// vibe.py.kill raises KeyboardInterrupt in a busy loop too. Every python.*
// call Dusk gives a process is replaced here, so Dusk's own Pyodide never
// loads.
//
// vibe.py.start streams the run's writes as they come: the shell drains them
// with vibe.py.read while it waits with vibe.py.wait. python.exec answers the
// whole output when the code ends, as Dusk's did.
import type { ProcessManager } from '@nightnetwork/dusk';
import type { IpcFunc, IpcReply, IpcTable } from './guestVfs';
import { assetUrl } from './types';
import { registerProcessSignal } from './processSignalDisposition';

interface Result {
	stdout: number[];
	stderr: number[];
	exitCode: number;
}
interface Run {
	pid: number;
	releaseSignal?: () => void;
	tty?: IpcTable;
	stdout: Uint8Array[];
	stderr: Uint8Array[];
	killed: boolean;
	result?: Result;
	finish?: () => void;
}
type ToWorker =
	| { type: 'init'; loader: string; interrupt?: Int32Array }
	| { type: 'run'; id: number; code: string; argv: string[]; stdin: string; scriptPath?: string; cwd?: string; tty?: boolean[] }
	| { type: 'call'; id: number; op: 'version' | 'writeFile' | 'readFile'; path?: string; data?: unknown };
type FromWorker =
	| { type: 'tty'; id:number; fd:number; op:'read'|'write'|'ioctl'; request?:number; size:number; shared:SharedArrayBuffer }
	| { type: 'ready' }
	| { type: 'failed'; error: string }
	| { type: 'out'; id: number; fd: 1 | 2; bytes: Uint8Array }
	| { type: 'done'; id: number; exitCode: number; stderr: string }
	| { type: 'reply'; id: number; value?: unknown; error?: string };

// The worker's whole program. It is turned into source text (workerSource), so
// it names nothing outside itself.
const workerMain = (): void => {
	interface PyProxy {
		destroy?(): void;
	}
	interface Py {
		version: string;
		FS: {
			analyzePath(path: string): { exists: boolean };
			mkdirTree(path: string): void;
			writeFile(path: string, data: unknown): void;
			readFile(path: string, options: { encoding: 'utf8' }): string | Uint8Array;
		};
		setStdin(options: { read(buffer: Uint8Array): number; isatty?:boolean }): void;
		setStdout(options: { write(buffer: Uint8Array): number; isatty?:boolean }): void;
		setStderr(options: { write(buffer: Uint8Array): number; isatty?:boolean }): void;
		setInterruptBuffer(buffer: Int32Array): void;
		pyimport(name: string): { last_exc?: { code: unknown } & PyProxy; stdout: { flush(): void }; stderr: { flush(): void } };
		runPython(code: string): unknown;
		runPythonAsync(code: string): Promise<unknown>;
	}
	const scope = globalThis as unknown as {
		postMessage(message: unknown, transfer?: Transferable[]): void;
		vibeImport(url: string): Promise<unknown>;
		addEventListener(type: string, listener: (event: Event & { error?: unknown; reason?: unknown }) => void): void;
	};
	// Pyodide's event loop raises SystemExit and KeyboardInterrupt (BaseExceptions
	// asyncio does not keep) once more from its own callback, after the run has
	// already ended with them; that copy is not a failure of anything
	const isExit = (error: unknown): boolean => /^(SystemExit|KeyboardInterrupt)$/.test(String((error as { type?: unknown } | null)?.type));
	scope.addEventListener('error', (event) => isExit(event.error) && event.preventDefault());
	scope.addEventListener('unhandledrejection', (event) => isExit(event.reason) && event.preventDefault());
	let py: Py | undefined;
	let interrupt: Int32Array | undefined;
	let current = 0;
	let queue: Promise<unknown> = Promise.resolve();
	const out = (fd: 1 | 2) => ({
		write(buffer: Uint8Array): number {
			// Pyodide reuses the buffer for the next write
			const bytes = buffer.slice();
			scope.postMessage({ type: 'out', id: current, fd, bytes }, [bytes.buffer]);
			return buffer.length;
		},
	});
	const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
	// SystemExit ends the process with its code, as CPython does: None is 0, an
	// int is its low byte, anything else is printed to stderr with status 1
	const exitStatus = (python: Py): [number, string] => {
		const exc = python.pyimport('sys').last_exc;
		const code = exc?.code;
		exc?.destroy?.();
		if (code === undefined || code === null) return [0, ''];
		if (typeof code === 'boolean') return [Number(code), ''];
		if (typeof code === 'number') return [code & 255, ''];
		if (typeof code === 'bigint') return [Number(code & 255n), ''];
		const text = String(code);
		(code as PyProxy).destroy?.();
		return [1, text + '\n'];
	};
	// Pyodide's libc performs synchronous read/write. Only the interpreter
	// worker waits; its owning page forwards requests to the real kernel fd.
	const ttyCall=(fd:number,op:'read'|'write'|'ioctl',buffer:Uint8Array,request?:number):number=>{
		const size=Math.min(buffer.length,65536);
		if(op==='read'&&size===0)return 0;
		const shared=new SharedArrayBuffer(8+size);
		const header=new Int32Array(shared,0,2),data=new Uint8Array(shared,8);
		if(op!=='read')data.set(buffer.subarray(0,size));
		scope.postMessage({type:'tty',id:current,fd,op,request,size,shared});
		while(Atomics.load(header,0)===0)Atomics.wait(header,0,0);
		const n=Atomics.load(header,1);
		if(n<0)throw Error('tty errno '+(-n));
		if(op!=='write')buffer.set(data.subarray(0,n));
		return n;
	};
	const run = async (python: Py, m: Extract<ToWorker, { type: 'run' }>): Promise<void> => {
		current = m.id;
		let exitCode = 0;
		let stderr = '';
		try {
			const tty=m.tty;
			python.setStdin({read:tty?.[0]?buffer=>ttyCall(0,'read',buffer):()=>0,isatty:!!tty?.[0]});
			python.setStdout(tty?.[1]?{write:buffer=>ttyCall(1,'write',buffer),isatty:true}:out(1));
			python.setStderr(tty?.[2]?{write:buffer=>ttyCall(2,'write',buffer),isatty:true}:out(2));
			// Use the interpreter's real descriptor stream for a tty; retain
			// the old StringIO only for captured, noninteractive input.
			python.runPython(
				`\nimport sys, io\nsys.argv = ${JSON.stringify(m.argv)}\nsys.stdin = ${m.tty?.[0]?'sys.__stdin__':'io.StringIO('+JSON.stringify(m.stdin)+')'}\n${m.cwd ? `import os as _os\ntry:\n _os.makedirs(${JSON.stringify(m.cwd)}, exist_ok=True); _os.chdir(${JSON.stringify(m.cwd)})\nexcept Exception: pass\n` : ''}${m.scriptPath ? `__file__ = ${JSON.stringify(m.scriptPath)}` : ''}\n`
			);
			await python.runPythonAsync(m.code);
		} catch (error) {
			if ((error as { type?: unknown }).type === 'SystemExit') [exitCode, stderr] = exitStatus(python);
			else if ((error as {type?:unknown}).type === 'KeyboardInterrupt') (exitCode=130), (stderr=message(error)+'\n');
			else (exitCode = 1), (stderr = message(error) + '\n');
		}
		try {
			const sys = python.pyimport('sys');
			sys.stdout.flush();
			sys.stderr.flush();
		} catch {
			// a closed or replaced sys.stdout has nothing more to give
		}
		// a ^C that came after the code ended must not reach the next run
		if (interrupt) Atomics.store(interrupt, 0, 0);
		scope.postMessage({ type: 'done', id: m.id, exitCode, stderr });
	};
	const call = (python: Py, m: Extract<ToWorker, { type: 'call' }>): void => {
		try {
			let value: unknown;
			if (m.op === 'version') value = { version: String(python.runPython("__import__('platform').python_version()")) };
			else if (m.op === 'writeFile') {
				const path = String(m.path);
				const parent = path.substring(0, path.lastIndexOf('/'));
				if (parent && !python.FS.analyzePath(parent).exists) python.FS.mkdirTree(parent);
				python.FS.writeFile(path, m.data);
				value = { ok: true };
			} else {
				const raw = python.FS.readFile(String(m.path), { encoding: 'utf8' });
				value = { data: typeof raw === 'string' ? raw : new TextDecoder().decode(raw) };
			}
			scope.postMessage({ type: 'reply', id: m.id, value });
		} catch (error) {
			scope.postMessage({ type: 'reply', id: m.id, error: message(error) });
		}
	};
	scope.addEventListener('message', (event) => {
		const m = (event as MessageEvent<ToWorker>).data;
		if (m.type === 'init') {
			interrupt = m.interrupt;
			void (async () => {
				try {
					const loader = (await scope.vibeImport(m.loader)) as { loadPyodide(options: { indexURL: string }): Promise<Py>; version: string };
					// where Dusk's python.* calls load it from
					const python = await loader.loadPyodide({ indexURL: 'https://cdn.jsdelivr.net/pyodide/v' + loader.version + '/full/' });
					python.setStdout(out(1));
					python.setStderr(out(2));
					if (interrupt) python.setInterruptBuffer(interrupt);
					py = python;
					scope.postMessage({ type: 'ready' });
				} catch (error) {
					scope.postMessage({ type: 'failed', error: message(error) });
				}
			})();
			return;
		}
		const python = py;
		if (!python) return;
		// one run at a time: its writes go to the run that is current
		queue = queue
			.then(() => (m.type === 'run' ? run(python, m) : call(python, m)))
			// the page waits for every run to end, and later messages wait in this queue
			.catch((error: unknown) => m.type === 'run' && scope.postMessage({ type: 'done', id: m.id, exitCode: 1, stderr: 'python3: ' + message(error) + '\n' }));
	});
};
// (the import is in a string: Vite's dev server rewrites a dynamic import in
// a module it serves to call a helper of its own, which the worker lacks)
const workerSource = `globalThis.vibeImport = (url) => import(url);\n(${workerMain.toString()})();\n`;

// How long a ^C waits for the code to stop before the worker is ended. Code
// sees the interrupt only between bytecodes, so a call that never returns to
// Python (a long time.sleep, a blocked read) would otherwise never stop.
const KILL_GRACE_MS = 2000;

const concat = (parts: Uint8Array[]): Uint8Array => {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const part of parts) out.set(part, at), (at += part.length);
	return out;
};
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const cancellations=new WeakMap<ProcessManager,(pid:number)=>void>();
export const cancelPythonProcess=(manager:ProcessManager,pid:number):void=>cancellations.get(manager)?.(pid);

export const installPythonStreaming = (manager: ProcessManager): void => {
	const runs = new Map<number, Run>();
	const calls = new Map<number, (reply: IpcReply) => void>();
	const executing=new Set<Run>();
	let nextId = 0;
	let active: { id: number; run: Run } | undefined;
	// The worker runs one thing at a time and its stdout goes to the run that is
	// current, so runs and calls take turns.
	let turn: Promise<unknown> = Promise.resolve();
	const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
		const next = turn.then(work, work);
		turn = next.catch(() => {});
		return next;
	};
	// Without cross-origin isolation the page cannot share memory with the
	// worker; ^C then ends the worker after KILL_GRACE_MS instead.
	const interrupt =
		typeof SharedArrayBuffer === 'function' && globalThis.crossOriginIsolated ? new Int32Array(new SharedArrayBuffer(4)) : undefined;

	let worker: Promise<Worker> | undefined;
	const failCalls = (error: string): void => {
		for (const send of calls.values()) send({ error });
		calls.clear();
	};
	const start = (): Promise<Worker> =>
		(worker ??= new Promise<Worker>((resolve, reject) => {
			const url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
			const w = new Worker(url, { type: 'module', name: 'python3' });
			let ready = false;
			w.onmessage = (event: MessageEvent<FromWorker>) => {
				const m = event.data;
				if(m.type==='tty'){
					const header=new Int32Array(m.shared,0,2),data=new Uint8Array(m.shared,8);
					const finish=(n:number)=>{Atomics.store(header,1,n);Atomics.store(header,0,1);Atomics.notify(header,0);};
					const run=active?.id===m.id?active.run:undefined;
					const table=run?.tty;
					if(!table||run?.killed||m.size!==data.length||m.size>65536||m.fd<0||m.fd>2){finish(-8);return;}
					if(m.op==='read'&&m.size===0){finish(0);return;}
					const call=m.op==='read'?table['vibe.pty.read']:m.op==='write'?table['vibe.pty.write']:table['vibe.pty.ioctl'];
					if(!call){finish(-52);return;}
					const args=m.op==='read'?{wait:true,max:m.size}:m.op==='write'?{fd:m.fd,data:Array.from(data)}:{fd:m.fd,request:m.request,bytes:Array.from(data)};
					try {
						call(args,reply=>{
							if(reply.error){finish(-29);return;}
							if(m.op==='write'){const n=Number(reply.value);finish(Number.isInteger(n)&&n>=0&&n<=m.size?n:-29);return;}
							const bytes=reply.value==null?[]:reply.value;
							if(!Array.isArray(bytes)||bytes.length>data.length){finish(-29);return;}
							data.set(bytes);finish(bytes.length);
						});
					}catch{finish(-29);}
					return;
				}
				if (m.type === 'ready') return URL.revokeObjectURL(url), (ready = true), resolve(w);
				if (m.type === 'failed') return URL.revokeObjectURL(url), w.terminate(), reject(Error(m.error));
				if (m.type === 'reply') {
					const send = calls.get(m.id);
					calls.delete(m.id);
					return send?.(m.error === undefined ? { value: m.value } : { error: m.error });
				}
				if (!active || active.id !== m.id) return;
				const run = active.run;
				if (m.type === 'out') (m.fd === 1 ? run.stdout : run.stderr).push(m.bytes);
				else {
					if (m.stderr) run.stderr.push(encoder.encode(m.stderr));
					settle(run, m.exitCode);
				}
			};
			w.onerror = (event) => {
				if (ready) return;
				event.preventDefault();
				URL.revokeObjectURL(url);
				w.terminate();
				reject(Error(event.message || 'the Python worker did not start'));
			};
			w.postMessage({ type: 'init', loader: new URL(assetUrl('/dusk/pyodide.js'), location.href).href, interrupt } satisfies ToWorker);
		}).catch((error: unknown) => {
			worker = undefined;
			throw error;
		}));
	const settle = (run: Run, exitCode: number): void => {
		if (run.result) return;
		executing.delete(run);
		run.releaseSignal?.();
		run.result = {
			stdout: Array.from(concat(run.stdout.splice(0))),
			stderr: Array.from(concat(run.stderr.splice(0))),
			exitCode: run.killed ? 130 : exitCode,
		};
		if (active?.run === run) active = undefined;
		run.finish?.();
	};

	const execute = (run: Run, message: Record<string, unknown>): Promise<void> =>
		new Promise<void>((done) => {
			run.finish = done;
			executing.add(run);
			start().then(
				async (w) => {
					if (run.killed) return settle(run, 130);
					let tty:boolean[]|undefined;
					if(run.tty){
						if(typeof SharedArrayBuffer!=='function'||!globalThis.crossOriginIsolated){
							run.stderr.push(encoder.encode('python3: tty requires shared memory\n'));return settle(run,1);
						}
						tty=await Promise.all([0,1,2].map(fd=>new Promise<boolean>(resolve=>run.tty!['tty.isatty']({fd},r=>resolve(r.value===true)))));
					}
					if(run.killed)return settle(run,130);
					const id = ++nextId;
					active = { id, run };
					if(interrupt){
						Atomics.store(interrupt,0,0);
						run.releaseSignal=registerProcessSignal(manager,run.pid,2,()=>{Atomics.store(interrupt,0,2);});
					}
					const scriptPath = message['scriptPath'];
					const cwd = message['cwd'];
					w.postMessage({
						type: 'run',
						id,
						code: String(message['code'] ?? ''),
						argv: (message['argv'] as string[] | undefined) ?? ['python3'],
						stdin: String(message['stdin'] ?? ''),
						...(tty?{tty}:{}),
						...(typeof scriptPath === 'string' ? { scriptPath } : {}),
						...(typeof cwd === 'string' ? { cwd } : {}),
					} satisfies ToWorker);
				},
				(error: unknown) => {
					run.stderr.push(encoder.encode('python3: ' + (error instanceof Error ? error.message : String(error)) + '\n'));
					settle(run, 1);
				}
			).catch(error=>{run.stderr.push(encoder.encode(String(error)+'\n'));settle(run,1);});
		});
	const kill = (run: Run): void => {
		if (run.killed || run.result) return;
		run.killed = true;
		if (active?.run !== run) return;
		if (interrupt) Atomics.store(interrupt, 0, 2);
		setTimeout(() => {
			if (run.result || active?.run !== run) return;
			// The code did not stop: end the worker (its Python state goes with
			// it) and start a new one for the next run.
			const stopping = worker;
			worker = undefined;
			active = undefined;
			void stopping?.then((w) => w.terminate(), () => {});
			failCalls('python3: the interpreter was restarted');
			run.stderr.push(encoder.encode('KeyboardInterrupt\n'));
			settle(run, 130);
		}, KILL_GRACE_MS);
	};
	cancellations.set(manager,pid=>{for(const run of executing)if(run.pid===pid)kill(run);for(const run of runs.values())if(run.pid===pid)kill(run);});
	const callWorker = (op: 'version' | 'writeFile' | 'readFile', message: Record<string, unknown>, send: (reply: IpcReply) => void): void => {
		void inTurn(async () => {
			let w: Worker;
			try {
				w = await start();
			} catch (error) {
				return send({ error: error instanceof Error ? error.message : String(error) });
			}
			await new Promise<void>((done) => {
				const id = ++nextId;
				calls.set(id, (reply) => (send(reply), done()));
				w.postMessage({ type: 'call', id, op, path: message['path'] as string | undefined, data: message['data'] } satisfies ToWorker);
			});
		});
	};

	// TIOCGWINSZ: the only terminal ioctl Python asks of a tty here (os
	// .get_terminal_size). The dsh pty is 80x24 by default; the struct winsize
	// is ws_row, ws_col, ws_xpixel, ws_ypixel as little-endian u16.
	const TIOCGWINSZ = 0x5413;
	const addPagePtyFuncs = (table: IpcTable): void => {
		const writeOut = table['proc.write'];
		// dsh delivers a foreground job's stdin only while that job's own worker
		// reads it, but the REPL's /bin/python3 is blocked waiting on its run.
		// So /bin/python3 pumps its stdin to vibe.pty.feed, and the worker's tty
		// read drains this buffer. Terminal output goes straight back out through
		// the process's own stdout.
		let input: number[] = [];
		let closed = false;
		// The worker asks which of fds 0, 1 and 2 are a tty before it wires the
		// interactive stdio; for a REPL over the terminal all three are.
		table['tty.isatty'] = (message, send) => send({ value: [0, 1, 2].includes(Number(message['fd'])) });
		table['vibe.pty.feed'] = (message, send) => {
			if (message['eof']) closed = true;
			else { const data = message['data']; if (Array.isArray(data)) for (const byte of data as number[]) input.push(byte & 255); }
			send({ value: input.length });
		};
		table['vibe.pty.read'] = (message, send) => {
			const wait = message['wait'] !== false;
			const max = Number(message['max'] ?? 65536);
			// Block the worker read until bytes arrive or the terminal closes, so a
			// tty read never reports a transient empty buffer as end of input.
			const attempt = (): void => {
				// A pending SIGINT must break the blocking read so the interpreter
				// resumes and raises KeyboardInterrupt from the interrupt buffer,
				// the way a real tty read returns EINTR; otherwise Ctrl+C at an idle
				// or continuation prompt would wait for the next keystroke.
				if (interrupt && Atomics.load(interrupt, 0) === 2) return send({ value: [] });
				if (input.length) { const chunk = input.slice(0, max); input = input.slice(chunk.length); return send({ value: chunk }); }
				if (closed) return send({ value: null });
				if (!wait) return send({ value: [] });
				setTimeout(attempt, 10);
			};
			attempt();
		};
		table['vibe.pty.write'] = (message, send) => {
			const data = (message['data'] as number[] | undefined) ?? [];
			writeOut({ data }, (reply) => send(reply.error !== undefined ? { error: reply.error } : { value: data.length }));
		};
		table['vibe.pty.ioctl'] = (message, send) => {
			if (Number(message['request']) !== TIOCGWINSZ) return send({ value: [] });
			const winsize = new Uint8Array(8);
			const view = new DataView(winsize.buffer);
			view.setUint16(0, 24, true);
			view.setUint16(2, 80, true);
			send({ value: Array.from(winsize) });
		};
	};
	// Dusk adds the python.* calls (its netFuncs) after buildFuncs, so they
	// are replaced where the process's whole table goes to its engine.
	const internals = manager as unknown as { engineFactory(pid: number, funcs: IpcTable): Promise<unknown> };
	const originalEngineFactory = internals.engineFactory.bind(manager);
	internals.engineFactory = (pid, table) => {
		if (table['python.exec']) addPythonCalls(pid, table);
		// A page /bin/python3 process runs its interpreter in the shared worker,
		// so the interactive REPL and input() must read and write the live
		// terminal. Give every page process the vibe.pty.* calls the worker uses
		// for a tty, backed by the process's own stdin and stdout, which dsh
		// routes to the terminal while it is the foreground job. A run uses the
		// tty only when it asks (message.tty === true), so this is inert for
		// everything but the REPL. A native-session process already carries its
		// own vibe.pty.* (nativeHost.ts, which wraps this hook), so skip it to
		// leave those bound to the native pty.
		if (!table['vibe.pty.read'] && table['proc.readStdin'] && table['proc.write']) addPagePtyFuncs(table);
		return originalEngineFactory(pid, table);
	};
	const addPythonCalls = (pid: number, table: IpcTable): void => {
		table['python.exec'] = (message, send) => {
			const run: Run = { pid, ...(message['tty'] === true && table['vibe.pty.read']?{tty:table}:{}), stdout: [], stderr: [], killed: false };
			void inTurn(() => execute(run, message)).then(() => {
				const result = run.result!;
				send({ value: { stdout: decoder.decode(new Uint8Array(result.stdout)), stderr: decoder.decode(new Uint8Array(result.stderr)), exitCode: result.exitCode } });
			});
		};
		for (const op of ['version', 'writeFile', 'readFile'] as const) table['python.' + op] = ((message, send) => callWorker(op, message, send)) satisfies IpcFunc;
		table['vibe.py.start'] = (message, send) => {
			const token = ++nextId;
			const run: Run = { pid, ...(message['tty'] === true && table['vibe.pty.read']?{tty:table}:{}), stdout: [], stderr: [], killed: false };
			runs.set(token, run);
			void inTurn(() => execute(run, message));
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
			if (run) kill(run);
			send({ value: !!run });
		};
	};
};
