import type { CloneValue, ProgramMessage, ViewFactory, WorkerContext } from '../shell';
import type { PlatformServices } from './index';
import type { XfconfTransport } from './xfconfCache';
import { XfconfClient } from './xfconfChannel';
import type { Variant, Unsubscribe } from './types';
import {validateCliResult,type NativeCliDescriptor,type NativeCliInvocation,type NativeCliResult} from './cli';

export const nativePortIds = ['panel', 'xfdesktop', 'notifyd', 'taskmanager', 'appfinder', 'xfconfd', 'session', 'settings', 'xfwm4-settings', 'xfdesktop-settings', 'about', 'xfconf-query', 'notifyd-config', 'thunar', 'terminal', 'mousepad', 'fastfetch', 'busybox'] as const;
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
	maximized?: boolean;
	fullscreen?: boolean;
	resizable?: boolean;
	transientFor?: string;
	kind?: 'window' | 'dock' | 'desktop' | 'popup';
}
export interface NativeCloseGeometry { width: number; height: number; maximized: boolean; fullscreen: boolean }
export interface NativeIceConnection { id: number; pid: number; hostname: string; port: MessagePort }
export interface NativeSessionEnvironment { SESSION_MANAGER: string; ICEAUTHORITY: string }
export interface NativePortHost {
	connectDBus(): Promise<DBusPeer>;
	readDBusBody(message: DBusMessage): unknown[];
	listenNativeIce(path: string, accept: (connection: NativeIceConnection) => void): Promise<Unsubscribe>;
	installSessionEnvironment(env: NativeSessionEnvironment): Promise<Unsubscribe>;
	openView(options?: NativeViewOptions): Promise<string | undefined>;
	closeView(): Promise<void>;
}
export interface NativePortContext extends WorkerContext {
	search: string;
	portId: NativePortId;
	instanceId: string;
	argv: readonly string[];
}
export interface NativePortHandle {
	receive?(message: ProgramMessage): void | Promise<void>;
	launch?(argv: readonly string[]): void | Promise<void>;
	beforeClose?(geometry: NativeCloseGeometry): void | Promise<void>;
	dispose(): void | Promise<void>;
	transport?: XfconfTransport;
}
export interface NativePortDescriptor {
	id: NativePortId;
	replaces: readonly string[];
	busNames: readonly string[];
	startup?: 'boot' | 'on-demand';
	instancePolicy?: 'singleton' | 'per-launch';
	closePolicy?: 'dispose' | 'keep-running';
	view?: ViewFactory;
	cli?: NativeCliDescriptor;
	start(host: NativePortHost, context: NativePortContext): NativePortHandle | Promise<NativePortHandle>;
}
export interface NativePortMetadata {
	id: NativePortId;
	replaces: readonly string[];
	busNames: readonly string[];
	startup: 'boot' | 'on-demand';
	cliNames?: readonly string[];
}
function basename(path: string): string { return path.substring(path.lastIndexOf('/') + 1); }

