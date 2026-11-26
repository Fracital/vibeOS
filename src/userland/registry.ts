/// <reference types="vite/client" />
import type { FSBackend, ProcessManager } from '@nightnetwork/dusk';
import { extendGuestIpc, type GuestVfs, type IpcTable } from '../dom/guestVfs';
import type { FSCaller } from '../dom/guestFs';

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
	read(size: number): Promise<Uint8Array>;
	write(bytes: Uint8Array | string): Promise<void>;
	error(bytes: Uint8Array | string): Promise<void>;
}
export type CommandModule = { run(ctx: CommandContext): Promise<number> | number } | { guestSource: string };
export interface CommandMeta { upstream: string; description?: string; signals?: string[] }
export type RegisterCommand = (name: string, module: CommandModule, meta: CommandMeta) => void;
export interface CommandFile { path: string; mode: number; bytes: Uint8Array }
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
async function main() {
 const delay = () => new Promise(resolve => setTimeout(resolve, 10));
 let buffered = [], eof = false;
 for (const signal of ${JSON.stringify(signals)}) process.on(signal, () => call('vibe.userland.signal', {signal}));
 call('vibe.userland.start', {name: ${JSON.stringify(name)}, argv: process.argv.slice(2)});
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
main().then(status => process.exit(status), error => {
 process.stderr.write(${JSON.stringify(name + ': ')} + String(error.message || error) + '\\n');
 process.exit(1);
});
`;
}

export class CommandRegistry {
	private definitions = new Map<string, Definition>();
	registerCommand: RegisterCommand = (name, module, meta) => {
		if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(name)) throw Error('Invalid userland command name: ' + name);
		if (this.definitions.has(name)) throw Error('Duplicate userland command: ' + name);
		if (!meta.upstream) throw Error('Missing upstream: ' + name);
		if ('guestSource' in module && module.guestSource.startsWith('#!')) throw Error('Registry supplies the shebang: ' + name);
		if (meta.signals?.some(signal => !/^SIG[A-Z0-9]+$/.test(signal) || ['SIGKILL', 'SIGSTOP'].includes(signal))) throw Error('Invalid command signal: ' + name);
		this.definitions.set(name, {module, meta: {...meta, signals: [...(meta.signals ?? [])]}});
	};
	get(name: string): Definition | undefined { return this.definitions.get(name); }
	files(): CommandFile[] {
		return [...this.definitions].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, {module, meta}]) => ({
			path: '/usr/bin/' + name, mode: 0o100755,
			bytes: encoder.encode('guestSource' in module ? '#!/usr/bin/env node\n' + module.guestSource : launcher(name, meta.signals ?? [])),
		}));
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
export function userlandCommandFiles(): CommandFile[] { loadDefinitions(); return registry.files(); }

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
export function initializeUserland(manager: ProcessManager, fs: FSBackend, vfs: GuestVfs): void {
	loadDefinitions();
	extendGuestIpc(manager, (pid, table) => installCommandIpc(registry, pid, table, manager, fs, vfs));
}
