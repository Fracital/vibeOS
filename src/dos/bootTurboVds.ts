// Fast zero-page-skipping VDS1 snapshot RAM copier and predictive boot extent prefetcher.

export const DEFAULT_TURBO_PAGE_SIZE = 4096;

export interface FastCopyStats {
	totalPages: number;
	copiedPages: number;
	skippedPages: number;
	copiedBytes: number;
	skippedBytes: number;
}

/**
 * Checks whether any byte in `buf[offset .. offset + length)` is non-zero.
 * Uses unrolled 32-bit Uint32Array word scans (unboxed integer registers in V8)
 * when 4-byte aligned, falling back to byte scans for unaligned heads and tails.
 */
export function isBufferRangeNonZero(buf: Uint8Array, offset: number, length: number): boolean {
	if (length <= 0) return false;
	const end = offset + length;
	const absStart = buf.byteOffset + offset;

	// Fast path: 4-byte aligned range with at least 4 bytes.
	if ((absStart & 3) === 0 && length >= 4) {
		const wordCount = length >>> 2;
		const u32 = new Uint32Array(buf.buffer, absStart, wordCount);
		let i = 0;
		const unrolledEnd = wordCount - 7;
		for (; i < unrolledEnd; i += 8) {
			if (
				(u32[i] |
					u32[i + 1] |
					u32[i + 2] |
					u32[i + 3] |
					u32[i + 4] |
					u32[i + 5] |
					u32[i + 6] |
					u32[i + 7]) !== 0
			) {
				return true;
			}
		}
		for (; i < wordCount; i++) {
			if (u32[i] !== 0) return true;
		}
		for (let b = offset + (wordCount << 2); b < end; b++) {
			if (buf[b] !== 0) return true;
		}
		return false;
	}

	// General path for unaligned offsets or short lengths.
	for (let b = offset; b < end; b++) {
		if (buf[b] !== 0) return true;
	}
	return false;
}

/**
 * Copies `src` into freshly-allocated zeroed `dst` while skipping all-zero pages.
 * Touching zero pages in `dst` would force the host OS to fault in and commit
 * physical RAM pages; skipping them keeps unmapped pages copy-on-write zero and
 * avoids polluting CPU caches on 512 MiB to 2048 MiB guest snapshots.
 *
 * Contiguous non-zero pages are batched into a single `dst.set()` memcpy.
 * Callers must ensure `dst` is already zeroed across `[0, src.byteLength)` if
 * skipped zero pages must read as zero.
 */
export function fastCopyNonZeroPages(
	dst: Uint8Array,
	src: Uint8Array,
	pageSize = DEFAULT_TURBO_PAGE_SIZE,
): FastCopyStats {
	const len = src.byteLength;
	if (len > dst.byteLength) {
		throw new RangeError(
			`fastCopyNonZeroPages: source length (${len}) exceeds destination length (${dst.byteLength})`,
		);
	}
	if (len === 0) {
		return {
			totalPages: 0,
			copiedPages: 0,
			skippedPages: 0,
			copiedBytes: 0,
			skippedBytes: 0,
		};
	}

	const pSize = pageSize > 0 ? Math.floor(pageSize) : DEFAULT_TURBO_PAGE_SIZE;
	const fullPages = Math.floor(len / pSize);
	const tailStart = fullPages * pSize;
	const tailLen = len - tailStart;

	let copiedPages = 0;
	let skippedPages = 0;
	let copiedBytes = 0;
	let skippedBytes = 0;

	const absSrc = src.byteOffset;
	const useU32 = (absSrc & 3) === 0 && (pSize & 3) === 0;

	// Create one Uint32Array view over all full pages outside the loop to avoid
	// per-page view allocations and BigInt boxing overhead.
	const u32 = useU32 && fullPages > 0 ? new Uint32Array(src.buffer, absSrc, tailStart >>> 2) : null;
	const wordsPerPage32 = pSize >>> 2;

	let runStart = -1;

	for (let p = 0; p < fullPages; p++) {
		const pageOff = p * pSize;
		let nonZero = false;

		if (u32 !== null) {
			let i = p * wordsPerPage32;
			const end = i + wordsPerPage32;
			const unrolledEnd = end - 7;
			for (; i < unrolledEnd; i += 8) {
				if (
					(u32[i] |
						u32[i + 1] |
						u32[i + 2] |
						u32[i + 3] |
						u32[i + 4] |
						u32[i + 5] |
						u32[i + 6] |
						u32[i + 7]) !== 0
				) {
					nonZero = true;
					break;
				}
			}
			if (!nonZero) {
				for (; i < end; i++) {
					if (u32[i] !== 0) {
						nonZero = true;
						break;
					}
				}
			}
		} else {
			const end = pageOff + pSize;
			for (let b = pageOff; b < end; b++) {
				if (src[b] !== 0) {
					nonZero = true;
					break;
				}
			}
		}

		if (nonZero) {
			if (runStart < 0) runStart = pageOff;
			copiedPages++;
			copiedBytes += pSize;
		} else {
			if (runStart >= 0) {
				dst.set(src.subarray(runStart, pageOff), runStart);
				runStart = -1;
			}
			skippedPages++;
			skippedBytes += pSize;
		}
	}

	if (tailLen > 0) {
		if (isBufferRangeNonZero(src, tailStart, tailLen)) {
			if (runStart < 0) runStart = tailStart;
			copiedPages++;
			copiedBytes += tailLen;
			dst.set(src.subarray(runStart, len), runStart);
			runStart = -1;
		} else {
			if (runStart >= 0) {
				dst.set(src.subarray(runStart, tailStart), runStart);
				runStart = -1;
			}
			skippedPages++;
			skippedBytes += tailLen;
		}
	} else if (runStart >= 0) {
		dst.set(src.subarray(runStart, tailStart), runStart);
		runStart = -1;
	}

	return {
		totalPages: fullPages + (tailLen > 0 ? 1 : 0),
		copiedPages,
		skippedPages,
		copiedBytes,
		skippedBytes,
	};
}

