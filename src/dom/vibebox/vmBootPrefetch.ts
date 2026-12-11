// Starts every download a vibeDOS VM will need the moment it is selected or
// started: the saved state, the extent map, and the guest's recorded disk
// working set (public/catalogs/vm-working-sets.json, written by
// tooling/probe-vm-boot-waterfall.mjs). Packs the guest reads in the first
// moments after a resume, and the whole set for a cold boot, start at boot
// priority beside the snapshot; the rest of a resume set waits for the first
// frame and then fills in at background priority. Everything lands in
// CacheStorage, so the next boot of the same VM makes no requests at all.
import { assetUrl } from '../types';
import type { VmConfig } from './model';
import {
	ASSET_CACHE_NAME,
	PRIORITY_BACKGROUND,
	PRIORITY_BOOT,
	VmAssetScheduler,
	type AssetCacheLike,
	type AssetFetch,
} from './vmAssetScheduler';

export const WORKING_SETS_URL = '/catalogs/vm-working-sets.json';
// a resume pack first read within this many ms of the first frame is fetched beside the snapshot
export const RESUME_BOOT_WINDOW_MS = 2000;
export const DEFAULT_PREFETCH_CAP_MB = 192;
export const SELECT_PREFETCH_CAP_MB = 48;
const CAP_STORAGE_KEY = 'vibebox.prefetchCapMb';

export interface WorkingSetList {
	recorded?: string;
	windowMs?: number;
	// pack URLs relative to the extent map, in first-use order
	packs: string[];
	bytes?: number[];
	firstUseMs?: number[];
	complete?: boolean;
}

export interface WorkingSetEntry {
	extentMap: string;
	resume?: WorkingSetList;
	cold?: WorkingSetList;
}

export interface WorkingSetsDocument {
	version: number;
	sets: Record<string, WorkingSetEntry>;
}

export interface PlannedPack {
	url: string;
	bytes: number;
	firstUseMs: number;
	stage: 'boot' | 'background';
}

// splits a recorded list into what starts with the snapshot and what waits for the first frame
export function planWorkingSet(
	entry: WorkingSetEntry,
	mode: 'resume' | 'cold',
	capBytes: number,
	bootWindowMs = RESUME_BOOT_WINDOW_MS
): PlannedPack[] {
	const list = mode === 'cold' ? entry.cold ?? null : entry.resume ?? entry.cold ?? null;
	if (!list) return [];
	const out: PlannedPack[] = [];
	const seen = new Set<string>();
	let total = 0;
	list.packs.forEach((rel, i) => {
		let url: string;
		try {
			url = new URL(rel, entry.extentMap).href;
		} catch {
			return;
		}
		if (seen.has(url)) return;
		const bytes = list.bytes?.[i] ?? 0;
		if (total + bytes > capBytes) return;
		seen.add(url);
		total += bytes;
		const firstUseMs = list.firstUseMs?.[i] ?? 0;
		out.push({
			url,
			bytes,
			firstUseMs,
			stage: mode === 'cold' || firstUseMs <= bootWindowMs ? 'boot' : 'background',
		});
	});
	return out;
}

// FNV-1a over the extent map: packs are cached under the map they belong to, so
// a regenerated catalog never mixes old packs with a new map
export function extentMapVersion(bytes: Uint8Array): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < bytes.length; i++) {
		h ^= bytes[i];
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(16).padStart(8, '0') + bytes.length.toString(16);
}

export function packCacheKey(packUrl: string, mapVersion: string): string {
	return `${packUrl}#vext-${mapVersion}`;
}

function readCapMb(fallback: number): number {
	try {
		const raw = globalThis.localStorage?.getItem(CAP_STORAGE_KEY);
		const n = raw == null ? NaN : Number(raw);
		if (Number.isFinite(n) && n >= 0) return n;
	} catch {
		// storage blocked: keep the default
	}
	return fallback;
}

