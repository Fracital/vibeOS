// GLib gobject/gobject.c and gobject/gsignal.c, e33be08bda99f453e497064e9e021d6306bbeb7d.
// JS subset: no GType registry, refcounting, boxed values or C closures.
export type SignalHandler = (sender: GObject, ...args: any[]) => unknown;
type SignalPhase = 'first' | 'last' | 'cleanup';

interface Connection {
	name: string;
	callback: SignalHandler;
	after: boolean;
}

export class GObject {
	private readonly properties = new Map<string, unknown>();
	private readonly connections = new Map<number, Connection>();
	private readonly defaults = new Map<string, { callback: SignalHandler; phase: SignalPhase }>();
	private readonly pending = new Set<string>();
	private nextId = 1;
	private freezeCount = 0;
	private disposed = false;

	constructor(properties: Record<string, unknown> = {}) {
		for (const [name, value] of Object.entries(properties)) this.properties.set(name, value);
	}

	getProperty<T>(name: string): T {
		return this.properties.get(name) as T;
	}

	setProperty(name: string, value: unknown): void {
		if (this.disposed || Object.is(this.properties.get(name), value)) return;
		this.properties.set(name, value);
		this.propertyChanged(name, value);
		this.notify(name);
	}

	protected propertyChanged(_name: string, _value: unknown): void {}

	connect(name: string, callback: SignalHandler, options: { after?: boolean } = {}): number {
		if (this.disposed) throw new Error('Object is disposed');
		const id = this.nextId++;
		this.connections.set(id, { name, callback, after: options.after === true });
		return id;
	}

	disconnect(id: number): void {
		this.connections.delete(id);
	}

	protected setDefaultHandler(name: string, callback: SignalHandler, phase: SignalPhase = 'last'): void {
		this.defaults.set(name, { callback, phase });
	}

	emit(name: string, ...args: unknown[]): unknown {
		if (this.disposed) return undefined;
		const base = name.split('::', 1)[0];
		const ids = [...this.connections.keys()];
		const handler = this.defaults.get(base);
		let result: unknown;
		const runDefault = (phase: SignalPhase) => {
			if (!this.disposed && handler?.phase === phase) result = handler.callback(this, ...args);
		};
		const run = (after: boolean) => {
			for (const id of ids) {
				if (this.disposed) break;
				const connection = this.connections.get(id);
				if (connection && connection.after === after && (connection.name === name || connection.name === base)) {
					result = connection.callback(this, ...args);
				}
			}
		};
		runDefault('first');
		run(false);
		runDefault('last');
		run(true);
		runDefault('cleanup');
		return result;
	}

	notify(name: string): void {
		if (this.disposed) return;
		if (this.freezeCount) {
			this.pending.add(name);
			return;
		}
		this.emit('notify::' + name, name);
	}

	freezeNotify(): void {
		if (!this.disposed) this.freezeCount++;
	}

	thawNotify(): void {
		if (this.disposed) return;
		if (!this.freezeCount) throw new Error('Notifications are not frozen');
		if (--this.freezeCount) return;
		const names = [...this.pending].reverse();
		this.pending.clear();
		for (const name of names) this.emit('notify::' + name, name);
	}

	dispose(): void {
		this.disposed = true;
		this.connections.clear();
		this.defaults.clear();
		this.pending.clear();
	}
}
