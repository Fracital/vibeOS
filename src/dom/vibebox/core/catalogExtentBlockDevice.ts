// Flat zero-copy sparse extent block device implementing IdeBlockDevice.
// Maps disk LBA ranges directly onto cached decompressed .vpack.br buffers
// with a flat sorted Uint32Array extent table and a Map COW dirty-sector overlay.

import { brotliDecode } from './brotliDecode';

export const IDE_SECTOR_SIZE = 512;

export interface DirtySectorEntry {
	lba: number;
	data: Uint8Array;
}

export interface IdeBlockDevice {
	readonly sizeBytes: number;
	readonly readOnly?: boolean;
	readSectors(lba: number, count: number): Uint8Array;
	readSectorsInto?(lba: number, count: number, dest: Uint8Array, destOffset: number): boolean;
	writeSectors?(lba: number, data: Uint8Array): void;
	exportDirtySectors?(): DirtySectorEntry[];
	importDirtySectors?(sectors: ReadonlyArray<DirtySectorEntry>): void;
	clearDirtySectors?(): void;
}

export const VEXT_MAGIC_0 = 0x56; // 'V'
export const VEXT_MAGIC_1 = 0x45; // 'E'
export const VEXT_MAGIC_2 = 0x58; // 'X'
export const VEXT_MAGIC_3 = 0x54; // 'T'
export const VEXT_VERSION = 1;
export const EXTENT_STRIDE = 4; // [lbaStart, lbaCount, packId, packByteOffset]

const VEXT_HEADER_BYTES = 28;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface CatalogExtentMapData {
	totalSectors: number;
	sectorSize?: number;
	packUrls: string[];
	extents: Uint32Array;
}

export const VEXT_IDB_NAME = 'vibeos-vext-packs-v1';
export const VEXT_IDB_STORE = 'packs';
export const VEXT_IDB_VERSION = 1;
export const DEFAULT_MAX_PERSISTENT_CACHE_BYTES = 512 * 1024 * 1024;
const DEFAULT_MAX_READ_AHEAD_IN_FLIGHT = 2;

export interface VextPackCacheStats {
	hits: number;
	misses: number;
	writes: number;
	evictions: number;
	quotaErrors: number;
	bytes: number;
	enabled: boolean;
}

export interface VextPackIdbCacheOptions {
	dbName?: string;
	maxBytes?: number;
	idbFactory?: IDBFactory | null;
}

interface CachedPackRecord {
	url: string;
	data: ArrayBuffer;
	byteLength: number;
	lastUsed: number;
}

function getDefaultIdbFactory(): IDBFactory | null {
	try {
		if (typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && globalThis.indexedDB) {
			return globalThis.indexedDB;
		}
	} catch {
		// Accessing indexedDB can throw in sandboxed iframes or restricted contexts.
	}
	return null;
}

function isQuotaExceededError(err: unknown): boolean {
	if (!err || typeof err !== 'object') return false;
	const name = (err as { name?: unknown }).name;
	if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
	const code = (err as { code?: unknown }).code;
	return code === 22 || code === 1014;
}

function toStandaloneArrayBuffer(data: Uint8Array): ArrayBuffer {
	const copy = new Uint8Array(data.byteLength);
	copy.set(data);
	return copy.buffer;
}

function idbRequestToPromise<T>(req: IDBRequest<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
	});
}

// Persistent IndexedDB cache for decoded .vpack.br buffers with bounded LRU eviction.
// Gracefully disables itself when IndexedDB is unavailable (Node, private mode, quota block).
export class VextPackIdbCache {
	private readonly dbName: string;
	private readonly maxBytes: number;
	private readonly factory: IDBFactory | null;
	private dbPromise: Promise<IDBDatabase | null> | null = null;
	private disabled = false;
	private estimatedBytes = 0;
	private bytesScanned = false;
	private writeChain: Promise<void> = Promise.resolve();
	private hits = 0;
	private misses = 0;
	private writes = 0;
	private evictions = 0;
	private quotaErrors = 0;

	constructor(options: VextPackIdbCacheOptions = {}) {
		this.dbName = options.dbName ?? VEXT_IDB_NAME;
		this.maxBytes = Math.max(0, options.maxBytes ?? DEFAULT_MAX_PERSISTENT_CACHE_BYTES);
		this.factory = options.idbFactory === undefined ? getDefaultIdbFactory() : options.idbFactory;
		if (this.factory === null || this.maxBytes === 0) {
			this.disabled = true;
		}
	}

	isAvailable(): boolean {
		return !this.disabled && this.factory !== null;
	}

	getStats(): VextPackCacheStats {
		return {
			hits: this.hits,
			misses: this.misses,
			writes: this.writes,
			evictions: this.evictions,
			quotaErrors: this.quotaErrors,
			bytes: this.estimatedBytes,
			enabled: this.isAvailable(),
		};
	}