export interface PrefetchableExtentDevice {
	readonly packUrls: readonly string[];
	isPackLoaded(packId: number): boolean;
	collectMissingPackIdsForRange(lba: number, count: number): number[];
	preloadPacks(
		fetcher: (url: string) => Promise<Uint8Array>,
		packIds?: ReadonlyArray<number>,
	): Promise<void>;
}

export interface BootExtentPrefetcherOptions {
	/** Maximum concurrent background pack fetches. Default: 4. */
	maxConcurrency?: number;
	/** Initial sequential lookahead window in sectors. Default: 2048 (1 MiB). */
	minWindowSectors?: number;
	/** Maximum sequential lookahead window in sectors. Default: 16384 (8 MiB). */
	maxWindowSectors?: number;
	/** Maximum packs enqueued per observed read. Default: 8. */
	maxPacksPerRead?: number;
	/** Sequential reads required before predictive read-ahead engages. Default: 2. */
	minSequentialRun?: number;
	/** LBA cluster size in sectors for hot-cluster tracking. Default: 512 (256 KiB). */
	hotClusterSectors?: number;
	/** Hits in a cluster before its neighbor cluster is prefetched. Default: 2. */
	hotClusterThreshold?: number;
	/** Pack fetcher receiving an AbortSignal cancelled on seek or shutdown. */
	fetcher: (url: string, signal: AbortSignal) => Promise<Uint8Array>;
}

export interface BootExtentPrefetcherStats {
	scheduled: number;
	completed: number;
	cancelled: number;
	failed: number;
	deduplicated: number;
	inFlight: number;
	queued: number;
	maxObservedConcurrency: number;
	epoch: number;
	closed: boolean;
}

interface PendingPackTask {
	packId: number;
	epoch: number;
}

interface InFlightPackTask {
	controller: AbortController;
	epoch: number;
	promise: Promise<void>;
}

/**
 * Predictive boot-extent prefetcher for CatalogExtentBlockDevice.
 * Tracks sequential read runs and hot boot LBA clusters, schedules bounded
 * parallel background pack fetches with deduplication, and cancels stale
 * prefetches on random seeks or shutdown.
 */
export class BootExtentPrefetcher {
	private readonly dev: PrefetchableExtentDevice;
	private readonly maxConcurrency: number;
	private readonly minWindowSectors: number;
	private readonly maxWindowSectors: number;
	private readonly maxPacksPerRead: number;
	private readonly minSequentialRun: number;
	private readonly hotClusterSectors: number;
	private readonly hotClusterThreshold: number;
	private readonly fetcher: (url: string, signal: AbortSignal) => Promise<Uint8Array>;

	private nextLba = -1;
	private sequentialRun = 0;
	private epochValue = 0;
	private closed = false;

	private readonly pendingQueue: PendingPackTask[] = [];
	private readonly queuedPackIds = new Set<number>();
	private readonly inFlight = new Map<number, InFlightPackTask>();
	private readonly hotClusterHits = new Map<number, number>();
	private readonly prefetchedClusters = new Set<number>();

