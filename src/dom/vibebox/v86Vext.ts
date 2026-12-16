// v86 disk helpers shared by the main thread and the v86 worker. Imports nothing from the DOM.

import { CatalogExtentBlockDevice } from './core/catalogExtentBlockDevice';

export interface V86AsyncBufferLike {
	byteLength: number;
	onload?: (ev?: { buffer?: ArrayBuffer }) => void;
	onprogress?: (ev: { loaded: number; total: number }) => void;
	load(): void;
	get(
		offset: number,
		len: number,
		fn: (data: Uint8Array) => void,
		opts?: { signal?: AbortSignal },
	): void;
	set(offset: number, slice: Uint8Array, fn: () => void): void;
	get_state?(): unknown[];
	set_state?(state: unknown[]): void;
}

export function isVextDiskUrl(url?: string): boolean {
	if (!url) return false;
	const clean = url.split('?')[0].toLowerCase();
	return clean.endsWith('.vext') || clean.endsWith('.vext.br');
}


/**
 * v86-compatible async block buffer backed by vibeOS's `.vext.br` streamed
 * `CatalogExtentBlockDevice`, so v86 can boot our streamed Windows/DOS disk images
 * directly without raw whole-file XHR failures.
 */
export class V86VextBlockBuffer implements V86AsyncBufferLike {
	byteLength: number;
	onload?: (ev?: { buffer?: ArrayBuffer }) => void;
	onprogress?: (ev: { loaded: number; total: number }) => void;

	readonly url: string;
	private readonly fetcher: (url: string, signal?: AbortSignal) => Promise<Uint8Array>;
	private readonly onError?: (msg: string) => void;
	private dev: CatalogExtentBlockDevice | null = null;
	private initPromise: Promise<CatalogExtentBlockDevice> | null = null;

	constructor(
		url: string,
		initialSizeBytes = 0,
		opts?: {
			fetcher?: (url: string, signal?: AbortSignal) => Promise<Uint8Array>;
			onError?: (msg: string) => void;
		},
	) {
		this.url = url;
		this.byteLength = Math.max(0, initialSizeBytes);
		this.onError = opts?.onError;
		this.fetcher =
			opts?.fetcher ??
			(async (targetUrl: string, signal?: AbortSignal): Promise<Uint8Array> => {
				const res = await fetch(targetUrl, signal ? { signal } : undefined);
				if (!res.ok) {
					throw new Error(`HTTP ${res.status} fetching ${targetUrl}`);
				}
				return new Uint8Array(await res.arrayBuffer());
			});
	}

	private async ensureLoaded(signal?: AbortSignal): Promise<CatalogExtentBlockDevice> {
		if (this.dev) return this.dev;
		if (this.initPromise) return this.initPromise;
		this.initPromise = (async () => {
			const raw = await this.fetcher(this.url, signal);
			const dev = CatalogExtentBlockDevice.fromExtentMapBytes(raw, { readOnly: false });
			this.dev = dev;
			this.byteLength = dev.sizeBytes;
			return dev;
		})().catch((err) => {
			this.initPromise = null;
			throw err;
		});
		return this.initPromise;
	}

	load(): void {
		void this.ensureLoaded()
			.then((dev) => {
				this.byteLength = dev.sizeBytes;
				this.onprogress?.({ loaded: dev.sizeBytes, total: dev.sizeBytes });
				this.onload?.({});
			})
			.catch((err) => {
				const msg = `Failed to load v86 streamed disk (${this.url}): ${String((err as Error)?.message ?? err)}`;
				this.onError?.(msg);
			});
	}

	get(
		offset: number,
		len: number,
		fn: (data: Uint8Array) => void,
		opts?: { signal?: AbortSignal },
	): void {
		if (len <= 0) {
			fn(new Uint8Array(0));
			return;
		}
		const startLba = Math.floor(offset / 512);
		const endLba = Math.floor((offset + len - 1) / 512);
		const sectorCount = endLba - startLba + 1;
		const leadBytes = offset - startLba * 512;

		void this.ensureLoaded(opts?.signal)
			.then(async (dev) => {
				const missing = dev.collectMissingPackIdsForRange(startLba, sectorCount);
				if (missing.length > 0) {
					await dev.preloadPacks((u) => this.fetcher(u, opts?.signal), missing);
				}
				const sectors = dev.readSectors(startLba, sectorCount);
				fn(sectors.subarray(leadBytes, leadBytes + len));
			})
			.catch((err) => {
				if (!opts?.signal?.aborted) {
					this.onError?.(`v86 disk read error: ${String((err as Error)?.message ?? err)}`);
				}
				fn(new Uint8Array(len));
			});
	}

	set(offset: number, slice: Uint8Array, fn: () => void): void {
		const len = slice.byteLength;
		if (len <= 0) {
			fn();
			return;
		}
		const startLba = Math.floor(offset / 512);
		const endLba = Math.floor((offset + len - 1) / 512);
		const sectorCount = endLba - startLba + 1;
		const leadBytes = offset - startLba * 512;

		void this.ensureLoaded()
			.then(async (dev) => {
				if (leadBytes === 0 && len % 512 === 0) {
					dev.writeSectors(startLba, slice);
				} else {
					const missing = dev.collectMissingPackIdsForRange(startLba, sectorCount);
					if (missing.length > 0) {
						await dev.preloadPacks((u) => this.fetcher(u), missing);
					}
					const buf = dev.readSectors(startLba, sectorCount);
					buf.set(slice, leadBytes);
					dev.writeSectors(startLba, buf);
				}
				fn();
			})
			.catch(() => {
				fn();
			});
	}

	get_state(): unknown[] {
		return [];
	}

	set_state(_state: unknown[]): void {
		// Extent-backed disk state persists via CatalogExtentBlockDevice's write overlay.
	}
}

export function createV86VextBuffer(
	url: string,
	initialSizeBytes = 0,
	opts?: {
		fetcher?: (url: string, signal?: AbortSignal) => Promise<Uint8Array>;
		onError?: (msg: string) => void;
	},
): V86VextBlockBuffer {
	return new V86VextBlockBuffer(url, initialSizeBytes, opts);
}