	private open(): Promise<IDBDatabase | null> {
		if (!this.isAvailable()) return Promise.resolve(null);
		if (this.dbPromise !== null) return this.dbPromise;
		this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
			let req: IDBOpenDBRequest;
			try {
				req = this.factory!.open(this.dbName, VEXT_IDB_VERSION);
			} catch {
				this.disabled = true;
				resolve(null);
				return;
			}
			req.onupgradeneeded = () => {
				try {
					const db = req.result;
					if (!db.objectStoreNames.contains(VEXT_IDB_STORE)) {
						const store = db.createObjectStore(VEXT_IDB_STORE, { keyPath: 'url' });
						store.createIndex('by_lastUsed', 'lastUsed', { unique: false });
					}
				} catch {
					// Schema creation failed; onerror/onsuccess will settle.
				}
			};
			req.onsuccess = () => {
				const db = req.result;
				db.onversionchange = () => {
					try {
						db.close();
					} catch {
						// Ignore close failures during version change.
					}
					this.dbPromise = null;
				};
				resolve(db);
			};
			req.onerror = () => {
				this.disabled = true;
				resolve(null);
			};
			req.onblocked = () => {
				resolve(null);
			};
		});
		return this.dbPromise;
	}

	private async ensureBytesScanned(db: IDBDatabase): Promise<void> {
		if (this.bytesScanned) return;
		this.bytesScanned = true;
		try {
			const tx = db.transaction(VEXT_IDB_STORE, 'readonly');
			const store = tx.objectStore(VEXT_IDB_STORE);
			let total = 0;
			await new Promise<void>((resolve) => {
				const req = store.openCursor();
				req.onsuccess = () => {
					const cursor = req.result;
					if (!cursor) {
						resolve();
						return;
					}
					const val = cursor.value as Partial<CachedPackRecord> | undefined;
					if (val && typeof val.byteLength === 'number') {
						total += val.byteLength;
					}
					cursor.continue();
				};
				req.onerror = () => resolve();
			});
			this.estimatedBytes = total;
		} catch {
			// Leave estimatedBytes at 0 if cursor scan is unsupported or fails.
		}
	}

	async get(url: string): Promise<Uint8Array | null> {
		if (!this.isAvailable()) return null;
		const db = await this.open();
		if (db === null) return null;
		try {
			const tx = db.transaction(VEXT_IDB_STORE, 'readonly');
			const store = tx.objectStore(VEXT_IDB_STORE);
			const record = (await idbRequestToPromise(store.get(url))) as CachedPackRecord | undefined;
			if (!record || !record.data) {
				this.misses++;
				return null;
			}
			this.hits++;
			// Fire-and-forget LRU timestamp bump so cache reads stay on the fast path.
			void this.touch(db, record);
			return new Uint8Array(record.data);
		} catch {
			this.misses++;
			return null;
		}
	}

	private async touch(db: IDBDatabase, record: CachedPackRecord): Promise<void> {
		try {
			const tx = db.transaction(VEXT_IDB_STORE, 'readwrite');
			const store = tx.objectStore(VEXT_IDB_STORE);
			const updated: CachedPackRecord = {
				url: record.url,
				data: record.data,
				byteLength: record.byteLength,
				lastUsed: Date.now(),
			};
			await idbRequestToPromise(store.put(updated));
		} catch {
			// Best-effort LRU bump; ignore quota or transient write failures.
		}
	}

	put(url: string, data: Uint8Array): Promise<void> {
		if (!this.isAvailable() || data.byteLength === 0 || data.byteLength > this.maxBytes) {
			return Promise.resolve();
		}
		const buf = toStandaloneArrayBuffer(data);
		const byteLength = buf.byteLength;
		const task = this.writeChain.then(() => this.writeInternal(url, buf, byteLength));
		this.writeChain = task.catch(() => {});
		return task;
	}

	private async writeInternal(url: string, data: ArrayBuffer, byteLength: number): Promise<void> {
		const db = await this.open();
		if (db === null) return;
		await this.ensureBytesScanned(db);

		const existingBytes = await this.readEntryByteLength(db, url);
		const projected = this.estimatedBytes - existingBytes + byteLength;
		if (projected > this.maxBytes) {
			await this.evictToFit(db, this.maxBytes - byteLength, url);
		}

		const record: CachedPackRecord = {
			url,
			data,
			byteLength,
			lastUsed: Date.now(),
		};

		try {
			const tx = db.transaction(VEXT_IDB_STORE, 'readwrite');
			await idbRequestToPromise(tx.objectStore(VEXT_IDB_STORE).put(record));
			this.estimatedBytes = Math.max(0, this.estimatedBytes - existingBytes) + byteLength;
			this.writes++;
		} catch (err) {
			if (!isQuotaExceededError(err)) return;
			this.quotaErrors++;
			// Evict oldest entries down to half budget and retry once.
			await this.evictToFit(db, Math.floor(this.maxBytes * 0.5), url);
			try {
				const retryTx = db.transaction(VEXT_IDB_STORE, 'readwrite');
				await idbRequestToPromise(retryTx.objectStore(VEXT_IDB_STORE).put(record));
				this.estimatedBytes = Math.max(0, this.estimatedBytes) + byteLength;
				this.writes++;
			} catch {
				// Still over quota; silently skip persistent write and keep in-memory cache working.
			}
		}
	}

	private async readEntryByteLength(db: IDBDatabase, url: string): Promise<number> {
		try {
			const tx = db.transaction(VEXT_IDB_STORE, 'readonly');
			const record = (await idbRequestToPromise(tx.objectStore(VEXT_IDB_STORE).get(url))) as
				| CachedPackRecord
				| undefined;
			return record && typeof record.byteLength === 'number' ? record.byteLength : 0;
		} catch {
			return 0;
		}
	}

	private async evictToFit(db: IDBDatabase, targetBytes: number, protectedUrl?: string): Promise<number> {
		const goal = Math.max(0, targetBytes);
		let removed = 0;
		try {
			const tx = db.transaction(VEXT_IDB_STORE, 'readwrite');
			const store = tx.objectStore(VEXT_IDB_STORE);
			const source: IDBObjectStore | IDBIndex = store.indexNames.contains('by_lastUsed')
				? store.index('by_lastUsed')
				: store;
			await new Promise<void>((resolve) => {
				const req = source.openCursor();
				req.onsuccess = () => {
					const cursor = req.result;
					if (!cursor || this.estimatedBytes <= goal) {
						resolve();
						return;
					}
					const val = cursor.value as Partial<CachedPackRecord> | undefined;
					if (val && val.url !== protectedUrl) {
						const sz = typeof val.byteLength === 'number' ? val.byteLength : 0;
						cursor.delete();
						this.estimatedBytes = Math.max(0, this.estimatedBytes - sz);
						this.evictions++;
						removed++;
					}
					cursor.continue();
				};
				req.onerror = () => resolve();
			});
		} catch {
			// Ignore cursor eviction errors; caller still catches QuotaExceededError.
		}
		return removed;
	}

	flush(): Promise<void> {
		return this.writeChain;
	}
}

