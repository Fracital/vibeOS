// One download queue for every VM asset the parent page fetches (extent maps,
// .vpack.br packs, working-set manifests), so a guest read that blocks the
// emulator never waits behind speculative prefetch:
//   blocking (0)   a guest read is waiting: starts at once, no limit
//   boot (1)       needed before or right at the first frame: up to bootConcurrency,
//                  bootConcurrencyUnderDemand while a guest read is fetching
//   background (2) disk working set after the first frame: up to
//                  backgroundConcurrency, only while no blocking fetch runs
// Prefetches (not guest reads) stay within their group's byte cap.
// Responses persist in CacheStorage, so a second boot of the same VM reads
// every asset locally. A queued prefetch that a guest read asks for is
// promoted to blocking instead of being fetched twice.

export const PRIORITY_BLOCKING = 0;
export const PRIORITY_BOOT = 1;
export const PRIORITY_BACKGROUND = 2;
export type AssetPriority = 0 | 1 | 2;

export const ASSET_CACHE_NAME = 'vibebox-assets-v1';

export interface AssetCacheLike {
	match(url: string): Promise<Response | undefined>;
	put(url: string, response: Response): Promise<void>;
}

export type AssetFetch = (url: string, init: RequestInit & { priority?: string }) => Promise<Response>;

export interface AssetFetchRecord {
	url: string;
	priority: AssetPriority;
	group: string | null;
	start: number;
	end: number;
	bytes: number;
	source: 'network' | 'cache';
}

export interface AssetSchedulerOptions {
	fetchImpl: AssetFetch;
	openCache?: () => Promise<AssetCacheLike | null>;
	bootConcurrency?: number;
	bootConcurrencyUnderDemand?: number;
	backgroundConcurrency?: number;
	now?: () => number;
	onRecord?: (record: AssetFetchRecord) => void;
}

export interface AssetRequestOptions {
	priority?: AssetPriority;
	group?: string;
	signal?: AbortSignal;
	// expected compressed size, counted against the group's byte cap before the fetch starts
	estimatedBytes?: number;
	persist?: boolean;
	// CacheStorage key when it must differ from the URL (packs are keyed by their extent map's hash)
	cacheKey?: string;
}

export interface AssetGroupStats {
	queued: number;
	running: number;
	done: number;
	failed: number;
	bytes: number;
	reservedBytes: number;
	byteCap: number;
	capped: number;
	aborted: boolean;
}

interface Task {
	url: string;
	priority: AssetPriority;
	seq: number;
	groups: Set<string>;
	// callers that are not speculative: a demand request keeps the task alive when a group aborts
	demand: number;
	state: 'queued' | 'running' | 'done';
	controller: AbortController;
	estimatedBytes: number;
	persist: boolean;
	cacheKey: string;
	promise: Promise<Uint8Array>;
	resolve: (bytes: Uint8Array) => void;
	reject: (err: unknown) => void;
}

interface GroupState {
	byteCap: number;
	bytes: number;
	reservedBytes: number;
	done: number;
	failed: number;
	capped: number;
	aborted: boolean;
	tasks: Set<Task>;
}

const abortError = (): Error => {
	const err = new Error('Asset fetch aborted');
	err.name = 'AbortError';
	return err;
};

export class VmAssetScheduler {
	private readonly fetchImpl: AssetFetch;
	private readonly openCache: () => Promise<AssetCacheLike | null>;
	private readonly bootConcurrency: number;
	private readonly bootConcurrencyUnderDemand: number;
	private readonly backgroundConcurrency: number;
	private readonly now: () => number;
	private readonly onRecord: ((record: AssetFetchRecord) => void) | null;
	private readonly tasks = new Map<string, Task>();
	private readonly queue: Task[] = [];
	private readonly groups = new Map<string, GroupState>();
	private readonly running: [number, number, number] = [0, 0, 0];
	private seq = 0;
	private cachePromise: Promise<AssetCacheLike | null> | null = null;

	constructor(options: AssetSchedulerOptions) {
		this.fetchImpl = options.fetchImpl;
		this.openCache = options.openCache ?? (async () => null);
		this.bootConcurrency = Math.max(1, options.bootConcurrency ?? 6);
		// a VM start queues its whole boot manifest (70 packs, 177 MB on winxp) at once; a guest
		// read that misses it shares the link with fewer streams while it runs
		this.bootConcurrencyUnderDemand = Math.max(
			1,
			Math.min(this.bootConcurrency, options.bootConcurrencyUnderDemand ?? Math.ceil(this.bootConcurrency / 2))
		);
		this.backgroundConcurrency = Math.max(1, options.backgroundConcurrency ?? 3);
		this.now = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
		this.onRecord = options.onRecord ?? null;
	}

