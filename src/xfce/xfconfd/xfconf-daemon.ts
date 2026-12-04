// xfconf 4.21.2, xfconfd/xfconf-daemon.c.
// GPL-2.0-only, copyright 2007-2009 Brian Tarricone.
// GDBus skeleton and GObject references are replaced by a typed wire peer.
// Backends come from the factory in order; only the first one is written.
import type { Variant } from '../../vgtk/platform/types';
import type { XfconfTransport } from '../../vgtk/platform/xfconfCache';
import { XfconfError } from './xfconf-backend';
import { getBackend, knownBackend } from './xfconf-backend-factory';
import type { BackendOptions, MainLoop, XfconfBackendPerchannelXml, XfconfFileSystem } from './xfconf-backend-perchannel-xml';
import { toVariant, type StoredValue } from './xfconf-gvaluefuncs';
import { GHashOrder } from './ghash-order';
import type { XfconfLifecycleManager } from './xfconf-lifecycle-manager';

export const service = 'org.xfce.Xfconf';
export const objectPath = '/org/xfce/Xfconf';
type Change = (channel: string, path: string, value: Variant | undefined) => void;
export type LogLevel = 'WARNING' | 'CRITICAL';
export type Log = (level: LogLevel, message: string) => void;

// G_VALUE_TYPE_NAME of the one stored type without a GVariant conversion.
const gtypeNames: Record<string, string> = { float: 'gfloat' };

export function createMainLoop(): MainLoop {
	let tail: Promise<unknown> = Promise.resolve();
	return {
		run<T>(operation: () => Promise<T>): Promise<T> {
			const result = tail.then(operation);
			tail = result.catch(() => undefined);
			return result;
		},
	};
}

export interface DaemonOptions {
	loop?: MainLoop;
	manager?: XfconfLifecycleManager;
	log?: Log;
}

export class XfconfDaemon implements XfconfTransport {
	readonly backends: readonly XfconfBackendPerchannelXml[];
	private readonly listeners = new Set<Change>();
	private readonly pending: [XfconfBackendPerchannelXml, string, string][] = [];
	private idleId: ReturnType<typeof setTimeout> | undefined;
	private emitting: Promise<void> = Promise.resolve();
	private readonly loop: MainLoop;
	private readonly log: Log;
	private finalized = false;

	constructor(backends: XfconfBackendPerchannelXml | readonly XfconfBackendPerchannelXml[], private readonly options: DaemonOptions = {}) {
		this.backends = Array.isArray(backends) ? [...backends] : [backends as XfconfBackendPerchannelXml];
		if (!this.backends.length) throw new Error('xfconfd needs a backend');
		this.loop = options.loop ?? this.backends[0];
		this.log = options.log ?? ((level, message) => console.error('xfconfd-' + level + ' **: ' + message));
		for (const backend of this.backends) {
			backend.registerPropertyChangedFunc((channel, path) => this.backendPropertyChanged(backend, channel, path));
		}
	}

	private warn = (message: string) => this.log('WARNING', message);

	// xfconf_daemon_emit_property_changed_idled reads the backend that changed.
	private async emitPropertyChangedIdled(): Promise<void> {
		const changes = this.pending.splice(0);
		for (const [backend, channel, path] of changes) {
			let value: Variant | undefined;
			let stored: StoredValue | undefined;
			try { stored = await this.loop.run(() => backend.getValue(channel, path)); }
			catch { stored = undefined; }
			if (stored) {
				value = toVariant(stored, this.warn);
				// No signal when an existing GValue cannot be converted.
				if (!value) continue;
			}
			for (const listener of [...this.listeners]) listener(channel, path, structuredClone(value));
		}
	}

	// g_idle_add: emissions run after the method reply.
	private backendPropertyChanged(backend: XfconfBackendPerchannelXml, channel: string, path: string): void {
		this.pending.push([backend, channel, path]);
		if (this.idleId === undefined) {
			this.idleId = setTimeout(() => {
				this.idleId = undefined;
				this.emitting = this.emitting.then(() => this.emitPropertyChangedIdled()).catch(console.error);
			}, 0);
		}
	}

	// XFCONF_DAEMON_CONNECT: increment, handler, keep_alive, decrement.
	private async handle<T>(operation: () => Promise<T>): Promise<T> {
		const manager = this.options.manager;
		manager?.incrementUseCount();
		try { return await this.loop.run(operation); }
		finally {
			manager?.keepAlive();
			manager?.decrementUseCount();
		}
	}

	set(channel: string, path: string, value: Variant): Promise<void> {
		return this.handle(async () => {
			// With more than one backend the property must be unlocked in all of them.
			if (this.backends.length > 1) {
				for (const backend of this.backends) {
					if (await backend.isPropertyLocked(channel, path)) {
						throw new XfconfError('PermissionDenied', 'Permission denied while modifying property "' + path + '" on channel "' + channel + '"');
					}
				}
			}
			await this.backends[0].set(channel, path, value);
		});
	}

	getProperty(channel: string, path: string): Promise<Variant> {
		return this.handle(async () => {
			let error: unknown;
			for (const backend of this.backends) {
				let stored: StoredValue;
				try { stored = await backend.getValue(channel, path); }
				catch (caught) {
					error = caught;
					continue;
				}
				const variant = toVariant(stored, this.warn);
				if (!variant) throw new XfconfError('InternalError', 'GType transformation failed "' + (gtypeNames[stored.type] ?? stored.type) + '"');
				return variant;
			}
			throw error;
		});
	}