let defaultPersistentCache: VextPackIdbCache | null = null;

export function getDefaultVextPackCache(): VextPackIdbCache {
	if (defaultPersistentCache === null) {
		defaultPersistentCache = new VextPackIdbCache();
	}
	return defaultPersistentCache;
}

export interface CatalogExtentBlockDeviceOptions {
	readOnly?: boolean;
	packs?: ReadonlyArray<Uint8Array | null>;
	syncPackLoader?: (packId: number, url: string) => Uint8Array | null;
	asyncPackLoader?: (url: string) => Promise<Uint8Array>;
	maxCachedBytes?: number;
	persistentCache?: VextPackIdbCache | boolean;
	maxPersistentCacheBytes?: number;
	readAhead?: boolean | PackReadAheadOptions;
	maxReadAheadInFlight?: number;
}

const DEFAULT_MAX_CACHED_BYTES = 128 * 1024 * 1024;

function isBrotliUrl(url: string): boolean {
	return url.split(/[?#]/, 1)[0].toLowerCase().endsWith('.br');
}

function isPermanentFetchError(err: unknown): boolean {
	if (!err || typeof err !== 'object') return false;
	const status = (err as { status?: unknown }).status;
	if (status === 404 || status === 410) return true;
	const msg = err instanceof Error ? err.message : String(err);
	return /\b(?:HTTP\s*)?(?:404|410)\b/i.test(msg);
}

export function isVextBytes(bytes: Uint8Array): boolean {
	return (
		bytes.byteLength >= 4 &&
		bytes[0] === VEXT_MAGIC_0 &&
		bytes[1] === VEXT_MAGIC_1 &&
		bytes[2] === VEXT_MAGIC_2 &&
		bytes[3] === VEXT_MAGIC_3
	);
}

class GrowableWriter {
	private buf: Uint8Array;
	private pos = 0;

	constructor(initialCapacity = 1024) {
		this.buf = new Uint8Array(Math.max(64, initialCapacity));
	}

	private ensure(extra: number): void {
		const needed = this.pos + extra;
		if (needed <= this.buf.byteLength) return;
		let nextCap = this.buf.byteLength;
		while (nextCap < needed) {
			nextCap *= 2;
		}
		const next = new Uint8Array(nextCap);
		next.set(this.buf.subarray(0, this.pos), 0);
		this.buf = next;
	}

	writeU16LE(v: number): void {
		this.ensure(2);
		this.buf[this.pos++] = v & 0xff;
		this.buf[this.pos++] = (v >>> 8) & 0xff;
	}

	writeU32LE(v: number): void {
		this.ensure(4);
		this.buf[this.pos++] = v & 0xff;
		this.buf[this.pos++] = (v >>> 8) & 0xff;
		this.buf[this.pos++] = (v >>> 16) & 0xff;
		this.buf[this.pos++] = (v >>> 24) & 0xff;
	}

	writeU64LE(v: number): void {
		const lo = v >>> 0;
		const hi = Math.floor(v / 0x100000000) >>> 0;
		this.writeU32LE(lo);
		this.writeU32LE(hi);
	}

	writeBytes(src: Uint8Array): void {
		this.ensure(src.byteLength);
		this.buf.set(src, this.pos);
		this.pos += src.byteLength;
	}

	// Unsigned LEB128 supporting 53-bit safe integers.
	writeVarUint(value: number): void {
		this.ensure(10);
		let v = value;
		while (v >= 0x80) {
			this.buf[this.pos++] = (v % 0x80) | 0x80;
			v = Math.floor(v / 0x80);
		}
		this.buf[this.pos++] = v & 0x7f;
	}

	// Signed zigzag LEB128 supporting signed deltas up to +/-2^52.
	writeVarSint(value: number): void {
		const encoded = value >= 0 ? value * 2 : -value * 2 - 1;
		this.writeVarUint(encoded);
	}

	finish(): Uint8Array {
		return this.buf.slice(0, this.pos);
	}
}

function readU16LE(buf: Uint8Array, off: number): number {
	return buf[off] | (buf[off + 1] << 8);
}

function readU32LE(buf: Uint8Array, off: number): number {
	return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

function readU64LE(buf: Uint8Array, off: number): number {
	const lo = readU32LE(buf, off);
	const hi = readU32LE(buf, off + 4);
	return hi * 0x100000000 + lo;
}

export function serializeCatalogExtentMap(map: CatalogExtentMapData): Uint8Array {
	const sectorSize = map.sectorSize ?? IDE_SECTOR_SIZE;
	if (map.extents.length % EXTENT_STRIDE !== 0) {
		throw new Error(`extents Uint32Array length (${map.extents.length}) must be a multiple of ${EXTENT_STRIDE}.`);
	}
	const extentCount = map.extents.length >>> 2;
	const packCount = map.packUrls.length;
	const writer = new GrowableWriter(VEXT_HEADER_BYTES + packCount * 48 + extentCount * 6);

	// Header (28 bytes)
	writer.writeBytes(new Uint8Array([VEXT_MAGIC_0, VEXT_MAGIC_1, VEXT_MAGIC_2, VEXT_MAGIC_3]));
	writer.writeU16LE(VEXT_VERSION);
	writer.writeU16LE(0); // flags
	writer.writeU64LE(map.totalSectors);
	writer.writeU32LE(sectorSize);
	writer.writeU32LE(packCount);
	writer.writeU32LE(extentCount);

	// Pack URLs
	for (let i = 0; i < packCount; i++) {
		const encoded = textEncoder.encode(map.packUrls[i]);
		if (encoded.byteLength > 0xffff) {
			throw new Error(`pack URL at index ${i} exceeds 65535 bytes.`);
		}
		writer.writeU16LE(encoded.byteLength);
		writer.writeBytes(encoded);
	}

	// Delta-encoded sorted extents
	let prevLbaEnd = 0;
	let prevPackId = 0;
	let prevPackEndOffset = 0;
	const ext = map.extents;

	for (let i = 0; i < extentCount; i++) {
		const base = i << 2;
		const lbaStart = ext[base];
		const lbaCount = ext[base + 1];
		const packId = ext[base + 2];
		const packByteOffset = ext[base + 3];

		if (lbaStart < prevLbaEnd) {
			throw new Error(
				`extents must be sorted and non-overlapping (extent ${i} starts at ${lbaStart}, previous ended at ${prevLbaEnd}).`
			);
		}
		if (packId >= packCount) {
			throw new Error(`extent ${i} references packId ${packId}, but packCount is ${packCount}.`);
		}

		const lbaGap = lbaStart - prevLbaEnd;
		const expectedOff = packId === prevPackId ? prevPackEndOffset : 0;
		const deltaOff = packByteOffset - expectedOff;

		writer.writeVarUint(lbaGap);
		writer.writeVarUint(lbaCount);
		writer.writeVarUint(packId);
		writer.writeVarSint(deltaOff);

		prevLbaEnd = lbaStart + lbaCount;
		prevPackId = packId;
		prevPackEndOffset = packByteOffset + lbaCount * sectorSize;
	}

	return writer.finish();
}

export function parseCatalogExtentMap(input: Uint8Array): CatalogExtentMapData {
	const raw = isVextBytes(input) ? input : brotliDecode(input);
	if (raw.byteLength < VEXT_HEADER_BYTES || !isVextBytes(raw)) {
		throw new Error('Invalid CatalogExtentMap: missing VEXT header.');
	}

	const version = readU16LE(raw, 4);
	if (version !== VEXT_VERSION) {
		throw new Error(`Unsupported CatalogExtentMap version ${version} (expected ${VEXT_VERSION}).`);
	}
	const totalSectors = readU64LE(raw, 8);
	const sectorSize = readU32LE(raw, 16);
	const packCount = readU32LE(raw, 20);
	const extentCount = readU32LE(raw, 24);

	let pos = VEXT_HEADER_BYTES;
	const len = raw.byteLength;

	const packUrls: string[] = new Array(packCount);
	for (let i = 0; i < packCount; i++) {
		if (pos + 2 > len) {
			throw new Error(`Truncated VEXT pack URL table at index ${i}.`);
		}
		const urlLen = readU16LE(raw, pos);
		pos += 2;
		if (pos + urlLen > len) {
			throw new Error(`Truncated VEXT pack URL bytes at index ${i}.`);
		}
		packUrls[i] = textDecoder.decode(raw.subarray(pos, pos + urlLen));
		pos += urlLen;
	}

	const extents = new Uint32Array(extentCount * EXTENT_STRIDE);
	const legacyOffs = new Uint32Array(extentCount);
	let prevLbaEnd = 0;
	let prevPackId = 0;
	let prevPackEndOffset = 0;
	let prevOff = 0;
	let specNeg = false;
	let legacyNeg = false;

	for (let i = 0; i < extentCount; i++) {
		// Decode lbaGap
		let lbaGap = 0;
		let mult = 1;
		for (;;) {
			if (pos >= len) throw new Error(`Truncated VEXT extent stream at extent ${i} (lbaGap).`);
			const b = raw[pos++];
			lbaGap += (b & 0x7f) * mult;
			if ((b & 0x80) === 0) break;
			mult *= 128;
		}

		// Decode lbaCount
		let lbaCount = 0;
		mult = 1;
		for (;;) {
			if (pos >= len) throw new Error(`Truncated VEXT extent stream at extent ${i} (lbaCount).`);
			const b = raw[pos++];
			lbaCount += (b & 0x7f) * mult;
			if ((b & 0x80) === 0) break;
			mult *= 128;
		}

		// Decode packId
		let packId = 0;
		mult = 1;
		for (;;) {
			if (pos >= len) throw new Error(`Truncated VEXT extent stream at extent ${i} (packId).`);
			const b = raw[pos++];
			packId += (b & 0x7f) * mult;
			if ((b & 0x80) === 0) break;
			mult *= 128;
		}

		// Decode zigzag deltaOff
		let zz = 0;
		mult = 1;
		for (;;) {
			if (pos >= len) throw new Error(`Truncated VEXT extent stream at extent ${i} (deltaOff).`);
			const b = raw[pos++];
			zz += (b & 0x7f) * mult;
			if ((b & 0x80) === 0) break;
			mult *= 128;
		}
		const deltaOff = zz % 2 === 0 ? zz / 2 : -(zz + 1) / 2;

		const lbaStart = prevLbaEnd + lbaGap;
		const expectedOff = packId === prevPackId ? prevPackEndOffset : 0;
		const packByteOffset = expectedOff + deltaOff;
		const legacyOff = prevOff + deltaOff;
		if (packByteOffset < 0) specNeg = true;
		if (legacyOff < 0) legacyNeg = true;

		const base = i << 2;
		extents[base] = lbaStart >>> 0;
		extents[base + 1] = lbaCount >>> 0;
		extents[base + 2] = packId >>> 0;
		extents[base + 3] = (packByteOffset < 0 ? 0 : packByteOffset) >>> 0;
		legacyOffs[i] = (legacyOff < 0 ? 0 : legacyOff) >>> 0;

		prevLbaEnd = lbaStart + lbaCount;
		prevPackId = packId;
		prevPackEndOffset = packByteOffset + lbaCount * sectorSize;
		prevOff = legacyOff;
	}

	if (specNeg && !legacyNeg) {
		// Some rebuilt VEXT catalogs encoded delta = off - prevOff without resetting
		// on pack switches or advancing by lbaCount * sectorSize; negative spec-v1
		// offsets identify that layout so reads stay aligned instead of wrapping u32.
		for (let i = 0; i < extentCount; i++) {
			extents[(i << 2) + 3] = legacyOffs[i];
		}
	}

	return { totalSectors, sectorSize, packUrls, extents };
}

export interface PackReadAheadOptions {
	// sectors past a sequential read whose packs are fetched ahead: the window starts at the
	// minimum on the second sequential read and doubles per read up to the maximum
	minWindowSectors?: number;
	maxWindowSectors?: number;
	// pack ids returned per read at most
	maxPacks?: number;
	// reads must run in order this many times before read-ahead starts
	minRun?: number;
}

// Read-ahead in disk order for a guest reading sequential sectors. Pack ids do not follow the
// disk: walking the winxp, winnt4 and win98 extent maps in LBA order, the next pack is the
// current id plus one at 107 of 3,636, 17 of 553 and 48 of 2,746 pack changes, so fetching id
// neighbours mostly downloads packs the guest is not about to read. This names the unloaded
// packs that cover the sectors after the read instead.
export class PackReadAhead {
	private readonly dev: CatalogExtentBlockDevice;
	private readonly minWindow: number;
	private readonly maxWindow: number;
	private readonly maxPacks: number;
	private readonly minRun: number;
	private nextLba = -1;
	private run = 0;
	private epochValue = 0;

	constructor(dev: CatalogExtentBlockDevice, options: PackReadAheadOptions = {}) {
		this.dev = dev;
		this.minWindow = Math.max(1, options.minWindowSectors ?? 2048);
		this.maxWindow = Math.max(this.minWindow, options.maxWindowSectors ?? 16384);
		this.maxPacks = Math.max(1, options.maxPacks ?? 4);
		this.minRun = Math.max(1, options.minRun ?? 2);
	}

	// moves on every random access; read-ahead started under an older epoch is stale and the
	// caller cancels it
	get epoch(): number {
		return this.epochValue;
	}

	// records a guest read and returns the unloaded packs to fetch ahead, nearest first; empty
	// for a random access or a run too short to trust
	note(lba: number, count: number): number[] {
		const end = lba + Math.max(1, count);
		// overlapping or slightly skipped reads keep a run going (a chunk read twice, a filesystem
		// skipping one cluster); anything farther is a seek
		const slack = Math.max(256, count);
		if (this.nextLba < 0 || lba > this.nextLba + slack || end < this.nextLba - slack) {
			if (this.nextLba >= 0) this.epochValue++;
			this.run = 1;
			this.nextLba = end;
			return [];
		}
		this.run++;
		if (end > this.nextLba) this.nextLba = end;
		if (this.run < this.minRun) return [];
		const shift = Math.min(20, this.run - this.minRun);
		const window = Math.min(this.maxWindow, this.minWindow * 2 ** shift);
		const ahead = this.dev.collectMissingPackIdsForRange(this.nextLba, window);
		return ahead.length > this.maxPacks ? ahead.slice(0, this.maxPacks) : ahead;
	}
}

export class CatalogExtentBlockDevice implements IdeBlockDevice {
	readonly totalSectors: number;
	readonly sectorSize: number;
	readonly sizeBytes: number;
	readonly readOnly: boolean;
	readonly packUrls: readonly string[];
	readonly extents: Uint32Array;
	readonly extentCount: number;

	private readonly packs: (Uint8Array | null)[];
	private readonly inFlightPacks = new Map<number, Promise<void>>();
	private readonly failedPacks = new Set<number>();
	private readonly packLru = new Map<number, number>();
	private packBytes = 0;
	private readonly maxCachedBytes: number;
	private readonly dirtySectors = new Map<number, Uint8Array>();
	private minDirtyLba = Number.POSITIVE_INFINITY;
	private maxDirtyLba = -1;
	private readonly syncPackLoader: ((packId: number, url: string) => Uint8Array | null) | null;
	private asyncPackLoader: ((url: string) => Promise<Uint8Array>) | null;
	private readonly persistentCache: VextPackIdbCache | null;
	private readAhead: PackReadAhead | null;
	private readAheadEpoch = 0;
	private readAheadInFlight = 0;
	private readonly maxReadAheadInFlight: number;
	private readonly readAheadQueue: number[] = [];

	constructor(map: CatalogExtentMapData, options: CatalogExtentBlockDeviceOptions = {}) {
		if (map.extents.length % EXTENT_STRIDE !== 0) {
			throw new Error(`extents Uint32Array length (${map.extents.length}) must be a multiple of ${EXTENT_STRIDE}.`);
		}
		this.totalSectors = map.totalSectors;
		this.sectorSize = map.sectorSize ?? IDE_SECTOR_SIZE;
		this.sizeBytes = this.totalSectors * this.sectorSize;
		this.readOnly = options.readOnly ?? false;
		this.packUrls = map.packUrls.slice();
		this.extents = map.extents;
		this.extentCount = map.extents.length >>> 2;
		this.syncPackLoader = options.syncPackLoader ?? null;
		this.asyncPackLoader = options.asyncPackLoader ?? null;
		this.maxCachedBytes = options.maxCachedBytes ?? DEFAULT_MAX_CACHED_BYTES;
		this.maxReadAheadInFlight = Math.max(1, options.maxReadAheadInFlight ?? DEFAULT_MAX_READ_AHEAD_IN_FLIGHT);

		if (options.persistentCache === false) {
			this.persistentCache = null;
		} else if (options.persistentCache && typeof options.persistentCache === 'object') {
			this.persistentCache = options.persistentCache;
		} else if (options.maxPersistentCacheBytes !== undefined) {
			this.persistentCache = new VextPackIdbCache({ maxBytes: options.maxPersistentCacheBytes });
		} else {
			this.persistentCache = getDefaultVextPackCache();
		}

		if (options.readAhead === false) {
			this.readAhead = null;
		} else if (options.readAhead && typeof options.readAhead === 'object') {
			this.readAhead = new PackReadAhead(this, options.readAhead);
		} else if (options.readAhead === true || this.asyncPackLoader !== null) {
			this.readAhead = new PackReadAhead(this);
		} else {
			this.readAhead = null;
		}

		this.packs = new Array<Uint8Array | null>(this.packUrls.length).fill(null);
		if (options.packs) {
			const limit = Math.min(options.packs.length, this.packs.length);
			for (let i = 0; i < limit; i++) {
				const pack = options.packs[i] ?? null;
				if (pack !== null) {
					this.storePack(i, pack);
				}
			}
		}
	}

	private touchPack(packId: number): void {
		const size = this.packLru.get(packId);
		if (size === undefined) return;
		this.packLru.delete(packId);
		this.packLru.set(packId, size);
	}

	private storePack(packId: number, data: Uint8Array): void {
		const prev = this.packLru.get(packId);
		if (prev !== undefined) {
			this.packBytes -= prev;
			this.packLru.delete(packId);
		}
		this.failedPacks.delete(packId);
		this.packs[packId] = data;
		const size = data.byteLength;
		this.packLru.set(packId, size);
		this.packBytes += size;
		this.evictPacksIfNeeded(packId);
	}

	private evictPacksIfNeeded(protectedPackId?: number): void {
		if (this.packBytes <= this.maxCachedBytes) return;
		for (const [id, size] of this.packLru) {
			if (this.packBytes <= this.maxCachedBytes) break;
			if (id === protectedPackId || this.inFlightPacks.has(id)) continue;
			this.packLru.delete(id);
			this.packs[id] = null;
			this.packBytes -= size;
		}
	}

	static fromExtentMapBytes(
		bytes: Uint8Array,
		options: CatalogExtentBlockDeviceOptions = {}
	): CatalogExtentBlockDevice {
		return new CatalogExtentBlockDevice(parseCatalogExtentMap(bytes), options);
	}

	get dirtySectorCount(): number {
		return this.dirtySectors.size;
	}

	isPackLoaded(packId: number): boolean {
		return packId >= 0 && packId < this.packs.length && this.packs[packId] !== null;
	}

	getPackData(packId: number): Uint8Array | null {
		if (packId < 0 || packId >= this.packs.length) return null;
		return this.packs[packId];
	}

	setPackData(packId: number, data: Uint8Array, isCompressed = false): Uint8Array {
		if (packId < 0 || packId >= this.packs.length) {
			throw new Error(`packId ${packId} out of bounds (0..${this.packs.length - 1}).`);
		}
		const decoded = isCompressed ? brotliDecode(data) : data;
		this.storePack(packId, decoded);
		return decoded;
	}

	setAsyncPackLoader(loader: ((url: string) => Promise<Uint8Array>) | null, readAheadOptions?: PackReadAheadOptions): void {
		this.asyncPackLoader = loader;
		if (loader !== null && this.readAhead === null) {
			this.readAhead = new PackReadAhead(this, readAheadOptions);
		}
		if (loader === null) {
			this.readAheadQueue.length = 0;
		}
	}

	flushPersistentCache(): Promise<void> {
		return this.persistentCache ? this.persistentCache.flush() : Promise.resolve();
	}

	private scheduleReadAhead(lba: number, count: number): void {
		if (this.readAhead === null || this.asyncPackLoader === null) return;
		const ahead = this.readAhead.note(lba, count);
		if (this.readAhead.epoch !== this.readAheadEpoch) {
			this.readAheadEpoch = this.readAhead.epoch;
			this.readAheadQueue.length = 0;
		}
		if (ahead.length === 0) return;
		const maxQueue = this.maxReadAheadInFlight * 4;
		for (let i = 0; i < ahead.length; i++) {
			if (this.readAheadQueue.length >= maxQueue) break;
			const packId = ahead[i];
			if (
				packId < 0 ||
				packId >= this.packs.length ||
				this.packs[packId] !== null ||
				this.failedPacks.has(packId) ||
				this.inFlightPacks.has(packId) ||
				this.readAheadQueue.includes(packId)
			) {
				continue;
			}
			this.readAheadQueue.push(packId);
		}
		this.drainReadAhead();
	}

	private drainReadAhead(): void {
		const loader = this.asyncPackLoader;
		if (loader === null) return;
		while (this.readAheadInFlight < this.maxReadAheadInFlight && this.readAheadQueue.length > 0) {
			const packId = this.readAheadQueue.shift()!;
			if (
				packId < 0 ||
				packId >= this.packs.length ||
				this.packs[packId] !== null ||
				this.failedPacks.has(packId) ||
				this.inFlightPacks.has(packId)
			) {
				continue;
			}
			this.readAheadInFlight++;
			this.preloadPacks(loader, [packId])
				.catch(() => {
					// Background read-ahead failures are silent so demand reads can retry cleanly.
				})
				.finally(() => {
					this.readAheadInFlight--;
					this.drainReadAhead();
				});
		}
	}

	async preloadPacks(
		fetcher: (url: string) => Promise<Uint8Array>,
		packIds?: ReadonlyArray<number>
	): Promise<void> {
		const ids = packIds ?? Array.from({ length: this.packUrls.length }, (_, i) => i);
		const seen = new Set<number>();
		const tasks: Promise<void>[] = [];
		for (let i = 0; i < ids.length; i++) {
			const packId = ids[i];
			if (packId < 0 || packId >= this.packUrls.length) continue;
			if (this.packs[packId] !== null) {
				this.touchPack(packId);
				continue;
			}
			if (this.failedPacks.has(packId) || seen.has(packId)) continue;
			seen.add(packId);
			const existing = this.inFlightPacks.get(packId);
			if (existing !== undefined) {
				tasks.push(existing);
				continue;
			}
			const url = this.packUrls[packId];
			const cache = this.persistentCache;
			const task = (async () => {
				try {
					if (cache !== null && cache.isAvailable()) {
						const cached = await cache.get(url);
						if (cached !== null) {
							if (this.packs[packId] === null) {
								this.storePack(packId, cached);
							}
							return;
						}
					}
					const bytes = await fetcher(url);
					if (this.packs[packId] === null) {
						const decoded = isBrotliUrl(url) ? brotliDecode(bytes) : bytes;
						this.storePack(packId, decoded);
						if (cache !== null && cache.isAvailable()) {
							void cache.put(url, decoded).catch(() => {});
						}
					}
				} catch (err) {
					if (isPermanentFetchError(err)) {
						this.failedPacks.add(packId);
					}
					throw err;
				} finally {
					this.inFlightPacks.delete(packId);
				}
			})();
			this.inFlightPacks.set(packId, task);
			tasks.push(task);
		}
		if (tasks.length > 0) await Promise.all(tasks);
	}

	// O(log N) binary search returning the extent index covering `lba`, or -1 if in a hole.
	findExtentIndex(lba: number): number {
		let lo = 0;
		let hi = this.extentCount - 1;
		const ext = this.extents;
		while (lo <= hi) {
			const mid = (lo + hi) >>> 1;
			const base = mid << 2;
			const start = ext[base];
			if (lba < start) {
				hi = mid - 1;
			} else if (lba >= start + ext[base + 1]) {
				lo = mid + 1;
			} else {
				return mid;
			}
		}
		return -1;
	}

	// Lower bound: returns the first extent index whose end (lbaStart + lbaCount) > lba.
	private findFirstExtentAtOrAfter(lba: number): number {
		let lo = 0;
		let hi = this.extentCount;
		const ext = this.extents;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			const base = mid << 2;
			if (ext[base] + ext[base + 1] <= lba) {
				lo = mid + 1;
			} else {
				hi = mid;
			}
		}
		return lo;
	}

	// every packId whose extents overlap [lba, lba + count), loaded or not, in disk order;
	// the boot trace records these as the guest's disk working set
	collectPackIdsForRange(lba: number, count: number): number[] {
		if (count <= 0 || this.extentCount === 0) return [];
		const endLba = lba + count;
		const ext = this.extents;
		const out: number[] = [];
		let seen: Set<number> | null = null;
		for (let idx = this.findFirstExtentAtOrAfter(lba); idx < this.extentCount; idx++) {
			const base = idx << 2;
			if (ext[base] >= endLba) break;
			const packId = ext[base + 2];
			if (packId < this.packs.length) {
				if (seen === null) {
					out.push(packId);
					seen = new Set<number>([packId]);
				} else if (!seen.has(packId)) {
					seen.add(packId);
					out.push(packId);
				}
			}
		}
		return out;
	}

	// Collect all unloaded packIds whose extents overlap [lba, lba + count).
	collectMissingPackIdsForRange(lba: number, count: number): number[] {
		if (count <= 0 || this.extentCount === 0) return [];
		const endLba = lba + count;
		const ext = this.extents;
		let idx = this.findFirstExtentAtOrAfter(lba);
		let missing: number[] | null = null;
		let seen: Set<number> | null = null;
		while (idx < this.extentCount) {
			const base = idx << 2;
			const extStart = ext[base];
			if (extStart >= endLba) break;
			const packId = ext[base + 2];
			if (packId < this.packs.length && this.packs[packId] === null) {
				if (missing === null) {
					missing = [packId];
					seen = new Set<number>([packId]);
				} else if (!seen!.has(packId)) {
					seen!.add(packId);
					missing.push(packId);
				}
			}
			idx++;
		}
		return missing ?? [];
	}

	private resolvePack(packId: number): Uint8Array | null {
		let pack = this.packs[packId];
		if (pack !== null) {
			this.touchPack(packId);
			return pack;
		}
		if (this.failedPacks.has(packId)) return null;
		if (this.syncPackLoader !== null) {
			const url = this.packUrls[packId];
			const loaded = this.syncPackLoader(packId, url);
			if (loaded !== null) {
				pack = isBrotliUrl(url) ? brotliDecode(loaded) : loaded;
				this.storePack(packId, pack);
				if (this.persistentCache !== null && this.persistentCache.isAvailable()) {
					void this.persistentCache.put(url, pack).catch(() => {});
				}
				return pack;
			}
			this.failedPacks.add(packId);
		}
		return null;
	}

	readSectorsInto(lba: number, count: number, dest: Uint8Array, destOffset = 0): boolean {
		if (count <= 0) return true;
		const secSize = this.sectorSize;
		const totalBytes = count * secSize;
		if (destOffset < 0 || destOffset + totalBytes > dest.byteLength) return false;
		if (lba < 0 || lba >= this.totalSectors) {
			dest.fill(0, destOffset, destOffset + totalBytes);
			return true;
		}
		if (this.readAhead !== null && this.asyncPackLoader !== null) {
			this.scheduleReadAhead(lba, count);
		}

		// Hot path: single-sector read.
		if (count === 1) {
			if (this.dirtySectors.size > 0 && lba >= this.minDirtyLba && lba <= this.maxDirtyLba) {
				const dirty = this.dirtySectors.get(lba);
				if (dirty !== undefined) {
					dest.set(dirty, destOffset);
					return true;
				}
			}
			const idx = this.findExtentIndex(lba);
			if (idx < 0) {
				dest.fill(0, destOffset, destOffset + secSize);
				return true;
			}
			const base = idx << 2;
			const pack = this.resolvePack(this.extents[base + 2]);
			if (pack === null) {
				dest.fill(0, destOffset, destOffset + secSize);
				return true;
			}
			const packOff = this.extents[base + 3] + (lba - this.extents[base]) * secSize;
			if (packOff + secSize <= pack.byteLength) {
				dest.set(pack.subarray(packOff, packOff + secSize), destOffset);
			} else if (packOff < pack.byteLength) {
				const avail = pack.byteLength - packOff;
				dest.set(pack.subarray(packOff, pack.byteLength), destOffset);
				dest.fill(0, destOffset + avail, destOffset + secSize);
			} else {
				dest.fill(0, destOffset, destOffset + secSize);
			}
			return true;
		}

		// Multi-sector read: advance linearly across sorted extents after one binary search.
		let curLba = lba;
		let remaining = count;
		let outOff = destOffset;
		const ext = this.extents;
		const extCount = this.extentCount;
		let extIdx = this.findFirstExtentAtOrAfter(curLba);

		while (remaining > 0) {
			if (extIdx >= extCount) {
				dest.fill(0, outOff, outOff + remaining * secSize);
				break;
			}
			const base = extIdx << 2;
			const extStart = ext[base];
			const extLen = ext[base + 1];
			const extEnd = extStart + extLen;

			if (curLba < extStart) {
				const holeSectors = Math.min(remaining, extStart - curLba);
				const holeBytes = holeSectors * secSize;
				dest.fill(0, outOff, outOff + holeBytes);
				curLba += holeSectors;
				remaining -= holeSectors;
				outOff += holeBytes;
				continue;
			}

			const takeSectors = Math.min(remaining, extEnd - curLba);
			const takeBytes = takeSectors * secSize;
			const pack = this.resolvePack(ext[base + 2]);
			if (pack === null) {
				dest.fill(0, outOff, outOff + takeBytes);
			} else {
				const packOff = ext[base + 3] + (curLba - extStart) * secSize;
				if (packOff + takeBytes <= pack.byteLength) {
					dest.set(pack.subarray(packOff, packOff + takeBytes), outOff);
				} else if (packOff < pack.byteLength) {
					const avail = pack.byteLength - packOff;
					dest.set(pack.subarray(packOff, pack.byteLength), outOff);
					dest.fill(0, outOff + avail, outOff + takeBytes);
				} else {
					dest.fill(0, outOff, outOff + takeBytes);
				}
			}

			curLba += takeSectors;
			remaining -= takeSectors;
			outOff += takeBytes;
			if (curLba >= extEnd) {
				extIdx++;
			}
		}

		// Overlay COW dirty sectors if any writes overlap [lba, lba + count).
		if (this.dirtySectors.size > 0 && lba + count > this.minDirtyLba && lba <= this.maxDirtyLba) {
			const endLba = lba + count;
			if (this.dirtySectors.size < count) {
				for (const [dirtyLba, dirty] of this.dirtySectors) {
					if (dirtyLba >= lba && dirtyLba < endLba) {
						dest.set(dirty, destOffset + (dirtyLba - lba) * secSize);
					}
				}
			} else {
				for (let i = 0; i < count; i++) {
					const dirty = this.dirtySectors.get(lba + i);
					if (dirty !== undefined) {
						dest.set(dirty, destOffset + i * secSize);
					}
				}
			}
		}

		return true;
	}

	readSectors(lba: number, count: number): Uint8Array {
		const out = new Uint8Array(Math.max(0, count) * this.sectorSize);
		if (count <= 0) return out;
		this.readSectorsInto(lba, count, out, 0);
		return out;
	}

	writeSectors(lba: number, src: Uint8Array): void {
		if (this.readOnly) return;
		if (lba < 0 || lba >= this.totalSectors) return;
		const secSize = this.sectorSize;
		const count = Math.ceil(src.byteLength / secSize);
		for (let i = 0; i < count; i++) {
			const targetLba = lba + i;
			if (targetLba >= this.totalSectors) break;
			const srcOff = i * secSize;
			const avail = Math.min(secSize, src.byteLength - srcOff);
			let sector = this.dirtySectors.get(targetLba);
			if (sector === undefined) {
				sector = new Uint8Array(secSize);
				if (avail < secSize) {
					// Preserve untouched tail bytes of a partial-sector write.
					this.readSectorsInto(targetLba, 1, sector, 0);
				}
				this.dirtySectors.set(targetLba, sector);
				if (targetLba < this.minDirtyLba) this.minDirtyLba = targetLba;
				if (targetLba > this.maxDirtyLba) this.maxDirtyLba = targetLba;
			}
			sector.set(src.subarray(srcOff, srcOff + avail), 0);
		}
	}

	exportDirtySectors(): DirtySectorEntry[] {
		const lbas = Array.from(this.dirtySectors.keys()).sort((a, b) => a - b);
		const out: DirtySectorEntry[] = new Array(lbas.length);
		for (let i = 0; i < lbas.length; i++) {
			const lba = lbas[i];
			const data = this.dirtySectors.get(lba)!;
			out[i] = { lba, data: data.slice() };
		}
		return out;
	}

	importDirtySectors(sectors: ReadonlyArray<DirtySectorEntry>): void {
		this.dirtySectors.clear();
		this.minDirtyLba = Number.POSITIVE_INFINITY;
		this.maxDirtyLba = -1;
		if (this.readOnly) return;
		const secSize = this.sectorSize;
		for (let i = 0; i < sectors.length; i++) {
			const entry = sectors[i];
			if (entry.lba < 0 || entry.lba >= this.totalSectors) continue;
			const copy = new Uint8Array(secSize);
			const avail = Math.min(secSize, entry.data.byteLength);
			copy.set(entry.data.subarray(0, avail), 0);
			this.dirtySectors.set(entry.lba, copy);
			if (entry.lba < this.minDirtyLba) this.minDirtyLba = entry.lba;
			if (entry.lba > this.maxDirtyLba) this.maxDirtyLba = entry.lba;
		}
	}

	clearDirtySectors(): void {
		this.dirtySectors.clear();
		this.minDirtyLba = Number.POSITIVE_INFINITY;
		this.maxDirtyLba = -1;
	}
}