	// a group collects prefetches that belong to one VM start, with a byte cap
	// for its background work; opening an existing group resets an abort
	openGroup(name: string, byteCap = Number.POSITIVE_INFINITY): void {
		const existing = this.groups.get(name);
		if (existing) {
			existing.byteCap = byteCap;
			existing.aborted = false;
			return;
		}
		this.groups.set(name, {
			byteCap,
			bytes: 0,
			reservedBytes: 0,
			done: 0,
			failed: 0,
			capped: 0,
			aborted: false,
			tasks: new Set(),
		});
	}

	// cancels the group's queued and running prefetches unless a demand read also waits on them
	abortGroup(name: string): void {
		const group = this.groups.get(name);
		if (!group) return;
		group.aborted = true;
		for (const task of [...group.tasks]) {
			task.groups.delete(name);
			group.tasks.delete(task);
			if (task.demand > 0 || task.groups.size > 0 || task.state === 'done') continue;
			if (task.state === 'queued') {
				const at = this.queue.indexOf(task);
				if (at >= 0) this.queue.splice(at, 1);
				this.tasks.delete(task.url);
				task.state = 'done';
				task.reject(abortError());
			} else {
				task.controller.abort();
			}
		}
		this.pump();
	}

	groupStats(name: string): AssetGroupStats | null {
		const group = this.groups.get(name);
		if (!group) return null;
		let queued = 0;
		let running = 0;
		for (const task of group.tasks) {
			if (task.state === 'queued') queued++;
			else if (task.state === 'running') running++;
		}
		return {
			queued,
			running,
			done: group.done,
			failed: group.failed,
			bytes: group.bytes,
			reservedBytes: group.reservedBytes,
			byteCap: group.byteCap,
			capped: group.capped,
			aborted: group.aborted,
		};
	}

	isQueuedOrRunning(url: string): boolean {
		return this.tasks.has(url);
	}

	// fetches URL (or reuses the queued or running fetch) and resolves to its bytes
	request(url: string, options: AssetRequestOptions = {}): Promise<Uint8Array> {
		const priority = options.priority ?? PRIORITY_BLOCKING;
		const task = this.enqueue(url, priority, options, true);
		if (!task) return Promise.reject(abortError());
		const signal = options.signal;
		let settled = false;
		const release = (): void => {
			if (settled) return;
			settled = true;
			task.demand = Math.max(0, task.demand - 1);
		};
		const out = task.promise.then(
			(bytes) => {
				release();
				return bytes;
			},
			(err) => {
				release();
				throw err;
			}
		);
		if (!signal) return out;
		if (signal.aborted) {
			release();
			this.dropIfOrphan(task);
			return Promise.reject(abortError());
		}
		return new Promise<Uint8Array>((resolve, reject) => {
			const onAbort = (): void => {
				release();
				this.dropIfOrphan(task);
				reject(abortError());
			};
			signal.addEventListener('abort', onAbort, { once: true });
			out.then(
				(bytes) => {
					signal.removeEventListener('abort', onAbort);
					resolve(bytes);
				},
				(err) => {
					signal.removeEventListener('abort', onAbort);
					reject(err);
				}
			);
		});
	}

	// speculative fetch: never rejects, skipped when the group is aborted or over its cap
	prefetch(url: string, options: AssetRequestOptions = {}): Promise<Uint8Array | null> {
		const priority = options.priority ?? PRIORITY_BACKGROUND;
		const task = this.enqueue(url, priority, options, false);
		if (!task) return Promise.resolve(null);
		return task.promise.catch(() => null);
	}

	private enqueue(
		url: string,
		priority: AssetPriority,
		options: AssetRequestOptions,
		demand: boolean
	): Task | null {
		const groupName = options.group ?? null;
		const group = groupName ? this.groups.get(groupName) ?? null : null;
		const existing = this.tasks.get(url);
		if (existing) {
			if (demand) existing.demand++;
			if (priority < existing.priority) {
				const from = existing.priority;
				existing.priority = priority;
				if (existing.state === 'running') {
					this.running[from]--;
					this.running[priority]++;
				}
			}
			if (group && groupName && !group.aborted && !existing.groups.has(groupName)) {
				existing.groups.add(groupName);
				group.tasks.add(existing);
			}
			this.pump();
			return existing;
		}
		if (!demand && group?.aborted) return null;
		const estimatedBytes = Math.max(0, options.estimatedBytes ?? 0);
		if (!demand && group) {
			if (group.reservedBytes + estimatedBytes > group.byteCap || group.bytes >= group.byteCap) {
				group.capped++;
				return null;
			}
		}
		let resolve!: (bytes: Uint8Array) => void;
		let reject!: (err: unknown) => void;
		const promise = new Promise<Uint8Array>((res, rej) => {
			resolve = res;
			reject = rej;
		});
		// an unobserved rejection of a dropped prefetch must not surface as an unhandled error
		promise.catch(() => {});
		const task: Task = {
			url,
			priority,
			seq: this.seq++,
			groups: new Set(groupName && group ? [groupName] : []),
			demand: demand ? 1 : 0,
			state: 'queued',
			controller: new AbortController(),
			estimatedBytes,
			persist: options.persist !== false,
			cacheKey: options.cacheKey ?? url,
			promise,
			resolve,
			reject,
		};
		if (group) {
			group.tasks.add(task);
			group.reservedBytes += estimatedBytes;
		}
		this.tasks.set(url, task);
		this.queue.push(task);
		this.pump();
		return task;
	}

