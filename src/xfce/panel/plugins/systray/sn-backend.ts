// xfce4-panel e801d6e2, plugins/systray/sn-backend.c.
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
// The panel hosts org.kde.StatusNotifierWatcher (the watcher half) and
// reads it back through a proxy like any other host (the host half).
import type { Bus, Unsubscribe } from '../../../../vgtk/platform/types.ts';
import { SnObject } from './sn-util.ts';
import { SnItem, type SnItemOptions } from './sn-item.ts';
import { SnWatcherProxy, SnWatcherSkeleton, gDbusIsName, watcherName, watcherPath, type SnMethodInvocation } from './sn-watcher.ts';

const daemonName = 'org.freedesktop.DBus';
const daemonPath = '/org/freedesktop/DBus';
// G_IO_ERROR has no registered D-Bus error domain, so GDBus sends it as
// an unmapped GError: quark "g-io-error-quark", G_IO_ERROR_INVALID_ARGUMENT.
export const gIoErrorInvalidArgument = 'org.gtk.GDBus.UnmappedGError.Quark._g_2dio_2derror_2dquark.Code13';

interface ItemConnectionContext {
	key: string;
	backend: SnBackend;
	connection: Bus;
	handler: Unsubscribe;
}

export class SnBackend extends SnObject {
	private watcherBusOwnerId = 0;
	private watcherSkeleton: SnWatcherSkeleton | null = null;
	private readonly watcherItems = new Map<string, ItemConnectionContext>();
	private watcherOwned = false;

	private hostBusWatcherId = 0;
	private hostWatch: Unsubscribe[] = [];
	private hostOwner = '';
	private hostProxy: SnWatcherProxy | null = null;
	private readonly hostItems = new Map<string, SnItem>();
	private hostCancelled = false;

	// sn_backend_class_init: signals item-added and item-removed (SnItem).
	constructor(private readonly bus: Bus, private readonly itemOptions: Omit<SnItemOptions, 'busName' | 'objectPath' | 'key'>) {
		super();
	}

	protected override finalize(): void {
		this.hostCancelled = true;
		this.hostClearItems();
		this.watcherClearItems();
		if (this.hostProxy !== null) this.hostProxy.unref();
		this.hostProxy = null;
		if (this.watcherSkeleton !== null) this.watcherSkeleton.unref();
		this.watcherSkeleton = null;
		if (this.hostBusWatcherId !== 0) for (const stop of this.hostWatch.splice(0)) stop();
		this.hostBusWatcherId = 0;
		if (this.watcherBusOwnerId !== 0 && this.watcherOwned) void this.bus.releaseName(watcherName).catch(() => {});
		this.watcherBusOwnerId = 0;
	}

	start(): void {
		if (this.watcherBusOwnerId !== 0 || this.hostBusWatcherId !== 0) return;
		this.watcherBusOwnerId = 1;
		this.ownName();
		this.hostBusWatcherId = 1;
		this.watchName();
	}

	// g_bus_own_name (G_BUS_NAME_OWNER_FLAGS_NONE): bus_acquired runs before
	// the RequestName reply, name_lost when the name is not granted.
	private ownName(): void {
		this.watcherBusAcquired(this.bus, watcherName);
		void (async () => {
			try {
				await this.bus.requestName(watcherName);
				if (this.isFinalized) {
					await this.bus.releaseName(watcherName);
					return;
				}
				this.watcherOwned = true;
			} catch {
				if (!this.isFinalized) this.watcherNameLost(this.bus, watcherName);
			}
		})();
	}

	// g_bus_watch_name (G_BUS_NAME_WATCHER_FLAGS_NONE): the initial owner
	// query, then NameOwnerChanged for this name.
	private watchName(): void {
		const changed = (owner: string) => {
			if (this.isFinalized || owner === this.hostOwner) return;
			if (this.hostOwner) {
				this.hostOwner = '';
				this.hostNameVanished(this.bus, watcherName);
			}
			if (owner) {
				this.hostOwner = owner;
				this.hostNameAppeared(this.bus, watcherName, owner);
			}
		};
		let initial = true;
		this.hostWatch.push(this.bus.subscribe({sender: daemonName, path: daemonPath, interfaceName: daemonName, member: 'NameOwnerChanged'}, signal => {
			const [name, , owner] = signal.args;
			if (name !== watcherName || typeof owner !== 'string') return;
			initial = false;
			changed(owner);
		}));
		void (async () => {
			let owner = '';
			try {
				const [result] = await this.bus.call(daemonName, daemonPath, daemonName, 'GetNameOwner', 's', [watcherName]);
				if (typeof result === 'string') owner = result;
			} catch {}
			if (!initial || this.isFinalized) return;
			if (owner) changed(owner);
			else this.hostNameVanished(this.bus, watcherName);
		})();
	}

