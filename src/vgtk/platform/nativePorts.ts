import type { CloneValue, ProgramMessage, ViewFactory, WorkerContext } from '../shell';
import type { PlatformServices } from './index';
import type { XfconfTransport } from './xfconfCache';
import { XfconfClient } from './xfconfChannel';
import type { Variant, Unsubscribe } from './types';

export const nativePortIds = ['panel', 'xfdesktop', 'notifyd', 'taskmanager', 'appfinder', 'xfconfd', 'session', 'settings', 'xfwm4-settings', 'xfdesktop-settings', 'about', 'xfconf-query'] as const;
export type NativePortId = typeof nativePortIds[number];

export function enabledNativePorts(search: string): NativePortId[] {
	const params = new URLSearchParams(search);
	return nativePortIds.filter(id => (params.get('native-' + id) ?? params.get('native-all')) === '1');
}

export interface DBusMessage {
	type: number;
	flags: number;
	serial: number;
	fields: Map<number, Variant>;
}
export interface DBusCall {
	destination?: string;
	path: string;
	interface?: string;
	member: string;
	signature?: string;
	values?: unknown[];
	flags?: number;
}
export interface DBusSignal extends DBusCall { sender?: string }
export interface DBusPeer {
	busCall(member: string, signature?: string, values?: unknown[]): Promise<unknown[]>;
	call(options: DBusCall): Promise<unknown[]>;
	onMessage(callback: (message: DBusMessage) => void): Unsubscribe;
	onSignal(callback: (signal: DBusSignal) => void): Unsubscribe;
	reply(message: DBusMessage, signature?: string, values?: unknown[], errorName?: string): void;
	signal(options: DBusCall): void;
	close(): void;
}
export interface NativeViewOptions {
	title?: string;
	width?: number;
	height?: number;
	modal?: boolean;
	kind?: 'window' | 'dock' | 'desktop' | 'popup';
}
export interface NativeIceConnection { id: number; pid: number; hostname: string; port: MessagePort }
export interface NativeSessionEnvironment { SESSION_MANAGER: string; ICEAUTHORITY: string }
export interface NativePortHost {
	connectDBus(): Promise<DBusPeer>;
	readDBusBody(message: DBusMessage): unknown[];
	listenNativeIce(path: string, accept: (connection: NativeIceConnection) => void): Promise<Unsubscribe>;
	installSessionEnvironment(env: NativeSessionEnvironment): Promise<Unsubscribe>;
	openView(options?: NativeViewOptions): Promise<void>;
	closeView(): Promise<void>;
}
export interface NativePortContext extends WorkerContext {
	search: string;
	argv: readonly string[];
}
export interface NativePortHandle {
	receive?(message: ProgramMessage): void | Promise<void>;
	launch?(argv: readonly string[]): void | Promise<void>;
	dispose(): void | Promise<void>;
	transport?: XfconfTransport;
}
export interface NativePortDescriptor {
	id: NativePortId;
	replaces: readonly string[];
	busNames: readonly string[];
	startup?: 'boot' | 'on-demand';
	view?: ViewFactory;
	start(host: NativePortHost, context: NativePortContext): NativePortHandle | Promise<NativePortHandle>;
}
export interface NativePortMetadata {
	id: NativePortId;
	replaces: readonly string[];
	busNames: readonly string[];
	startup: 'boot' | 'on-demand';
}
function basename(path: string): string { return path.substring(path.lastIndexOf('/') + 1); }

export class NativePortRegistry {
	private readonly ports = new Map<NativePortId, NativePortDescriptor>();
	private readonly programs = new Map<string, NativePortId>();
	constructor(descriptors: readonly NativePortDescriptor[]) {
		const names = new Set<string>();
		for (const port of descriptors) {
			if (!nativePortIds.includes(port.id) || this.ports.has(port.id)) throw Error('Invalid or duplicate native port: ' + port.id);
			this.ports.set(port.id, port);
			for (const name of port.replaces) {
				const key = basename(name);
				if (!key || (this.programs.has(key) && this.programs.get(key) !== port.id)) throw Error('Duplicate or invalid native program: ' + name);
				this.programs.set(key, port.id);
			}
			for (const name of port.busNames) {
				if (!name || names.has(name)) throw Error('Duplicate or invalid native bus name: ' + name);
				names.add(name);
			}
		}
	}
	select(search: string): NativePortDescriptor[] {
		return enabledNativePorts(search).map(id => {
			const port = this.ports.get(id);
			if (!port) throw Error('Native port is enabled but not built: ' + id);
			return port;
		});
	}
	metadata(search: string): NativePortMetadata[] {
		return this.select(search).map(({id, replaces, busNames, startup}) => ({
			id, replaces: [...replaces], busNames: [...busNames], startup: startup ?? 'boot',
		}));
	}
	program(argv0: string): NativePortId | undefined { return this.programs.get(basename(argv0)); }
}

export interface NativePortAdapter {
	services: PlatformServices;
	connectDBus(): Promise<DBusPeer>;
	readDBusBody(message: DBusMessage): unknown[];
	listenNativeIce?(path: string, accept: (connection: NativeIceConnection) => void): Promise<Unsubscribe>;
	installSessionEnvironment?(env: NativeSessionEnvironment): Promise<Unsubscribe>;
	openView(id: NativePortId, options?: NativeViewOptions): Promise<void>;
	closeView(id: NativePortId): Promise<void>;
	send(id: NativePortId, message: ProgramMessage): void;
}
interface ActivePort {
	handle: NativePortHandle;
	invalidate(): void;
}

