/// <reference types="vite/client" />
import type { FSBackend, ProcessManager } from '@nightnetwork/dusk';
import type { GuestVfs, IpcTable } from '../dom/guestVfs';
import type { FSCaller } from '../dom/guestFs';

export type KernelCommand = "vibe.proc.available" | "vibe.sysdata.read" | "vibe.proc.read" | "vibe.proc.getpriority" | "vibe.proc.setpriority" | "vibe.fs.statfs" | "vibe.pty.read" | "vibe.pty.write" | "vibe.pty.ioctl" | "tty.isatty" | "tty.setRawMode" | "tty.getWinSize";
export interface CommandContext {
	pid: number;
	argv: string[];
	cwd: string;
	env: Record<string, string>;
	fs: FSBackend;
	vfs: GuestVfs;
	caller: FSCaller;
	manager: ProcessManager;
	signal: AbortSignal;
	onSignal(callback: (signal: string) => void): () => void;
	kernelCall(op: KernelCommand, args: Record<string, unknown>): Promise<unknown>;
	read(size: number): Promise<Uint8Array>;
	write(bytes: Uint8Array | string): Promise<void>;
	error(bytes: Uint8Array | string): Promise<void>;
}
export type CommandModule = { run(ctx: CommandContext): Promise<number> | number } | { guestSource: string } | { nativeProgram: string };
export interface CommandMeta { upstream: string; description?: string; signals?: string[] }
export type RegisterCommand = (name: string, module: CommandModule, meta: CommandMeta) => void;
export interface CommandFile { path: string; mode: number; bytes: Uint8Array }
// The staged programs.json is the sole authority for native names and aliases.
export type NativeProgramTable = Readonly<Record<string, { alias?: string; script?: string; factory?: string }>>;
const commandName = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
export function canonicalNativeProgram(name: string, programs: NativeProgramTable): string | undefined {
	const seen = new Set<string>();
	while (commandName.test(name) && Object.hasOwn(programs, name) && !seen.has(name)) {
		seen.add(name);
		const entry = programs[name];
		if (!entry || typeof entry !== 'object') return undefined;
		if (entry.alias !== undefined) {
			if (typeof entry.alias !== 'string') return undefined;
			name = entry.alias;
		} else return typeof entry.script === 'string' && !!entry.script && typeof entry.factory === 'string' && !!entry.factory ? name : undefined;
	}
	return undefined;
}
interface Definition { module: CommandModule; meta: CommandMeta }
interface Registration { registerCommands(register: RegisterCommand): void }
const encoder = new TextEncoder();
const CHUNK = 8192;

function launcher(name: string, signals: string[]): string {
	return `#!/usr/bin/env node
const call = (f, args = {}) => {
 const r = globalThis.ipc.send({f, ...args});
 if (r.error) throw Error(r.error);
 return r.value;
};
const direct = process.argv[0] === ${JSON.stringify('/usr/bin/'+name)} || process.argv[0] === ${JSON.stringify('/bin/'+name)};
async function main() {
 const delay = () => new Promise(resolve => setTimeout(resolve, 1));
 let buffered = [], eof = false;
 for (const signal of ${JSON.stringify(signals)}) process.on(signal, () => call('vibe.userland.signal', {signal}));
 // A registered Dusk binary receives [executable, ...args] (whether invoked
 // via /usr/bin/<name> or its /bin/<name> alias); a Node script invoked
 // through the shebang receives [node, script, ...args].
 call('vibe.userland.start', {name: ${JSON.stringify(name)}, argv: process.argv.slice(direct ? 1 : 2)});
 for (;;) {
  const action = call('vibe.userland.poll');
  if (action.kind === 'exit') return action.status;
  if (action.kind === 'wait') { await delay(); continue; }
  try {
   if (action.kind === 'read') {
    while (!buffered.length && !eof) {
     const data = call('proc.readStdin');
     if (data === null) eof = true;
     else if (data.length) buffered = Array.from(data);
     else await delay();
    }
    call('vibe.userland.ack', {id: action.id, data: buffered.splice(0, action.size)});
   } else {
    call('proc.write', {fd: action.fd, data: action.data});
    call('vibe.userland.ack', {id: action.id});
   }
  } catch (error) {
   call('vibe.userland.ack', {id: action.id, error: String(error.message || error)});
  }
 }
}
const completion = main().then(status => process.exit(status), error => {
 process.stderr.write(${JSON.stringify(name + ': ')} + String(error.message || error) + '\\n');
 process.exit(1);
});
// Registered Dusk workers have an explicit main-promise lifecycle. The
// page-side command may await a provider with no runnable guest timers;
// do not let Dusk's default idle-exit terminate it before the final poll.
if (direct && globalThis.__process) {
 globalThis.__process._exitReserved = true;
 globalThis.__process.__mainPromise = completion;
}
`;
}