	private watcherBusAcquired(connection: Bus, _name: string): void {
		if (this.watcherSkeleton !== null) this.watcherSkeleton.unref();
		this.watcherSkeleton = new SnWatcherSkeleton();
		this.watcherSkeleton.setIsStatusNotifierHostRegistered(true);
		this.watcherSkeleton.setRegisteredStatusNotifierItems(null);
		this.watcherSkeleton.setProtocolVersion(0);
		this.watcherSkeleton.connect('handle-register-status-notifier-item',
			(invocation: SnMethodInvocation, service: string) => this.watcherRegisterItem(this.watcherSkeleton!, invocation, service));
		this.watcherSkeleton.connect('handle-register-status-notifier-host',
			(invocation: SnMethodInvocation, service: string) => snBackendWatcherRegisterHost(this.watcherSkeleton!, invocation, service));
		try {
			this.watcherSkeleton.export(connection, watcherPath);
		} catch {
			this.watcherSkeleton.unref();
			this.watcherSkeleton = null;
		}
	}

	private watcherNameLost(_connection: Bus, _name: string): void {
		this.watcherClearItems();
		if (this.watcherSkeleton !== null) this.watcherSkeleton.setRegisteredStatusNotifierItems(null);
	}

	private watcherNameOwnerChanged(context: ItemConnectionContext, args: unknown[]): void {
		const newOwner = args[2];
		if (newOwner == null || newOwner === '') {
			const key = context.key;
			context.handler();
			// context and context.key are dropped with this removal
			this.watcherItems.delete(key);
			this.watcherUpdateItems();
			this.watcherSkeleton?.emitStatusNotifierItemUnregistered(key);
		}
	}

	private watcherRegisterItem(watcherSkeleton: SnWatcherSkeleton, invocation: SnMethodInvocation, service: string): boolean {
		const sender = invocation.sender;
		let busName: string, objectPath: string;
		if (service[0] === '/') {
			// /org/ayatana/NotificationItem
			busName = sender;
			objectPath = service;
		} else {
			// org.kde.StatusNotifierItem
			busName = service;
			objectPath = '/StatusNotifierItem';
		}
		if (!gDbusIsName(busName)) {
			invocation.returnError(gIoErrorInvalidArgument, 'Invalid bus name');
			return true;
		}
		const key = busName + objectPath;
		const connection = watcherSkeleton.getConnection()!;
		const old = this.watcherItems.get(key);
		if (old !== undefined) {
			old.handler();
			this.watcherItems.delete(key);
		}
		const context: ItemConnectionContext = {key, backend: this, connection, handler: () => {}};
		// g_dbus_connection_signal_subscribe with arg0 = bus_name
		context.handler = connection.subscribe({sender: daemonName, path: daemonPath, interfaceName: daemonName, member: 'NameOwnerChanged'}, signal => {
			if (signal.args[0] === busName) this.watcherNameOwnerChanged(context, signal.args);
		});
		this.watcherItems.set(key, context);
		this.watcherUpdateItems();
		invocation.complete();
		watcherSkeleton.emitStatusNotifierItemRegistered(key);
		return true;
	}

	// GHashTable order is unspecified; the JS map keeps insertion order.
	private watcherUpdateItems(): void {
		if (this.watcherSkeleton !== null) {
			const out: string[] = [];
			for (const key of this.watcherItems.keys()) snBackendWatcherCollectItemKeys(key, out);
			this.watcherSkeleton.setRegisteredStatusNotifierItems(out);
		}
	}

	private watcherClearItems(): void {
		for (const [key, context] of [...this.watcherItems]) {
			if (snBackendWatcherClearItem(context)) this.watcherItems.delete(key);
		}
	}

	private hostCallback(proxy: SnWatcherProxy | null): void {
		this.hostProxy = proxy;
		if (this.hostProxy !== null) {
			this.hostProxy.connect('status-notifier-item-registered', (service: string) => this.hostItemRegistered(service));
			this.hostProxy.connect('status-notifier-item-unregistered', (service: string) => this.hostItemUnregistered(service));
			this.hostProxy.connect('g-properties-changed', () => this.hostItemsChanged());
			const items = this.hostProxy.getRegisteredStatusNotifierItems();
			if (items !== null) {
				for (const service of items) {
					const parsed = snBackendHostParseNamePath(service);
					if (parsed) this.hostAddItem(service, parsed.busName, parsed.objectPath);
				}
			}
		}
	}