	// GetAllProperties order is the iteration order of one g_str_hash table
	// shared by all backends; later backends replace earlier values.
	getAllOrdered(channel: string, base: string): Promise<[string, Variant][]> {
		return this.handle(async () => {
			const table = new GHashOrder<StoredValue>();
			let succeeded = false;
			let error: unknown;
			for (const backend of this.backends) {
				try {
					await backend.getAllInto(channel, base, table);
					succeeded = true;
				} catch (caught) { error = caught; }
			}
			if (!succeeded) throw error;
			const result: [string, Variant][] = [];
			for (const [key, stored] of table.entries()) {
				const variant = toVariant(stored, this.warn);
				if (variant) result.push([key, variant]);
			}
			return result;
		});
	}

	async getAll(channel: string, base: string): Promise<Record<string, Variant>> {
		return Object.fromEntries(await this.getAllOrdered(channel, base));
	}

	propertyExists(channel: string, path: string): Promise<boolean> {
		return this.handle(async () => {
			let succeeded = false;
			let error: unknown;
			for (const backend of this.backends) {
				try {
					if (await backend.exists(channel, path)) return true;
					succeeded = true;
				} catch (caught) { error = caught; }
			}
			if (!succeeded) throw error;
			return false;
		});
	}

	// Reset runs on every backend so the property does not reappear later.
	reset(channel: string, path: string, recursive: boolean): Promise<void> {
		return this.handle(async () => {
			let succeeded = false;
			let error: unknown;
			for (const backend of this.backends) {
				try {
					await backend.reset(channel, path, recursive);
					succeeded = true;
				} catch (caught) { error = caught; }
			}
			if (!succeeded) throw error;
		});
	}

	// With several backends a channel can be listed twice, as upstream notes.
	listChannels(): Promise<string[]> {
		return this.handle(async () => {
			const channels: string[] = [];
			let error: unknown;
			for (const [index, backend] of this.backends.entries()) {
				try { channels.push(...await backend.listChannels()); }
				catch (caught) {
					// Only the last backend keeps its error (g_clear_error otherwise).
					if (index === this.backends.length - 1) error = caught;
				}
			}
			if (error !== undefined && !channels.length) throw error;
			return channels;
		});
	}

	isPropertyLocked(channel: string, path: string): Promise<boolean> {
		return this.handle(async () => {
			let succeeded = false;
			let error: unknown;
			for (const backend of this.backends) {
				try {
					if (await backend.isPropertyLocked(channel, path)) return true;
					succeeded = true;
				} catch (caught) { error = caught; }
			}
			if (!succeeded) throw error;
			return false;
		});
	}

	// Direct shell Worker client maps missing errors to undefined just like BusXfconfTransport.
	async get(channel: string, path: string): Promise<Variant | undefined> {
		try { return await this.getProperty(channel, path); }
		catch (error) {
			if (error instanceof XfconfError && [service + '.Error.ChannelNotFound', service + '.Error.PropertyNotFound'].includes(error.name)) return undefined;
			throw error;
		}
	}

	subscribe(callback: Change): () => void {
		this.listeners.add(callback);
		return () => { this.listeners.delete(callback); };
	}

	// xfconf_daemon_handle_dbus_disconnect flushes every backend and logs failures.
	async handleDisconnect(): Promise<void> {
		for (const backend of this.backends) {
			try { await this.loop.run(() => backend.flush()); }
			catch (error) { this.log('CRITICAL', 'Failed to flush backend on disconnect: ' + (error instanceof Error ? error.message : String(error))); }
		}
	}

	async flush(): Promise<void> {
		for (const backend of this.backends) await this.loop.run(() => backend.flush());
	}

	// xfconf_daemon_finalize after the main loop quit: idle emissions that
	// did not run are dropped, then each backend is detached and flushed.
	async dispose(): Promise<void> {
		if (this.finalized) return;
		this.finalized = true;
		if (this.idleId !== undefined) clearTimeout(this.idleId);
		this.idleId = undefined;
		this.pending.length = 0;
		await this.emitting;
		for (const backend of this.backends) {
			backend.registerPropertyChangedFunc(undefined);
			await this.loop.run(() => backend.flush());
		}
		this.listeners.clear();
	}
}

// xfconf_daemon_load_config: unknown backends are skipped with a warning.
// prepare runs before the first known backend initializes, where the
// backend's first xfce_resource call runs libxfce4util _res_init.
export async function loadConfig(backendIds: readonly string[], fs: XfconfFileSystem, options: BackendOptions, log: Log, prepare?: () => Promise<void>): Promise<XfconfBackendPerchannelXml[]> {
	const backends: XfconfBackendPerchannelXml[] = [];
	let prepared = false;
	for (const id of backendIds) {
		try {
			if (!prepared && knownBackend(id)) {
				prepared = true;
				await prepare?.();
			}
			backends.push(await getBackend(id, fs, options));
		}
		catch (error) { log('WARNING', 'Unable to start backend "' + id + '": ' + (error instanceof Error ? error.message : String(error))); }
	}
	if (!backends.length) throw new XfconfError('NoBackend', 'No backends could be started');
	return backends;
}