export class CommandRegistry {
	private definitions = new Map<string, Definition>();
	registerCommand: RegisterCommand = (name, module, meta) => {
		if (!commandName.test(name)) throw Error('Invalid userland command name: ' + name);
		if (this.definitions.has(name)) throw Error('Duplicate userland command: ' + name);
		if (!meta.upstream) throw Error('Missing upstream: ' + name);
		if ('nativeProgram' in module && !commandName.test(module.nativeProgram)) throw Error('Invalid native program: ' + name);
		if ('guestSource' in module && module.guestSource.startsWith('#!')) throw Error('Registry supplies the shebang: ' + name);
		if (meta.signals?.some(signal => !/^SIG[A-Z0-9]+$/.test(signal) || ['SIGKILL', 'SIGSTOP'].includes(signal))) throw Error('Invalid command signal: ' + name);
		this.definitions.set(name, {module, meta: {...meta, signals: [...(meta.signals ?? [])]}});
	};
	get(name: string): Definition | undefined { return this.definitions.get(name); }
	files(programs: NativeProgramTable = {}): CommandFile[] {
		const files: CommandFile[] = [];
		for (const [name, {module, meta}] of [...this.definitions].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
			const canonical = canonicalNativeProgram(name, programs);
			let source: string;
			if ('nativeProgram' in module) {
				// Missing or unstaged programs are not executable guest files.
				if (!canonical) continue;
				if (canonical !== module.nativeProgram) throw Error('Native program mismatch for ' + name + ': ' + canonical);
				source = '#!vibeos-wasm ' + canonical + '\n';
			} else {
				// Native program wins, including the published file at /usr/bin.
				if (Object.hasOwn(programs, name)) {
					if (!canonical) continue;
					source = '#!vibeos-wasm ' + canonical + '\n';
				} else source = 'guestSource' in module ? '#!/usr/bin/env node\n' + module.guestSource : launcher(name, meta.signals ?? []);
			}
			files.push({path: '/usr/bin/' + name, mode: 0o100755, bytes: encoder.encode(source)});
		}
		return files;
	}
}
const registry = new CommandRegistry();
export const registerCommand = registry.registerCommand;
let loaded = false;
function loadDefinitions(): void {
	if (loaded) return;
	for (const definition of Object.values(import.meta.glob<Registration>('./**/*.command.ts', {eager: true}))) definition.registerCommands(registerCommand);
	loaded = true;
}
export function userlandCommandFiles(programs?: NativeProgramTable): CommandFile[] { loadDefinitions(); return registry.files(programs); }