// Worker-side lifecycle. The adapter is the sole boundary to the real guest
// kernel, D-Bus router and page view host. No substitute desktop or bus.
export class NativePortRuntime {
	private readonly selected = new Map<NativePortId, NativePortDescriptor>();
	private readonly handles = new Map<NativePortId, ActivePort>();
	private readonly queues = new Map<NativePortId, Promise<unknown>>();
	private readonly services: PlatformServices;
	private directXfconf?: XfconfClient;
	private disposed = false;
	constructor(private readonly registry: NativePortRegistry, private readonly search: string, private readonly adapter: NativePortAdapter) {
		for (const port of registry.select(search)) this.selected.set(port.id, port);
		this.services = { ...adapter.services };
	}
	private serial<T>(id: NativePortId, operation: () => Promise<T>): Promise<T> {
		const previous = this.queues.get(id) ?? Promise.resolve();
		const next = previous.catch(() => {}).then(operation);
		this.queues.set(id, next);
		void next.finally(() => { if (this.queues.get(id) === next) this.queues.delete(id); }).catch(() => {});
		return next;
	}
	private async start(port: NativePortDescriptor, argv: readonly string[]): Promise<void> {
		if (this.disposed) throw Error('Native port runtime is disposed');
		const existing = this.handles.get(port.id);
		if (existing) {
			if (!existing.handle.launch) throw Error('Native port does not accept another launch: ' + port.id);
			await existing.handle.launch(argv);
			return;
		}
		let live = true;
		const host: NativePortHost = {
			connectDBus: () => this.adapter.connectDBus(),
			readDBusBody: message => this.adapter.readDBusBody(message),
			listenNativeIce: (path, accept) => {
				if (port.id !== 'session' || !this.adapter.listenNativeIce) return Promise.reject(Error('Native ICE listener is unavailable'));
				return this.adapter.listenNativeIce(path, accept);
			},
			installSessionEnvironment: env => {
				if (port.id !== 'session' || !this.adapter.installSessionEnvironment) return Promise.reject(Error('Native session environment is unavailable'));
				return this.adapter.installSessionEnvironment(env);
			},
			openView: options => {
				if (!live || this.disposed) return Promise.reject(Error('Native port is stopped: ' + port.id));
				return this.adapter.openView(port.id, options);
			},
			closeView: () => this.adapter.closeView(port.id),
		};
		let handle: NativePortHandle | undefined;
		try {
			handle = await port.start(host, {
				id: port.id, services: this.services, search: this.search, argv: [...argv],
				send: (type: string, payload?: CloneValue) => {
					if (live && !this.disposed) this.adapter.send(port.id, structuredClone({type, payload}));
				},
			});
			if (this.disposed) throw Error('Native port runtime is disposed');
			if (port.id === 'xfconfd') {
				if (!handle.transport) throw Error('Native xfconfd did not provide its direct transport');
				this.directXfconf = new XfconfClient(handle.transport);
				this.services.xfconf = this.directXfconf;
			}
			this.handles.set(port.id, { handle, invalidate: () => { live = false; } });
		} catch (error) {
			live = false;
			try { await handle?.dispose(); } finally { await this.adapter.closeView(port.id); }
			throw error;
		}
	}
	async startBoot(): Promise<void> {
		if (this.disposed) throw Error('Native port runtime is disposed');
		// Xfconf must own its name before any other component reads settings.
		const order: NativePortId[] = ['xfconfd', 'notifyd', 'session', 'panel', 'xfdesktop', 'taskmanager', 'appfinder', 'settings', 'xfwm4-settings', 'xfdesktop-settings', 'about', 'xfconf-query'];
		try {
			for (const id of order) {
				const port = this.selected.get(id);
				if (port && port.startup !== 'on-demand' && !this.handles.has(id)) await this.serial(id, () => this.start(port, [port.replaces[0] ?? id]));
			}
		} catch (error) {
			try { await this.dispose(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Native port startup and cleanup failed'); }
			throw error;
		}
	}
	replaces(argv0: string): boolean {
		const id = this.registry.program(argv0);
		return id !== undefined && this.selected.has(id);
	}
	ready(id: NativePortId): boolean { return this.handles.has(id); }
	async launch(argv: readonly string[]): Promise<boolean> {
		const id = this.registry.program(argv[0] ?? '');
		const port = id && this.selected.get(id);
		if (!port) return false;
		await this.serial(port.id, () => this.start(port, argv));
		return true;
	}
	receive(id: NativePortId, message: ProgramMessage): Promise<void> {
		return this.serial(id, async () => { await this.handles.get(id)?.handle.receive?.(message); });
	}
	private async stop(id: NativePortId): Promise<void> {
		const entry = this.handles.get(id);
		if (!entry) return;
		this.handles.delete(id);
		entry.invalidate();
		try { await entry.handle.dispose(); } finally { await this.adapter.closeView(id); }
	}
	async viewClosed(id: NativePortId): Promise<void> {
		if (this.selected.get(id)?.startup === 'on-demand') await this.serial(id, () => this.stop(id));
	}
	async dispose(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;
		await Promise.allSettled([...this.queues.values()]);
		const errors: unknown[] = [];
		for (const id of [...this.handles.keys()].reverse()) {
			if (id === 'xfconfd') {
				this.directXfconf?.dispose();
				this.services.xfconf = this.adapter.services.xfconf;
			}
			try { await this.stop(id); } catch (error) { errors.push(error); }
		}
		if (errors.length) throw new AggregateError(errors, 'Native port shutdown failed');
	}
}
