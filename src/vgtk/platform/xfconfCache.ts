// xfconf 4.21.2, xfconf/xfconf-cache.c, with vibeOS cache-prefetched-misses patch.
// LGPL-2.0-only. Copyright (c) 2016 Ali Abdallah, 2009 Brian Tarricone.
// JS async transport replaces GDBus, mutexes, GValue ownership and cancellable calls.
import type { Variant } from './types';

export type XfconfScalar = boolean | string | number | bigint;
export type XfconfValue = XfconfScalar | XfconfScalar[];

export interface XfconfTransport {
	listChannels?():Promise<string[]>;
	isPropertyLocked?(channel:string,path:string):Promise<boolean>;
	get(channel: string, path: string): Promise<Variant | undefined>;
	getAll(channel: string, base: string): Promise<Record<string, Variant>>;
	set(channel: string, path: string, value: Variant): Promise<void>;
	reset(channel: string, path: string, recursive: boolean): Promise<void>;
	subscribe(callback: (channel: string, path: string, value: Variant | undefined) => void): () => void;
}

function within(path: string, base: string): boolean {
	return base === '/' || path === base || path.startsWith(base + '/');
}

function equalValue(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, i) => equalValue(value, b[i]));
	if (a && b && typeof a === 'object' && typeof b === 'object' && 'signature' in a && 'signature' in b && 'value' in a && 'value' in b) {
		return a.signature === b.signature && equalValue(a.value, b.value);
	}
	return false;
}

export class XfconfCache {
	private readonly properties = new Map<string, Variant | undefined>();
	private readonly revisions = new Map<string, number>();
	private readonly writes = new Map<string, Promise<void>>();
	private completeBase: string | undefined;
	private revision = 0;
	private snapshotGeneration = 0;

	constructor(
		private readonly channel: string,
		private readonly transport: XfconfTransport,
		private readonly changed: (path: string, value: Variant | undefined) => void,
	) {}

	// xfconf_cache_handle_property_changed / xfconf_cache_handle_property_removed
	receive(path: string, value: Variant | undefined): void {
		this.revisions.set(path, ++this.revision);
		const old = this.properties.get(path);
		this.properties.set(path, structuredClone(value));
		if (!value || !equalValue(old, value)) this.changed(path, structuredClone(value));
	}

	// xfconf_cache_prefetch: do not overwrite a newer signal with a delayed snapshot.
	async prefetch(base: string): Promise<Record<string, Variant>> {
		const generation = ++this.snapshotGeneration;
		const revision = this.revision;
		const result = await this.transport.getAll(this.channel, base);
		if (generation === this.snapshotGeneration) {
			for (const path of this.properties.keys()) {
				if (within(path, base) && !(path in result) && (this.revisions.get(path) ?? 0) <= revision) {
					this.properties.delete(path);
					this.revisions.set(path, ++this.revision);
				}
			}
			for (const [path, value] of Object.entries(result)) {
				if ((this.revisions.get(path) ?? 0) <= revision) {
					this.properties.set(path, structuredClone(value));
					this.revisions.set(path, ++this.revision);
				}
			}
			this.completeBase = base;
		}
		return structuredClone(result);
	}

	// xfconf_cache_lookup_locked
	cached(path: string): Variant | undefined {
		return structuredClone(this.properties.get(path));
	}

	async lookup(path: string): Promise<Variant | undefined> {
		if (this.properties.has(path)) return this.cached(path);
		if (this.completeBase !== undefined && within(path, this.completeBase)) return undefined;
		const revision = this.revisions.get(path);
		const generation = this.snapshotGeneration;
		const value = await this.transport.get(this.channel, path);
		if (revision === this.revisions.get(path) && generation === this.snapshotGeneration) {
			this.properties.set(path, structuredClone(value));
			return structuredClone(value);
		}
		if (this.properties.has(path)) return this.cached(path);
		if (this.completeBase !== undefined && within(path, this.completeBase)) return undefined;
		return this.lookup(path);
	}

	// xfconf_cache_set: serialize same-property writes instead of cancelling a bus call.
	async set(path: string, value: Variant): Promise<void> {
		const previous = this.writes.get(path);
		const write = async () => {
			if (previous) {
				try { await previous; } catch { /* the next write is independent */ }
			}
			const old = await this.lookup(path);
			if (equalValue(old, value)) return;
			this.receive(path, value);
			const revision = this.revisions.get(path);
			try {
				await this.transport.set(this.channel, path, value);
			} catch (error) {
				if (revision === this.revisions.get(path)) this.receive(path, old);
				throw error;
			}
		};
		const pending = write();
		this.writes.set(path, pending);
		try { await pending; } finally {
			if (this.writes.get(path) === pending) this.writes.delete(path);
		}
	}

	// xfconf_cache_reset: reset can restore a system default, not just remove a value.
	async reset(base: string, recursive: boolean): Promise<void> {
		for (const [path, pending] of this.writes) {
			if (path === base || (recursive && within(path, base))) await pending;
		}
		await this.transport.reset(this.channel, base, recursive);
		this.completeBase = undefined;
		this.snapshotGeneration++;
		for (const path of this.properties.keys()) {
			if (path === base || (recursive && within(path, base))) this.properties.delete(path);
		}
	}
}