export class NativePortRegistry {
	private readonly ports = new Map<NativePortId, NativePortDescriptor>();
	private readonly programs = new Map<string, NativePortId>();
	constructor(descriptors: readonly NativePortDescriptor[]) {
		const names = new Set<string>();
		for (const port of descriptors) {
			if (!nativePortIds.includes(port.id) || this.ports.has(port.id)) throw Error('Invalid or duplicate native port: ' + port.id);
			if (port.instancePolicy === 'per-launch' && (port.startup !== 'on-demand' || port.busNames.length)) throw Error('Per-launch ports must be on-demand and own no bus names: ' + port.id);
			if(port.cli){
				const names=new Set(port.replaces.map(basename));
				if(!port.cli.names.length||port.cli.names.some(name=>!name||basename(name)!==name||!names.has(name)))throw Error('Invalid CLI names for '+port.id);
			}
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
		return this.select(search).map(({id, replaces, busNames, startup,cli}) => ({
			id, replaces: [...replaces], busNames: [...busNames], startup: startup ?? 'boot', ...(cli?{cliNames:[...cli.names]}:{}),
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
	openView(instanceId: string, options?: NativeViewOptions, portId?: NativePortId): Promise<string | undefined>;
	closeView(instanceId: string): Promise<void>;
	send(instanceId: string, message: ProgramMessage): void;
}
interface ActivePort {
	port: NativePortDescriptor;
	handle: NativePortHandle;
	invalidate(): void;
}

// Worker-side lifecycle. The adapter is the sole boundary to the real guest
// kernel, D-Bus router and page view host. No substitute desktop or bus.
export class NativePortRuntime {
	private readonly selected = new Map<NativePortId, NativePortDescriptor>();
	private readonly handles = new Map<string, ActivePort>();
	private readonly queues = new Map<string, Promise<unknown>>();
	private nextInstance = 1;
	private readonly services: PlatformServices;
	private directXfconf?: XfconfClient;
	private disposed = false;
	constructor(private readonly registry: NativePortRegistry, private readonly search: string, private readonly adapter: NativePortAdapter) {
		for (const port of registry.select(search)) this.selected.set(port.id, port);
		this.services = { ...adapter.services };
	}
	private serial<T>(id: string, operation: () => Promise<T>): Promise<T> {
		const previous = this.queues.get(id) ?? Promise.resolve();
		const next = previous.catch(() => {}).then(operation);
		this.queues.set(id, next);
		void next.finally(() => { if (this.queues.get(id) === next) this.queues.delete(id); }).catch(() => {});
		return next;
	}
	private async start(port: NativePortDescriptor, argv: readonly string[], instanceId = String(port.id)): Promise<void> {
		if (this.disposed) throw Error('Native port runtime is disposed');
		const existing = this.handles.get(instanceId);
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
				return this.adapter.openView(instanceId, options, port.id);
			},
			closeView: () => this.adapter.closeView(instanceId),
		};
		let handle: NativePortHandle | undefined;
		try {
			handle = await port.start(host, {
				id: instanceId, instanceId, portId: port.id, services: this.services, search: this.search, argv: [...argv],
				send: (type: string, payload?: CloneValue) => {
					if (live && !this.disposed) this.adapter.send(instanceId, structuredClone({type, payload}));
				},
			});
			if (this.disposed) throw Error('Native port runtime is disposed');
			if (port.id === 'xfconfd') {
				if (!handle.transport) throw Error('Native xfconfd did not provide its direct transport');
				this.directXfconf = new XfconfClient(handle.transport);
				this.services.xfconf = this.directXfconf;
			}
			this.handles.set(instanceId, { port, handle, invalidate: () => { live = false; } });
		} catch (error) {
			live = false;
			try { await handle?.dispose(); } finally { await this.adapter.closeView(instanceId); }
			throw error;
		}
	}
	async startService(id: NativePortId): Promise<boolean> {
		if (this.disposed) throw Error('Native port runtime is disposed');
		const port = this.selected.get(id);
		if (!port) return false;
		if (port.startup === 'on-demand') throw Error('Not a boot service: ' + id);
		await this.serial(id, async () => {
			if (!this.handles.has(id)) await this.start(port, [port.replaces[0] ?? id]);
		});
		return true;
	}
	async startBoot(): Promise<void> {
		if (this.disposed) throw Error('Native port runtime is disposed');
		// Xfconf must own its name before any other component reads settings.
		const order: NativePortId[] = ['xfconfd', 'notifyd', 'session', 'panel', 'xfdesktop', 'taskmanager', 'appfinder', 'settings', 'xfwm4-settings', 'xfdesktop-settings', 'about', 'xfconf-query', 'notifyd-config', 'thunar', 'terminal', 'mousepad', 'fastfetch', 'busybox'];
		try {
			for (const id of order) {
				const port = this.selected.get(id);
				if (port && port.startup !== 'on-demand') await this.startService(id);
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
	ready(id: NativePortId): boolean { return [...this.handles.values()].some(entry => entry.port.id === id); }
	instances(id: NativePortId): string[] { return [...this.handles].filter(([,entry]) => entry.port.id === id).map(([key]) => key); }
	async runCli(io:NativeCliInvocation):Promise<NativeCliResult>{
		if(this.disposed)throw Error('Native port runtime is disposed');
		const name=basename(io.argv[0]??''),id=this.registry.program(name),port=id&&this.selected.get(id);
		if(!port||!port.cli?.names.includes(name))throw Error('No enabled native CLI descriptor: '+name);
		if(!Number.isSafeInteger(io.pid)||io.pid<=0)throw Error('Native CLI requires an allocated kernel PID');
		return validateCliResult(await port.cli.run(io,this.services));
	}
	async launch(argv: readonly string[]): Promise<boolean> {
		const id = this.registry.program(argv[0] ?? '');
		const port = id && this.selected.get(id);
		if (!port) return false;
		if(port.cli?.names.includes(basename(argv[0])))throw Error('Native CLI requires kernel invocation: '+argv[0]);
		const instanceId = port.instancePolicy === 'per-launch' ? port.id + ':' + this.nextInstance++ : port.id;
		await this.serial(instanceId, () => this.start(port, argv, instanceId));
		return true;
	}
	receive(id: string, message: ProgramMessage): Promise<void> {
		return this.serial(id, async () => { await this.handles.get(id)?.handle.receive?.(message); });
	}
	private async stop(id: string): Promise<void> {
		const entry = this.handles.get(id);
		if (!entry) return;
		this.handles.delete(id);
		entry.invalidate();
		try { await entry.handle.dispose(); } finally { await this.adapter.closeView(id); }
	}
	async viewClosed(id: string, geometry?: NativeCloseGeometry): Promise<void> {
		await this.serial(id, async () => {
			const entry = this.handles.get(id);
			if (!entry) return;
			if (entry.handle.beforeClose) {
				if (!geometry || !Number.isFinite(geometry.width) || !Number.isFinite(geometry.height) ||
					geometry.width <= 0 || geometry.height <= 0 || typeof geometry.maximized !== 'boolean' ||
					typeof geometry.fullscreen !== 'boolean') throw Error('Native WM close geometry required: ' + id);
				await entry.handle.beforeClose({...geometry});
			}
			if (entry.port.startup === 'on-demand' && entry.port.closePolicy !== 'keep-running') await this.stop(id);
		});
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