	private dropIfOrphan(task: Task): void {
		if (task.demand > 0 || task.groups.size > 0 || task.state !== 'queued') return;
		const at = this.queue.indexOf(task);
		if (at >= 0) this.queue.splice(at, 1);
		this.tasks.delete(task.url);
		task.state = 'done';
		task.reject(abortError());
	}

	private canStart(task: Task): boolean {
		if (task.priority === PRIORITY_BLOCKING) return true;
		if (task.priority === PRIORITY_BOOT) {
			const limit = this.running[PRIORITY_BLOCKING] > 0 ? this.bootConcurrencyUnderDemand : this.bootConcurrency;
			return this.running[PRIORITY_BOOT] < limit;
		}
		if (this.running[PRIORITY_BLOCKING] > 0) return false;
		if (this.queue.some((t) => t.priority < PRIORITY_BACKGROUND)) return false;
		return this.running[PRIORITY_BACKGROUND] < this.backgroundConcurrency;
	}

	private pump(): void {
		if (this.queue.length === 0) return;
		this.queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
		for (let i = 0; i < this.queue.length; ) {
			const task = this.queue[i];
			if (!this.canStart(task)) {
				i++;
				continue;
			}
			this.queue.splice(i, 1);
			this.start(task);
		}
	}

	private cache(): Promise<AssetCacheLike | null> {
		this.cachePromise ??= this.openCache().catch(() => null);
		return this.cachePromise;
	}

	private start(task: Task): void {
		task.state = 'running';
		this.running[task.priority]++;
		const startedAt = this.now();
		void (async () => {
			let source: 'network' | 'cache' = 'network';
			try {
				let bytes: Uint8Array | null = null;
				const cache = task.persist ? await this.cache() : null;
				if (cache) {
					try {
						const hit = await cache.match(task.cacheKey);
						if (hit && hit.ok) {
							bytes = new Uint8Array(await hit.arrayBuffer());
							source = 'cache';
						}
					} catch {
						// a broken cache entry falls through to the network
					}
				}
				if (!bytes) {
					if (task.controller.signal.aborted) throw abortError();
					const res = await this.fetchImpl(task.url, {
						signal: task.controller.signal,
						priority:
							task.priority === PRIORITY_BLOCKING
								? 'high'
								: task.priority === PRIORITY_BACKGROUND
									? 'low'
									: 'auto',
					});
					if (!res.ok) throw new Error(`HTTP ${res.status} for ${task.url}`);
					bytes = new Uint8Array(await res.arrayBuffer());
					if (cache && bytes.byteLength > 0) {
						// Response copies the bytes, so callers may transfer theirs
						void cache.put(task.cacheKey, new Response(bytes.slice())).catch(() => {});
					}
				}
				this.finish(task, startedAt, bytes, source, null);
			} catch (err) {
				this.finish(task, startedAt, null, source, err);
			}
		})();
	}

	private finish(
		task: Task,
		startedAt: number,
		bytes: Uint8Array | null,
		source: 'network' | 'cache',
		err: unknown
	): void {
		this.running[task.priority]--;
		task.state = 'done';
		if (this.tasks.get(task.url) === task) this.tasks.delete(task.url);
		for (const name of task.groups) {
			const group = this.groups.get(name);
			if (!group) continue;
			group.tasks.delete(task);
			group.reservedBytes = Math.max(0, group.reservedBytes - task.estimatedBytes);
			if (bytes) {
				group.done++;
				if (source === 'network') group.bytes += bytes.byteLength;
			} else {
				group.failed++;
			}
		}
		if (bytes) {
			this.onRecord?.({
				url: task.url,
				priority: task.priority,
				group: task.groups.values().next().value ?? null,
				start: startedAt,
				end: this.now(),
				bytes: bytes.byteLength,
				source,
			});
			task.resolve(bytes);
		} else {
			task.reject(err ?? abortError());
		}
		this.pump();
	}
}