async function openAssetCache(): Promise<AssetCacheLike | null> {
	if (typeof caches === 'undefined' || typeof caches.open !== 'function') return null;
	try {
		return await caches.open(ASSET_CACHE_NAME);
	} catch {
		return null;
	}
}

let assetFetch: AssetFetch = (url, init) => fetch(url, { ...init, mode: 'cors' });

// the bridge routes through its Wisp relay fallback for hosts without CORS
export function setVmAssetFetch(fetchImpl: AssetFetch): void {
	assetFetch = fetchImpl;
}

let schedulerInstance: VmAssetScheduler | null = null;
const fetchListeners = new Set<(record: import('./vmAssetScheduler').AssetFetchRecord) => void>();

export function onVmAssetFetch(
	listener: (record: import('./vmAssetScheduler').AssetFetchRecord) => void
): () => void {
	fetchListeners.add(listener);
	return () => fetchListeners.delete(listener);
}

export function vmAssetScheduler(): VmAssetScheduler {
	schedulerInstance ??= new VmAssetScheduler({
		fetchImpl: (url, init) => assetFetch(url, init),
		openCache: openAssetCache,
		onRecord: (record) => {
			for (const listener of fetchListeners) listener(record);
		},
	});
	return schedulerInstance;
}

const revalidated = new Set<string>();

// refreshes a persisted small asset (extent map, manifest) after it was used
// from CacheStorage, for the next boot
function revalidateLater(url: string, used: Uint8Array): void {
	if (revalidated.has(url)) return;
	revalidated.add(url);
	const run = async (): Promise<void> => {
		try {
			const cache = await openAssetCache();
			if (!cache) return;
			const res = await assetFetch(url, { cache: 'no-cache', priority: 'low' });
			if (!res.ok) return;
			const fresh = new Uint8Array(await res.arrayBuffer());
			if (fresh.length === used.length && fresh.every((b, i) => b === used[i])) return;
			await cache.put(url, new Response(fresh));
		} catch {
			// offline or quota: the cached copy stays
		}
	};
	const idle = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void })
		.requestIdleCallback;
	if (idle) idle(() => void run(), { timeout: 20000 });
	else setTimeout(() => void run(), 5000);
}

// small persisted assets: served from CacheStorage when present, refreshed behind the boot
export async function fetchPersistedSmallAsset(
	url: string,
	priority: 0 | 1 | 2 = PRIORITY_BOOT,
	signal?: AbortSignal
): Promise<Uint8Array> {
	const scheduler = vmAssetScheduler();
	const cache = await openAssetCache();
	let cached: Uint8Array | null = null;
	if (cache) {
		try {
			const hit = await cache.match(url);
			if (hit?.ok) cached = new Uint8Array(await hit.arrayBuffer());
		} catch {
			cached = null;
		}
	}
	if (cached) {
		revalidateLater(url, cached);
		return cached;
	}
	return scheduler.request(url, { priority, signal });
}

let workingSetsPromise: Promise<WorkingSetsDocument | null> | null = null;

export function loadWorkingSets(): Promise<WorkingSetsDocument | null> {
	workingSetsPromise ??= (async () => {
		try {
			const bytes = await fetchPersistedSmallAsset(assetUrl(WORKING_SETS_URL), PRIORITY_BOOT);
			const doc = JSON.parse(new TextDecoder().decode(bytes)) as WorkingSetsDocument;
			return doc && doc.sets ? doc : null;
		} catch {
			workingSetsPromise = null;
			return null;
		}
	})();
	return workingSetsPromise;
}

function vmExtentMapUrl(vm: VmConfig): string | null {
	const url = vm.storage.hda?.source === 'remote' ? vm.storage.hda.url : undefined;
	if (!url || !/\.vext(\.br)?$/i.test(url)) return null;
	return url;
}

export function workingSetKey(vm: VmConfig): string {
	return vm.presetKey ?? vm.id;
}