	private scheduledCount = 0;
	private completedCount = 0;
	private cancelledCount = 0;
	private failedCount = 0;
	private deduplicatedCount = 0;
	private maxObservedConcurrency = 0;

	constructor(dev: PrefetchableExtentDevice, options: BootExtentPrefetcherOptions) {
		this.dev = dev;
		this.maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? 4));
		this.minWindowSectors = Math.max(1, Math.floor(options.minWindowSectors ?? 2048));
		this.maxWindowSectors = Math.max(this.minWindowSectors, Math.floor(options.maxWindowSectors ?? 16384));
		this.maxPacksPerRead = Math.max(1, Math.floor(options.maxPacksPerRead ?? 8));
		this.minSequentialRun = Math.max(1, Math.floor(options.minSequentialRun ?? 2));
		this.hotClusterSectors = Math.max(1, Math.floor(options.hotClusterSectors ?? 512));
		this.hotClusterThreshold = Math.max(1, Math.floor(options.hotClusterThreshold ?? 2));
		this.fetcher = options.fetcher;
	}

	get epoch(): number {
		return this.epochValue;
	}

	get isClosed(): boolean {
		return this.closed;
	}

	getStats(): BootExtentPrefetcherStats {
		return {
			scheduled: this.scheduledCount,
			completed: this.completedCount,
			cancelled: this.cancelledCount,
			failed: this.failedCount,
			deduplicated: this.deduplicatedCount,
			inFlight: this.inFlight.size,
			queued: this.pendingQueue.length,
			maxObservedConcurrency: this.maxObservedConcurrency,
			epoch: this.epochValue,
			closed: this.closed,
		};
	}

	/**
	 * Records a guest disk read and schedules predictive background prefetches for
	 * upcoming sequential extents and hot boot clusters. Returns newly enqueued pack IDs.
	 */
	observeRead(lba: number, count: number): number[] {
		if (this.closed) return [];
		const clampedCount = Math.max(1, Math.floor(count));
		const end = lba + clampedCount;
		const slack = Math.max(256, clampedCount);
		const newlyScheduled: number[] = [];

		// Track hot boot LBA cluster frequency regardless of sequentiality.
		const clusterId = Math.floor(Math.max(0, lba) / this.hotClusterSectors);
		const hits = (this.hotClusterHits.get(clusterId) ?? 0) + 1;
		this.hotClusterHits.set(clusterId, hits);

		const isSeek = this.nextLba >= 0 && (lba > this.nextLba + slack || end < this.nextLba - slack);
		if (this.nextLba < 0 || isSeek) {
			if (isSeek) {
				this.epochValue++;
				this.cancelStale(this.epochValue);
			}
			this.sequentialRun = 1;
			this.nextLba = end;
		} else {
			this.sequentialRun++;
			if (end > this.nextLba) this.nextLba = end;
		}

		// 1. Hot-cluster neighbor prefetch once a cluster crosses threshold.
		if (hits >= this.hotClusterThreshold && !this.prefetchedClusters.has(clusterId)) {
			this.prefetchedClusters.add(clusterId);
			const hotStart = clusterId * this.hotClusterSectors;
			const hotPacks = this.dev.collectMissingPackIdsForRange(hotStart, this.hotClusterSectors * 2);
			for (let i = 0; i < hotPacks.length && newlyScheduled.length < this.maxPacksPerRead; i++) {
				if (this.enqueuePack(hotPacks[i], this.epochValue)) {
					newlyScheduled.push(hotPacks[i]);
				}
			}
		}

		// 2. Predictive sequential lookahead with exponential window growth.
		if (this.sequentialRun >= this.minSequentialRun && newlyScheduled.length < this.maxPacksPerRead) {
			const shift = Math.min(20, this.sequentialRun - this.minSequentialRun);
			const window = Math.min(this.maxWindowSectors, this.minWindowSectors * 2 ** shift);
			const aheadPacks = this.dev.collectMissingPackIdsForRange(this.nextLba, window);
			for (let i = 0; i < aheadPacks.length && newlyScheduled.length < this.maxPacksPerRead; i++) {
				if (this.enqueuePack(aheadPacks[i], this.epochValue)) {
					newlyScheduled.push(aheadPacks[i]);
				}
			}
		}

		this.drainQueue();
		return newlyScheduled;
	}

	/**
	 * Proactively schedules missing packs for known boot LBA ranges (for example
	 * partition table, bootloader, kernel, and registry hive extents).
	 */
	primeBootRanges(ranges: ReadonlyArray<{ lba: number; count: number }>): number[] {
		if (this.closed) return [];
		const newlyScheduled: number[] = [];
		for (let i = 0; i < ranges.length; i++) {
			const r = ranges[i];
			const missing = this.dev.collectMissingPackIdsForRange(r.lba, r.count);
			for (let j = 0; j < missing.length; j++) {
				if (this.enqueuePack(missing[j], this.epochValue)) {
					newlyScheduled.push(missing[j]);
				}
			}
		}
		this.drainQueue();
		return newlyScheduled;
	}

	/**
	 * Schedules specific pack IDs directly with deduplication and bounded concurrency.
	 */
	prefetchPacks(packIds: ReadonlyArray<number>): number[] {
		if (this.closed) return [];
		const newlyScheduled: number[] = [];
		for (let i = 0; i < packIds.length; i++) {
			if (this.enqueuePack(packIds[i], this.epochValue)) {
				newlyScheduled.push(packIds[i]);
			}
		}
		this.drainQueue();
		return newlyScheduled;
	}

	/**
	 * Cancels all queued and in-flight prefetches from epochs older than `minEpoch`.
	 */
	cancelStale(minEpoch: number): number {
		let cancelled = 0;

		// Drop stale queued items.
		if (this.pendingQueue.length > 0) {
			let writeIdx = 0;
			for (let i = 0; i < this.pendingQueue.length; i++) {
				const item = this.pendingQueue[i];
				if (item.epoch < minEpoch) {
					this.queuedPackIds.delete(item.packId);
					this.cancelledCount++;
					cancelled++;
				} else {
					this.pendingQueue[writeIdx++] = item;
				}
			}
			this.pendingQueue.length = writeIdx;
		}

		// Abort stale in-flight fetches.
		for (const [, task] of this.inFlight) {
			if (task.epoch < minEpoch && !task.controller.signal.aborted) {
				task.controller.abort();
				cancelled++;
			}
		}

		return cancelled;
	}

	/**
	 * Permanently stops scheduling new prefetches and aborts all pending and in-flight work.
	 */
	shutdown(): void {
		if (this.closed) return;
		this.closed = true;
		this.epochValue++;

		for (let i = 0; i < this.pendingQueue.length; i++) {
			this.queuedPackIds.delete(this.pendingQueue[i].packId);
			this.cancelledCount++;
		}
		this.pendingQueue.length = 0;

		for (const [, task] of this.inFlight) {
			if (!task.controller.signal.aborted) {
				task.controller.abort();
			}
		}
	}

	/**
	 * Waits until all currently queued and in-flight prefetches settle.
	 */
	async flush(): Promise<void> {
		while (this.inFlight.size > 0 || (this.pendingQueue.length > 0 && !this.closed)) {
			this.drainQueue();
			const active = Array.from(this.inFlight.values(), (t) => t.promise);
			if (active.length === 0) break;
			await Promise.allSettled(active);
		}
	}

	private enqueuePack(packId: number, epoch: number): boolean {
		if (packId < 0 || packId >= this.dev.packUrls.length) return false;
		if (this.dev.isPackLoaded(packId)) {
			this.deduplicatedCount++;
			return false;
		}
		if (this.queuedPackIds.has(packId) || this.inFlight.has(packId)) {
			this.deduplicatedCount++;
			return false;
		}
		this.queuedPackIds.add(packId);
		this.pendingQueue.push({ packId, epoch });
		this.scheduledCount++;
		return true;
	}

	private drainQueue(): void {
		while (!this.closed && this.inFlight.size < this.maxConcurrency && this.pendingQueue.length > 0) {
			const next = this.pendingQueue.shift()!;
			this.queuedPackIds.delete(next.packId);
			if (this.dev.isPackLoaded(next.packId)) {
				this.deduplicatedCount++;
				continue;
			}
			this.startPackFetch(next.packId, next.epoch);
		}
	}

	private startPackFetch(packId: number, epoch: number): void {
		const controller = new AbortController();
		const promise = (async () => {
			try {
				await this.dev.preloadPacks(
					(url) => this.fetcher(url, controller.signal),
					[packId],
				);
				if (controller.signal.aborted) {
					this.cancelledCount++;
				} else {
					this.completedCount++;
				}
			} catch {
				if (controller.signal.aborted) {
					this.cancelledCount++;
				} else {
					this.failedCount++;
				}
			} finally {
				this.inFlight.delete(packId);
				this.drainQueue();
			}
		})();

		this.inFlight.set(packId, { controller, epoch, promise });
		if (this.inFlight.size > this.maxObservedConcurrency) {
			this.maxObservedConcurrency = this.inFlight.size;
		}
	}
}