	private hostNameAppeared(connection: Bus, name: string, _nameOwner: string): void {
		void SnWatcherProxy.create(connection, name, watcherPath, () => this.hostCancelled || this.isFinalized)
			.then(proxy => { if (proxy !== null) this.hostCallback(proxy); });
	}

	private hostNameVanished(_connection: Bus, _name: string): void {
		this.hostProxy?.unref();
		this.hostProxy = null;
		this.hostClearItems();
	}

	private hostItemExpose(item: SnItem): void {
		this.emit('item-added', item);
	}

	private hostItemSeal(item: SnItem): void {
		this.emit('item-removed', item);
	}

	private hostItemFinish(item: SnItem): void {
		this.hostRemoveItem(item, true);
	}

	private hostItemRegistered(service: string): void {
		const parsed = snBackendHostParseNamePath(service);
		if (!parsed) return;
		this.hostAddItem(service, parsed.busName, parsed.objectPath);
	}

	private hostItemUnregistered(service: string): void {
		const item = this.hostItems.get(service);
		if (item !== undefined) this.hostRemoveItem(item, true);
	}

	private hostItemsChangedRemoveItem(key: string, item: SnItem, items: readonly string[]): boolean {
		for (const service of items) if (key === service) return false;
		this.hostRemoveItem(item, false);
		return true;
	}

	private hostItemsChanged(): void {
		const items = this.hostProxy?.getRegisteredStatusNotifierItems() ?? null;
		if (items !== null) {
			for (const service of items) {
				// add new items
				if (!this.hostItems.has(service)) {
					const parsed = snBackendHostParseNamePath(service);
					if (parsed) this.hostAddItem(service, parsed.busName, parsed.objectPath);
				}
			}
			// remove old items
			for (const [key, item] of [...this.hostItems])
				if (this.hostItemsChangedRemoveItem(key, item, items)) this.hostItems.delete(key);
		} else this.hostClearItems();
	}

	private hostAddItem(service: string, busName: string, objectPath: string): void {
		let item = this.hostItems.get(service);
		if (item !== undefined) item.invalidate(true);
		else {
			item = new SnItem(this.bus, {...this.itemOptions, busName, objectPath, key: service});
			const created = item;
			item.connect('expose', () => this.hostItemExpose(created));
			item.connect('seal', () => this.hostItemSeal(created));
			item.connect('finish', () => this.hostItemFinish(created));
			item.start();
			this.hostItems.set(service, item);
		}
	}

	private hostRemoveItem(item: SnItem, removeFromTable: boolean): void {
		const key = item.key;
		const exposed = item.exposed;
		if (exposed) this.emit('item-removed', item);
		if (removeFromTable && this.hostItems.get(key) === item) this.hostItems.delete(key);
		item.unref();
	}

	private hostClearItems(): void {
		for (const [key, item] of [...this.hostItems]) {
			if (this.hostClearItem(item)) this.hostItems.delete(key);
		}
	}

	private hostClearItem(item: SnItem): boolean {
		this.hostRemoveItem(item, false);
		return true;
	}

	// for tests and the feature table: the watcher's registered keys
	getWatcherItems(): string[] { return [...this.watcherItems.keys()]; }
	getHostItems(): SnItem[] { return [...this.hostItems.values()]; }
}

export function snBackendNew(bus: Bus, itemOptions: Omit<SnItemOptions, 'busName' | 'objectPath' | 'key'>): SnBackend {
	return new SnBackend(bus, itemOptions);
}

function snBackendWatcherCollectItemKeys(key: string, out: string[]): void {
	out.push(key);
}

function snBackendWatcherClearItem(context: ItemConnectionContext): boolean {
	context.handler();
	return true;
}

function snBackendWatcherRegisterHost(_watcherSkeleton: SnWatcherSkeleton, invocation: SnMethodInvocation, _service: string): boolean {
	invocation.complete();
	return true;
}

// sn_backend_host_parse_name_path: split at the first "/"; the part
// before it must be a valid bus name.
export function snBackendHostParseNamePath(service: string): {busName: string; objectPath: string} | null {
	const index = service.indexOf('/');
	if (index >= 0) {
		const busName = service.slice(0, index);
		if (!gDbusIsName(busName)) return null;
		return {busName, objectPath: service.slice(index)};
	}
	return null;
}