export interface VmPrefetchHandle {
	readonly group: string;
	// true once a recorded working set drives prefetch (blind read-ahead can stay off)
	hasWorkingSet(): boolean;
	// the guest's first frame is up: release the background part of the working set
	firstFrame(): void;
	abort(): void;
	done: Promise<void>;
}

export interface VmPrefetchOptions {
	mode: 'resume' | 'cold';
	stage: 'select' | 'boot';
	// receives each pack and the extent map version its cache key used
	onPack?: (url: string, bytes: Uint8Array) => void;
	capMb?: number;
}

let groupSerial = 0;

export function startVmAssetPrefetch(vm: VmConfig, options: VmPrefetchOptions): VmPrefetchHandle {
	const scheduler = vmAssetScheduler();
	const group = `${vm.id}:${options.stage}:${++groupSerial}`;
	const capMb =
		options.capMb ?? readCapMb(options.stage === 'select' ? SELECT_PREFETCH_CAP_MB : DEFAULT_PREFETCH_CAP_MB);
	const capBytes = capMb * 1048576;
	scheduler.openGroup(group, capBytes);
	let aborted = false;
	let haveSet = false;
	let releaseBackground: () => void = () => {};
	const firstFrameReached = new Promise<void>((resolve) => {
		releaseBackground = resolve;
	});
	const extentMap = vmExtentMapUrl(vm);

	const done = (async () => {
		if (!extentMap) return;
		const [mapBytes, doc] = await Promise.all([
			fetchPersistedSmallAsset(extentMap, PRIORITY_BOOT).catch(() => null),
			loadWorkingSets(),
		]);
		if (aborted || !mapBytes) return;
		const entry = doc?.sets[workingSetKey(vm)];
		if (!entry || entry.extentMap !== extentMap) return;
		const plan = planWorkingSet(entry, options.mode, capBytes);
		if (plan.length === 0) return;
		haveSet = true;
		const version = extentMapVersion(mapBytes);
		const fetchPack = (pack: PlannedPack, priority: 0 | 1 | 2): Promise<void> =>
			scheduler
				.prefetch(pack.url, {
					priority,
					group,
					estimatedBytes: pack.bytes,
					cacheKey: packCacheKey(pack.url, version),
				})
				.then((bytes) => {
					if (bytes && !aborted) options.onPack?.(pack.url, bytes);
				});
		const speculative = options.stage === 'select';
		const boot = plan.filter((p) => p.stage === 'boot');
		const later = plan.filter((p) => p.stage === 'background');
		const bootDone = Promise.all(
			boot.map((p) => fetchPack(p, speculative ? PRIORITY_BACKGROUND : PRIORITY_BOOT))
		);
		if (speculative) {
			await bootDone;
			return;
		}
		await firstFrameReached;
		if (aborted) return;
		await Promise.all([bootDone, ...later.map((p) => fetchPack(p, PRIORITY_BACKGROUND))]);
	})().catch(() => {});

	return {
		group,
		hasWorkingSet: () => haveSet,
		firstFrame: () => releaseBackground(),
		abort: () => {
			if (aborted) return;
			aborted = true;
			releaseBackground();
			scheduler.abortGroup(group);
		},
		done,
	};
}

// on select or hover: warm the snapshot cache and the first part of the working set
let selectHandle: VmPrefetchHandle | null = null;
let selectVmId: string | null = null;

export function prefetchSelectedVm(
	vm: VmConfig | undefined,
	resume: boolean,
	prefetchSnapshot: (url: string) => void
): void {
	if (vm?.id === selectVmId) return;
	selectHandle?.abort();
	selectHandle = null;
	selectVmId = vm?.id ?? null;
	if (!vm || vm.engine !== 'vibedos') return;
	if (resume && vm.stateImageUrl) prefetchSnapshot(vm.stateImageUrl);
	selectHandle = startVmAssetPrefetch(vm, { mode: resume ? 'resume' : 'cold', stage: 'select' });
}