type Action = {kind: 'read'; size: number} | {kind: 'write'; fd: number; data: number[]};
interface Pending { id: number; action: Action; resolve(value: Uint8Array): void; reject(error: Error): void }
export function installCommandIpc(reg: CommandRegistry, pid: number, table: IpcTable, manager: ProcessManager, fs: FSBackend, vfs: GuestVfs): void {
	let started = false, status: number | undefined, nextId = 1;
	const pending: Pending[] = [];
	const abort = new AbortController();
	const listeners = new Set<(signal: string) => void>();
	let allowedSignals: string[] = [];
	const request = (action: Action): Promise<Uint8Array> => new Promise((resolve, reject) => {
		if (abort.signal.aborted) { reject(Error('Process exited')); return; }
		pending.push({id: nextId++, action, resolve, reject});
	});
	const write = async (fd: number, value: string | Uint8Array): Promise<void> => {
		const data = typeof value === 'string' ? encoder.encode(value) : value;
		for (let i = 0; i < data.length; i += CHUNK) await request({kind: 'write', fd, data: Array.from(data.subarray(i, i + CHUNK))});
	};
	const cleanup = () => {
		abort.abort();
		for (const entry of pending.splice(0)) entry.reject(Error('Process exited'));
		listeners.clear();
	};
	table['vibe.userland.start'] = (message, send) => {
		const name = message.name;
		const definition = typeof name === 'string' ? reg.get(name) : undefined;
		const record = manager.getProcessRecord(pid);
		if (started || !definition || !('run' in definition.module) || !record || !Array.isArray(message.argv) || !message.argv.every(arg => typeof arg === 'string')) {
			send({error: 'Invalid userland invocation'}); return;
		}
		started = true;
		allowedSignals = definition.meta.signals ?? [];
		const run = definition.module.run;
		manager.getProcess(pid)?.exit.then(cleanup, cleanup);
		const ctx: CommandContext = {
			pid, argv: [...message.argv], cwd: record.cwd, env: {...record.env}, fs, vfs, caller: {pid}, manager, signal: abort.signal,
			onSignal(callback) { listeners.add(callback); return () => listeners.delete(callback); },
			kernelCall(op, args) {
				return new Promise((resolve, reject) => {
					if (abort.signal.aborted) { reject(Error('Process exited')); return; }
					const handler = table[op];
					if (!handler) { reject(Object.assign(Error('Provider unavailable: ' + op), {code:'ENOSYS'})); return; }
					const cancelled = () => reject(Error('Process exited'));
					abort.signal.addEventListener('abort', cancelled, {once:true});
					try {
						handler({...args, f:op}, reply => {
							abort.signal.removeEventListener('abort', cancelled);
							if (reply.error) reject(Object.assign(Error(reply.error), {code:/^(E[A-Z]+)\b/.exec(reply.error)?.[1] ?? 'EIO'}));
							else resolve(reply.value);
						});
					} catch(e) { abort.signal.removeEventListener('abort', cancelled); reject(e); }
				});
			},
			read(size) {
				if (!Number.isSafeInteger(size) || size < 1) return Promise.reject(Error('Invalid read size'));
				return request({kind: 'read', size: Math.min(size, CHUNK)});
			},
			write: bytes => write(1, bytes), error: bytes => write(2, bytes),
		};
		Promise.resolve().then(() => run(ctx)).then(result => {
			status = Number.isInteger(result) && result >= 0 && result <= 255 ? result : 1;
		}, async error => {
			try { await ctx.error(String(name) + ': ' + String(error?.message ?? error) + '\n'); } catch { /* process exited */ }
			status = 1;
		});
		send({value: true});
	};
	table['vibe.userland.poll'] = (_message, send) => {
		const entry = pending[0];
		send({value: entry ? {...entry.action, id: entry.id} : status === undefined ? {kind: 'wait'} : {kind: 'exit', status}});
	};
	table['vibe.userland.ack'] = (message, send) => {
		const entry = pending[0];
		if (!entry || entry.id !== message.id) { send({error: 'Invalid userland acknowledgement'}); return; }
		if (typeof message.error === 'string') { pending.shift(); entry.reject(Error(message.error)); }
		else if (entry.action.kind === 'read') {
			const data = message.data;
			if (!Array.isArray(data) || data.length > entry.action.size || !data.every(x => Number.isInteger(x) && x >= 0 && x <= 255)) {
				send({error: 'Invalid userland input bytes'}); return;
			}
			pending.shift(); entry.resolve(Uint8Array.from(data));
		} else { pending.shift(); entry.resolve(new Uint8Array()); }
		send({value: true});
	};
	table['vibe.userland.signal'] = (message, send) => {
		if (typeof message.signal !== 'string' || !allowedSignals.includes(message.signal)) { send({error: 'Invalid userland signal'}); return; }
		try { for (const callback of listeners) callback(message.signal); send({value: true}); }
		catch (error) { send({error: String(error)}); }
	};
}
// Dusk spreads buildFuncs(pid) into the final worker table, then the
// foreground native bridge installs direct PTY handlers on that final
// object. Capture that same table, not the discarded buildFuncs object.
// Bootstrap installs this wrapper before the native foreground wrapper.
const engineManagers = new WeakSet<ProcessManager>();
export function installUserlandEngineIpc(reg: CommandRegistry, manager: ProcessManager, fs: FSBackend, vfs: GuestVfs): void {
	if (engineManagers.has(manager)) return;
	engineManagers.add(manager);
	const internal = manager as unknown as {engineFactory(pid: number, table: IpcTable): Promise<unknown>};
	const original = internal.engineFactory.bind(manager);
	internal.engineFactory = (pid, table) => {
		if (pid > 0) installCommandIpc(reg, pid, table, manager, fs, vfs);
		return original(pid, table);
	};
}
export function initializeUserland(manager: ProcessManager, fs: FSBackend, vfs: GuestVfs): void {
	loadDefinitions();
	installUserlandEngineIpc(registry, manager, fs, vfs);
}
