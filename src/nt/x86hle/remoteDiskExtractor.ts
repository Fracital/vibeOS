// Lazy streaming NTFS file extractor for chunked remote disk images (e.g. copy.sh windows2k-v2).
// Fetches 256 KiB chunks on demand through a pluggable fetch function (global fetch in Node,
// wispFetch in the browser where i.copy.sh sends no CORS headers), parses MBR + NTFS boot sector,
// fragmented $MFT data runs, USA fixups, $ATTRIBUTE_LIST extensions, $I30 B-tree indexes, and
// resident/non-resident/sparse $DATA streams, with optional IndexedDB caching.

export const DEFAULT_WIN2K_BASE_URL = 'https://i.copy.sh/windows2k-v2/';
export const DEFAULT_CHUNK_SIZE = 262144;
export const DEFAULT_DISK_SIZE = 2147483648;

export const SANDBOXP_WINXP_BASE_URL = 'https://pixelsuft.github.io/SandboXP/xp_out/';
export const SANDBOXP_WINXP_CHUNK_SIZE = 134211;
export const SANDBOXP_WINXP_DISK_SIZE = 2684215296;
export const SANDBOXP_WINXP_PARTITION_OFFSET = 32256; // Sector 63 * 512

export type ChunkUrlFormatter = (chunkIndex: number, start: number, end: number) => string;

export const SANDBOXP_WINXP_CONFIG: Readonly<RemoteDiskOptions> = {
	baseUrl: SANDBOXP_WINXP_BASE_URL,
	totalSize: SANDBOXP_WINXP_DISK_SIZE,
	chunkSize: SANDBOXP_WINXP_CHUNK_SIZE,
	partitionOffset: SANDBOXP_WINXP_PARTITION_OFFSET,
	chunkUrlFormatter: (_chunkIndex: number, start: number): string =>
		`${SANDBOXP_WINXP_BASE_URL}xp-${start}.img`,
};

const CHUNK_IDB_NAME = 'vibeos-win2k-chunks-v1';
const CHUNK_IDB_STORE = 'chunks';
const FILE_IDB_NAME = 'vibeos-win2k-files-v1';
const FILE_IDB_STORE = 'files';

const ATTR_ATTRIBUTE_LIST = 0x20;
const ATTR_FILE_NAME = 0x30;
const ATTR_DATA = 0x80;
const ATTR_INDEX_ROOT = 0x90;
const ATTR_INDEX_ALLOCATION = 0xa0;
const ATTR_END_MARKER = 0xffffffff;

const INDEX_ENTRY_NODE = 0x01;
const INDEX_ENTRY_END = 0x02;

const NTFS_ROOT_DIR_RECORD = 5;
const NTFS_SECTOR_STRIDE = 512;

export type FetchChunkFn = (url: string) => Promise<Uint8Array>;
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface RemoteDiskOptions {
	baseUrl?: string;
	chunkSize?: number;
	totalSize?: number;
	partitionOffset?: number;
	chunkUrlFormatter?: ChunkUrlFormatter;
	fetchChunk?: FetchChunkFn;
	fetch?: FetchLike;
	useIdbCache?: boolean;
	sharedChunkCache?: Map<number, Uint8Array>;
	onProgress?: (loadedBytes: number, detail?: string) => void;
}

export type ChunkedDiskReaderOptions = RemoteDiskOptions;

export interface DiskReaderStats {
	chunksFetched: number;
	memoryCacheHits: number;
	idbCacheHits: number;
	bytesFetched: number;
}

export interface Win2kAppSpec {
	exePath: string;
	companionPaths: readonly string[];
}

export const WIN2K_SYSTEM_PATHS: Readonly<Record<string, Win2kAppSpec>> = {
	winmine: {
		exePath: 'WINNT/system32/winmine.exe',
		companionPaths: [],
	},
	sol: {
		exePath: 'WINNT/system32/sol.exe',
		companionPaths: ['WINNT/system32/cards.dll'],
	},
	freecell: {
		exePath: 'WINNT/system32/freecell.exe',
		companionPaths: ['WINNT/system32/cards.dll'],
	},
	notepad: {
		exePath: 'WINNT/system32/notepad.exe',
		companionPaths: [],
	},
	calc: {
		exePath: 'WINNT/system32/calc.exe',
		companionPaths: [],
	},
	taskmgr: {
		exePath: 'WINNT/system32/taskmgr.exe',
		companionPaths: [],
	},
	regedit: {
		exePath: 'WINNT/regedit.exe',
		companionPaths: [],
	},
	cmd: {
		exePath: 'WINNT/system32/cmd.exe',
		companionPaths: [],
	},
};

export interface ExtractedWin2kBundle {
	exeName: string;
	files: Record<string, Uint8Array>;
}

interface DataRun {
	vcn: number;
	lcn: number; // -1 for sparse (zero-filled) runs
	count: number;
}

interface NtfsAttribute {
	type: number;
	nonResident: boolean;
	name: string;
	flags: number;
	lowestVcn: number;
	highestVcn: number;
	compressionUnit: number;
	realSize: number;
	residentData?: Uint8Array;
	dataRuns?: DataRun[];
}

interface NtfsVolumeInfo {
	partitionOffset: number;
	bytesPerSector: number;
	sectorsPerCluster: number;
	clusterSize: number;
	mftCluster: number;
	mftRecordSize: number;
	indexBlockSize: number;
}

interface SimpleIdbStore {
	get(key: string): Promise<Uint8Array | null>;
	set(key: string, value: Uint8Array): Promise<void>;
}

function openIdbStore(dbName: string, storeName: string): SimpleIdbStore | null {
	if (typeof indexedDB === 'undefined') {
		return null;
	}
	let dbPromise: Promise<IDBDatabase | null> | null = null;

	const getDb = (): Promise<IDBDatabase | null> => {
		if (!dbPromise) {
			dbPromise = new Promise<IDBDatabase | null>((resolve) => {
				try {
					const req = indexedDB.open(dbName, 1);
					req.onupgradeneeded = () => {
						const db = req.result;
						if (!db.objectStoreNames.contains(storeName)) {
							db.createObjectStore(storeName);
						}
					};
					req.onsuccess = () => resolve(req.result);
					req.onerror = () => resolve(null);
				} catch {
					resolve(null);
				}
			});
		}
		return dbPromise;
	};

	return {
		async get(key: string): Promise<Uint8Array | null> {
			const db = await getDb();
			if (!db) return null;
			return new Promise<Uint8Array | null>((resolve) => {
				try {
					const tx = db.transaction(storeName, 'readonly');
					const req = tx.objectStore(storeName).get(key);
					req.onsuccess = () => {
						const val = req.result;
						if (val instanceof Uint8Array) {
							resolve(val);
						} else if (val instanceof ArrayBuffer) {
							resolve(new Uint8Array(val));
						} else {
							resolve(null);
						}
					};
					req.onerror = () => resolve(null);
				} catch {
					resolve(null);
				}
			});
		},
		async set(key: string, value: Uint8Array): Promise<void> {
			const db = await getDb();
			if (!db) return;
			await new Promise<void>((resolve) => {
				try {
					const tx = db.transaction(storeName, 'readwrite');
					tx.objectStore(storeName).put(value, key);
					tx.oncomplete = () => resolve();
					tx.onerror = () => resolve();
					tx.onabort = () => resolve();
				} catch {
					resolve();
				}
			});
		},
	};
}

let chunkIdbStore: SimpleIdbStore | null | undefined;
let fileIdbStore: SimpleIdbStore | null | undefined;

function getChunkIdbStore(): SimpleIdbStore | null {
	if (chunkIdbStore === undefined) {
		chunkIdbStore = openIdbStore(CHUNK_IDB_NAME, CHUNK_IDB_STORE);
	}
	return chunkIdbStore;
}

function getFileIdbStore(): SimpleIdbStore | null {
	if (fileIdbStore === undefined) {
		fileIdbStore = openIdbStore(FILE_IDB_NAME, FILE_IDB_STORE);
	}
	return fileIdbStore;
}

function normalizeBaseUrl(baseUrl: string): string {
	return baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
}

export function createFetchChunk(fetchFn: FetchLike = globalThis.fetch.bind(globalThis)): FetchChunkFn {
	return async (url: string): Promise<Uint8Array> => {
		const res = await fetchFn(url);
		if (!res.ok) {
			throw new Error(`Chunk fetch failed (${res.status} ${res.statusText}): ${url}`);
		}
		const buf = await res.arrayBuffer();
		return new Uint8Array(buf);
	};
}

function resolveFetchChunk(options?: RemoteDiskOptions): FetchChunkFn {
	if (options?.fetchChunk) return options.fetchChunk;
	if (options?.fetch) return createFetchChunk(options.fetch);
	return createFetchChunk();
}

export class ChunkedDiskReader {
	readonly baseUrl: string;
	readonly chunkSize: number;
	readonly totalSize: number;
	readonly stats: DiskReaderStats = {
		chunksFetched: 0,
		memoryCacheHits: 0,
		idbCacheHits: 0,
		bytesFetched: 0,
	};

	private readonly fetchChunk: FetchChunkFn;
	private readonly chunkUrlFormatter?: ChunkUrlFormatter;
	private readonly useIdbCache: boolean;
	private readonly onProgress?: (loadedBytes: number, detail?: string) => void;
	private readonly cache: Map<number, Uint8Array>;
	private readonly inFlight = new Map<number, Promise<Uint8Array>>();

	constructor(options: RemoteDiskOptions = {}) {
		this.baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_WIN2K_BASE_URL);
		this.chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
		this.totalSize = options.totalSize ?? DEFAULT_DISK_SIZE;
		this.chunkUrlFormatter = options.chunkUrlFormatter;
		this.fetchChunk = resolveFetchChunk(options);
		this.useIdbCache = options.useIdbCache ?? typeof indexedDB !== 'undefined';
		this.cache = options.sharedChunkCache ?? new Map<number, Uint8Array>();
		this.onProgress = options.onProgress;
	}

	chunkUrl(chunkIndex: number): string {
		const start = chunkIndex * this.chunkSize;
		const end = Math.min(start + this.chunkSize, this.totalSize);
		if (this.chunkUrlFormatter) {
			return this.chunkUrlFormatter(chunkIndex, start, end);
		}
		return `${this.baseUrl}${start}-${end}.img`;
	}

	private chunkCacheKey(chunkIndex: number): string {
		const start = chunkIndex * this.chunkSize;
		const end = Math.min(start + this.chunkSize, this.totalSize);
		return `${this.baseUrl}|${start}-${end}`;
	}

	private padChunk(raw: Uint8Array, expectedLength: number): Uint8Array {
		if (raw.byteLength >= expectedLength) {
			return raw;
		}
		// Some chunked images (such as SandboXP) strip trailing zero bytes from chunks.
		const padded = new Uint8Array(expectedLength);
		padded.set(raw, 0);
		return padded;
	}

	async getChunk(chunkIndex: number): Promise<Uint8Array> {
		const chunkStart = chunkIndex * this.chunkSize;
		if (chunkIndex < 0 || chunkStart >= this.totalSize) {
			throw new RangeError(`Chunk index ${chunkIndex} out of bounds for disk size ${this.totalSize}`);
		}
		const expectedLength = Math.min(this.chunkSize, this.totalSize - chunkStart);

		const cached = this.cache.get(chunkIndex);
		if (cached) {
			this.stats.memoryCacheHits++;
			return cached;
		}

		const pending = this.inFlight.get(chunkIndex);
		if (pending) {
			return pending;
		}

		const loadPromise = (async (): Promise<Uint8Array> => {
			const idb = this.useIdbCache ? getChunkIdbStore() : null;
			const idbKey = this.chunkCacheKey(chunkIndex);
			if (idb) {
				const fromIdb = await idb.get(idbKey);
				if (fromIdb !== null) {
					const padded = this.padChunk(fromIdb, expectedLength);
					this.stats.idbCacheHits++;
					this.cache.set(chunkIndex, padded);
					return padded;
				}
			}

			const url = this.chunkUrl(chunkIndex);
			const rawData = await this.fetchChunk(url);
			this.stats.chunksFetched++;
			this.stats.bytesFetched += rawData.byteLength;
			const data = this.padChunk(rawData, expectedLength);
			this.cache.set(chunkIndex, data);
			this.onProgress?.(
				this.stats.bytesFetched,
				`Fetched chunk ${this.stats.chunksFetched} (${url.slice(url.lastIndexOf('/') + 1)})`
			);
			if (idb) {
				void idb.set(idbKey, data);
			}
			return data;
		})();

		this.inFlight.set(chunkIndex, loadPromise);
		try {
			return await loadPromise;
		} finally {
			this.inFlight.delete(chunkIndex);
		}
	}

	async readBytes(offset: number, length: number): Promise<Uint8Array> {
		if (offset < 0 || length < 0) {
			throw new RangeError(`Invalid readBytes range: offset=${offset}, length=${length}`);
		}
		if (length === 0) {
			return new Uint8Array(0);
		}
		if (offset + length > this.totalSize) {
			throw new RangeError(`Read past end of disk: ${offset} + ${length} > ${this.totalSize}`);
		}

		const firstChunk = Math.floor(offset / this.chunkSize);
		const lastChunk = Math.floor((offset + length - 1) / this.chunkSize);

		const chunkIndices: number[] = [];
		for (let idx = firstChunk; idx <= lastChunk; idx++) {
			chunkIndices.push(idx);
		}
		const chunks = await Promise.all(chunkIndices.map((idx) => this.getChunk(idx)));

		if (chunks.length === 1) {
			const localOffset = offset - firstChunk * this.chunkSize;
			const chunk = chunks[0];
			if (localOffset + length <= chunk.byteLength) {
				return chunk.slice(localOffset, localOffset + length);
			}
		}

		const out = new Uint8Array(length);
		for (let i = 0; i < chunks.length; i++) {
			const chunk = chunks[i];
			const chunkStart = chunkIndices[i] * this.chunkSize;
			const sliceStart = Math.max(0, offset - chunkStart);
			const sliceEnd = Math.min(chunk.byteLength, offset + length - chunkStart);
			if (sliceEnd > sliceStart) {
				out.set(chunk.subarray(sliceStart, sliceEnd), chunkStart + sliceStart - offset);
			}
		}
		return out;
	}
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
	let out = '';
	const end = Math.min(bytes.length, offset + length);
	for (let i = offset; i < end; i++) {
		out += String.fromCharCode(bytes[i]);
	}
	return out;
}

function readUtf16Le(bytes: Uint8Array, offset: number, charCount: number): string {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let out = '';
	for (let i = 0; i < charCount; i++) {
		const pos = offset + i * 2;
		if (pos + 2 > bytes.byteLength) break;
		out += String.fromCharCode(dv.getUint16(pos, true));
	}
	return out;
}

function readU64AsNumber(dv: DataView, offset: number): number {
	const lo = dv.getUint32(offset, true);
	const hi = dv.getUint32(offset + 4, true);
	return hi * 0x100000000 + lo;
}

function readMftRecordRef(dv: DataView, offset: number): number {
	// NTFS file references store a 48-bit MFT record index in bytes 0..5 and a 16-bit sequence number in bytes 6..7.
	const lo = dv.getUint32(offset, true);
	const hi16 = dv.getUint16(offset + 4, true);
	return hi16 * 0x100000000 + lo;
}

function applyNtfsUsaFixup(record: Uint8Array): Uint8Array {
	const out = record.slice();
	if (out.byteLength < 8) return out;
	const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
	const usaOffset = dv.getUint16(4, true);
	const usaCount = dv.getUint16(6, true);
	if (usaCount < 2 || usaOffset + usaCount * 2 > out.byteLength) {
		return out;
	}
	const usn = dv.getUint16(usaOffset, true);
	for (let i = 1; i < usaCount; i++) {
		const sectorEnd = i * NTFS_SECTOR_STRIDE - 2;
		if (sectorEnd + 2 > out.byteLength) break;
		// Restore the original 2 bytes saved in the USA array if the sector marker matches the USN.
		if (dv.getUint16(sectorEnd, true) === usn) {
			out[sectorEnd] = out[usaOffset + i * 2];
			out[sectorEnd + 1] = out[usaOffset + i * 2 + 1];
		}
	}
	return out;
}

function parseDataRuns(buf: Uint8Array, offset: number, endOffset: number, startVcn: number): DataRun[] {
	const runs: DataRun[] = [];
	let pos = offset;
	let currentLcn = 0;
	let currentVcn = startVcn;

	while (pos < endOffset) {
		const header = buf[pos++];
		if (header === 0) break;

		const lenBytes = header & 0x0f;
		const offBytes = (header >> 4) & 0x0f;
		if (lenBytes === 0 || pos + lenBytes + offBytes > endOffset) break;

		let count = 0;
		for (let i = 0; i < lenBytes; i++) {
			count += buf[pos + i] * 256 ** i;
		}
		pos += lenBytes;

		if (offBytes === 0) {
			runs.push({ vcn: currentVcn, lcn: -1, count });
		} else {
			let delta = 0;
			for (let i = 0; i < offBytes; i++) {
				delta += buf[pos + i] * 256 ** i;
			}
			// Sign-extend based on the highest bit of the last offset byte.
			if ((buf[pos + offBytes - 1] & 0x80) !== 0) {
				delta -= 256 ** offBytes;
			}
			pos += offBytes;
			currentLcn += delta;
			runs.push({ vcn: currentVcn, lcn: currentLcn, count });
		}
		currentVcn += count;
	}

	return runs;
}

function parseAttributesFromMftRecord(record: Uint8Array): NtfsAttribute[] {
	const attrs: NtfsAttribute[] = [];
	if (record.byteLength < 48 || readAscii(record, 0, 4) !== 'FILE') {
		return attrs;
	}
	const dv = new DataView(record.buffer, record.byteOffset, record.byteLength);
	const firstAttrOffset = dv.getUint16(20, true);
	const usedSize = Math.min(dv.getUint32(24, true), record.byteLength);

	let pos = firstAttrOffset;
	while (pos + 16 <= usedSize) {
		const type = dv.getUint32(pos, true);
		if (type === ATTR_END_MARKER || type === 0) break;

		const length = dv.getUint32(pos + 4, true);
		if (length < 16 || pos + length > record.byteLength) break;

		const nonResident = record[pos + 8] !== 0;
		const nameLength = record[pos + 9];
		const nameOffset = dv.getUint16(pos + 10, true);
		const flags = dv.getUint16(pos + 12, true);
		const name = nameLength > 0 ? readUtf16Le(record, pos + nameOffset, nameLength) : '';

		if (!nonResident) {
			if (pos + 24 <= record.byteLength) {
				const valueLength = dv.getUint32(pos + 16, true);
				const valueOffset = dv.getUint16(pos + 20, true);
				const start = pos + valueOffset;
				const end = Math.min(pos + length, start + valueLength);
				attrs.push({
					type,
					nonResident: false,
					name,
					flags,
					lowestVcn: 0,
					highestVcn: 0,
					compressionUnit: 0,
					realSize: Math.max(0, end - start),
					residentData: record.slice(start, end),
				});
			}
		} else if (pos + 64 <= record.byteLength) {
			const lowestVcn = readU64AsNumber(dv, pos + 16);
			const highestVcn = readU64AsNumber(dv, pos + 24);
			const dataRunsOffset = dv.getUint16(pos + 32, true);
			const compressionUnit = dv.getUint16(pos + 34, true);
			const realSize = readU64AsNumber(dv, pos + 48);
			const dataRuns = parseDataRuns(record, pos + dataRunsOffset, pos + length, lowestVcn);
			attrs.push({
				type,
				nonResident: true,
				name,
				flags,
				lowestVcn,
				highestVcn,
				compressionUnit,
				realSize,
				dataRuns,
			});
		}

		pos += length;
	}

	return attrs;
}

function compareNtfsNames(target: string, candidate: string): number {
	// NTFS $I30 indexes sort case-insensitively by uppercase UTF-16 code units.
	const a = target.toUpperCase();
	const b = candidate.toUpperCase();
	const len = Math.min(a.length, b.length);
	for (let i = 0; i < len; i++) {
		const diff = a.charCodeAt(i) - b.charCodeAt(i);
		if (diff !== 0) return diff;
	}
	return a.length - b.length;
}

export class AsyncNtfsVolume {
	readonly disk: ChunkedDiskReader;
	private readonly configuredPartitionOffset?: number;

	private initPromise: Promise<void> | null = null;
	private info: NtfsVolumeInfo | null = null;
	private mftRuns: DataRun[] = [];
	private readonly mftCache = new Map<number, Uint8Array>();
	private readonly mftInFlight = new Map<number, Promise<Uint8Array>>();
	private readonly dirLookupCache = new Map<string, Promise<number | null>>();

	constructor(disk: ChunkedDiskReader, partitionOffset?: number) {
		this.disk = disk;
		this.configuredPartitionOffset = partitionOffset;
	}

	async init(): Promise<void> {
		if (this.info) return;
		if (!this.initPromise) {
			this.initPromise = this.initializeVolume();
		}
		await this.initPromise;
	}

	getVolumeInfo(): NtfsVolumeInfo {
		if (!this.info) {
			throw new Error('AsyncNtfsVolume is not initialized');
		}
		return this.info;
	}

	private async detectPartitionOffset(): Promise<number> {
		if (this.configuredPartitionOffset !== undefined) {
			return this.configuredPartitionOffset;
		}
		const sector0 = await this.disk.readBytes(0, 512);
		if (readAscii(sector0, 3, 8) === 'NTFS    ') {
			return 0;
		}
		if (sector0[510] !== 0x55 || sector0[511] !== 0xaa) {
			throw new Error('Disk image has neither an NTFS boot sector nor a valid MBR signature');
		}
		const dv = new DataView(sector0.buffer, sector0.byteOffset, sector0.byteLength);
		for (let i = 0; i < 4; i++) {
			const entry = 0x1be + i * 16;
			const partType = sector0[entry + 4];
			const startSector = dv.getUint32(entry + 8, true);
			if (partType === 0x07 && startSector > 0) {
				return startSector * 512;
			}
		}
		throw new Error('No NTFS (type 0x07) partition found in MBR');
	}

	private async initializeVolume(): Promise<void> {
		const partitionOffset = await this.detectPartitionOffset();
		const boot = await this.disk.readBytes(partitionOffset, 512);
		if (readAscii(boot, 3, 8) !== 'NTFS    ') {
			throw new Error(`Invalid NTFS boot sector OEM ID at offset ${partitionOffset}`);
		}

		const dv = new DataView(boot.buffer, boot.byteOffset, boot.byteLength);
		const bytesPerSector = dv.getUint16(0x0b, true);
		const sectorsPerCluster = boot[0x0d];
		const clusterSize = bytesPerSector * sectorsPerCluster;
		const mftCluster = readU64AsNumber(dv, 0x30);

		const clustersPerMftRecord = dv.getInt8(0x40);
		const mftRecordSize =
			clustersPerMftRecord < 0 ? 1 << -clustersPerMftRecord : clustersPerMftRecord * clusterSize;

		const clustersPerIndexBlock = dv.getInt8(0x44);
		const indexBlockSize =
			clustersPerIndexBlock < 0 ? 1 << -clustersPerIndexBlock : clustersPerIndexBlock * clusterSize;

		this.info = {
			partitionOffset,
			bytesPerSector,
			sectorsPerCluster,
			clusterSize,
			mftCluster,
			mftRecordSize,
			indexBlockSize,
		};

		// Bootstrap $MFT by reading record 0 directly at mftCluster.
		const mft0Raw = await this.disk.readBytes(partitionOffset + mftCluster * clusterSize, mftRecordSize);
		const mft0 = applyNtfsUsaFixup(mft0Raw);
		if (readAscii(mft0, 0, 4) !== 'FILE') {
			throw new Error('Invalid $MFT record 0 signature');
		}
		this.mftCache.set(0, mft0);

		const attrs0 = parseAttributesFromMftRecord(mft0);
		const dataAttrs = attrs0
			.filter((a) => a.type === ATTR_DATA && a.name === '' && a.nonResident && a.dataRuns)
			.sort((a, b) => a.lowestVcn - b.lowestVcn);

		const initialRuns: DataRun[] = [];
		for (const attr of dataAttrs) {
			if (attr.dataRuns) initialRuns.push(...attr.dataRuns);
		}
		if (initialRuns.length === 0) {
			throw new Error('$MFT record 0 has no non-resident $DATA runs');
		}
		this.mftRuns = initialRuns;

		// If $MFT itself has an $ATTRIBUTE_LIST, merge any extension $DATA runs now that record 0 runs are loaded.
		const attrList = attrs0.find((a) => a.type === ATTR_ATTRIBUTE_LIST);
		if (attrList) {
			const fullAttrs = await this.collectAllAttributes(0, mft0);
			const allMftData = fullAttrs
				.filter((a) => a.type === ATTR_DATA && a.name === '' && a.nonResident && a.dataRuns)
				.sort((a, b) => a.lowestVcn - b.lowestVcn);
			const mergedRuns: DataRun[] = [];
			for (const attr of allMftData) {
				if (attr.dataRuns) mergedRuns.push(...attr.dataRuns);
			}
			if (mergedRuns.length > 0) {
				this.mftRuns = mergedRuns;
			}
		}
	}

	private async readFromRuns(runs: readonly DataRun[], byteOffset: number, length: number): Promise<Uint8Array> {
		const info = this.getVolumeInfo();
		const out = new Uint8Array(length);
		if (length === 0) return out;

		const clusterSize = info.clusterSize;
		const startVcn = Math.floor(byteOffset / clusterSize);
		const endByte = byteOffset + length;
		const endVcn = Math.floor((endByte - 1) / clusterSize);

		const reads: Array<{ dstOffset: number; diskOffset: number; len: number }> = [];

		for (const run of runs) {
			const runStartVcn = run.vcn;
			const runEndVcn = run.vcn + run.count - 1;
			if (runEndVcn < startVcn || runStartVcn > endVcn) {
				continue;
			}

			const runStartByte = runStartVcn * clusterSize;
			const runEndByte = (runStartVcn + run.count) * clusterSize;
			const copyStart = Math.max(byteOffset, runStartByte);
			const copyEnd = Math.min(endByte, runEndByte);
			const copyLen = copyEnd - copyStart;
			if (copyLen <= 0) continue;

			if (run.lcn < 0) {
				// Sparse run: output buffer is already zero-initialized.
				continue;
			}

			const intraRunOffset = copyStart - runStartByte;
			const diskOffset = info.partitionOffset + run.lcn * clusterSize + intraRunOffset;
			reads.push({
				dstOffset: copyStart - byteOffset,
				diskOffset,
				len: copyLen,
			});
		}

		const slices = await Promise.all(reads.map((r) => this.disk.readBytes(r.diskOffset, r.len)));
		for (let i = 0; i < reads.length; i++) {
			out.set(slices[i], reads[i].dstOffset);
		}
		return out;
	}

	async readMftRecord(recordIndex: number): Promise<Uint8Array> {
		await this.init();
		const cached = this.mftCache.get(recordIndex);
		if (cached) return cached;

		const pending = this.mftInFlight.get(recordIndex);
		if (pending) return pending;

		const loadPromise = (async (): Promise<Uint8Array> => {
			const info = this.getVolumeInfo();
			const mftOffset = recordIndex * info.mftRecordSize;
			const raw = await this.readFromRuns(this.mftRuns, mftOffset, info.mftRecordSize);
			const fixed = applyNtfsUsaFixup(raw);
			if (readAscii(fixed, 0, 4) !== 'FILE') {
				throw new Error(`Invalid MFT record ${recordIndex} signature`);
			}
			this.mftCache.set(recordIndex, fixed);
			return fixed;
		})();

		this.mftInFlight.set(recordIndex, loadPromise);
		try {
			return await loadPromise;
		} finally {
			this.mftInFlight.delete(recordIndex);
		}
	}

	private async readAttributeData(attr: NtfsAttribute): Promise<Uint8Array> {
		if (!attr.nonResident) {
			return attr.residentData ?? new Uint8Array(0);
		}
		if (!attr.dataRuns) {
			return new Uint8Array(0);
		}
		return this.readFromRuns(attr.dataRuns, 0, attr.realSize);
	}

	private async collectAllAttributes(recordIndex: number, baseRecord?: Uint8Array): Promise<NtfsAttribute[]> {
		const record = baseRecord ?? (await this.readMftRecord(recordIndex));
		const baseAttrs = parseAttributesFromMftRecord(record);
		const attrListAttr = baseAttrs.find((a) => a.type === ATTR_ATTRIBUTE_LIST);
		if (!attrListAttr) {
			return baseAttrs;
		}

		const listBytes = await this.readAttributeData(attrListAttr);
		const dv = new DataView(listBytes.buffer, listBytes.byteOffset, listBytes.byteLength);
		const extRecords = new Set<number>();

		let pos = 0;
		while (pos + 26 <= listBytes.byteLength) {
			const entryLen = dv.getUint16(pos + 4, true);
			if (entryLen < 26 || pos + entryLen > listBytes.byteLength) break;
			const refRecord = readMftRecordRef(dv, pos + 16);
			if (refRecord !== recordIndex) {
				extRecords.add(refRecord);
			}
			pos += entryLen;
		}

		if (extRecords.size === 0) {
			return baseAttrs;
		}

		const loadedExt = await Promise.all([...extRecords].map((idx) => this.readMftRecord(idx)));
		const merged = [...baseAttrs];
		for (const ext of loadedExt) {
			merged.push(...parseAttributesFromMftRecord(ext));
		}
		return merged;
	}

	private lookupInDirectory(dirRecordIndex: number, targetName: string): Promise<number | null> {
		const key = `${dirRecordIndex}|${targetName.toUpperCase()}`;
		const cached = this.dirLookupCache.get(key);
		if (cached) return cached;
		const promise = this.lookupInDirectoryUncached(dirRecordIndex, targetName).catch((err) => {
			this.dirLookupCache.delete(key);
			throw err;
		});
		this.dirLookupCache.set(key, promise);
		return promise;
	}

	private async lookupInDirectoryUncached(dirRecordIndex: number, targetName: string): Promise<number | null> {
		const info = this.getVolumeInfo();
		const attrs = await this.collectAllAttributes(dirRecordIndex);
		const indexRoot = attrs.find((a) => a.type === ATTR_INDEX_ROOT && a.name === '$I30');
		if (!indexRoot || !indexRoot.residentData || indexRoot.residentData.byteLength < 32) {
			return null;
		}

		const rootData = indexRoot.residentData;
		const rootDv = new DataView(rootData.buffer, rootData.byteOffset, rootData.byteLength);
		const indexBlockSize = rootDv.getUint32(8, true) || info.indexBlockSize;
		const vcnUnitBytes = indexBlockSize >= info.clusterSize ? info.clusterSize : info.bytesPerSector;

		const indexAllocAttrs = attrs
			.filter((a) => a.type === ATTR_INDEX_ALLOCATION && a.name === '$I30' && a.nonResident && a.dataRuns)
			.sort((a, b) => a.lowestVcn - b.lowestVcn);
		const indexAllocRuns: DataRun[] = [];
		for (const attr of indexAllocAttrs) {
			if (attr.dataRuns) indexAllocRuns.push(...attr.dataRuns);
		}

		const searchNode = (
			buf: Uint8Array,
			nodeHeaderOffset: number
		): { found: number } | { nextVcn: number } | null => {
			if (nodeHeaderOffset + 16 > buf.byteLength) return null;
			const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
			const entriesOffset = dv.getUint32(nodeHeaderOffset, true);
			const indexLength = dv.getUint32(nodeHeaderOffset + 4, true);
			const endPos = Math.min(buf.byteLength, nodeHeaderOffset + indexLength);

			let pos = nodeHeaderOffset + entriesOffset;
			while (pos + 16 <= endPos) {
				const fileRef = readMftRecordRef(dv, pos);
				const entryLength = dv.getUint16(pos + 8, true);
				const keyLength = dv.getUint16(pos + 10, true);
				const flags = dv.getUint32(pos + 12, true);
				if (entryLength < 16 || pos + entryLength > buf.byteLength) break;

				const hasSubnode = (flags & INDEX_ENTRY_NODE) !== 0;
				const isEnd = (flags & INDEX_ENTRY_END) !== 0;

				if (isEnd) {
					if (hasSubnode && entryLength >= 24) {
						const subVcn = readU64AsNumber(dv, pos + entryLength - 8);
						return { nextVcn: subVcn };
					}
					return null;
				}

				if (keyLength >= 66 && pos + 16 + 66 <= buf.byteLength) {
					const fnOffset = pos + 16;
					const nameLen = buf[fnOffset + 64];
					const entryName = readUtf16Le(buf, fnOffset + 66, nameLen);
					const cmp = compareNtfsNames(targetName, entryName);
					if (cmp === 0) {
						return { found: fileRef };
					}
					if (cmp < 0) {
						if (hasSubnode && entryLength >= 24) {
							const subVcn = readU64AsNumber(dv, pos + entryLength - 8);
							return { nextVcn: subVcn };
						}
						return null;
					}
				}

				pos += entryLength;
			}
			return null;
		};

		let step = searchNode(rootData, 16);
		let depth = 0;
		const visitedVcns = new Set<number>();

		while (step && 'nextVcn' in step) {
			if (indexAllocRuns.length === 0 || visitedVcns.has(step.nextVcn) || depth > 32) {
				return null;
			}
			visitedVcns.add(step.nextVcn);
			depth++;

			const rawBlock = await this.readFromRuns(indexAllocRuns, step.nextVcn * vcnUnitBytes, indexBlockSize);
			const block = applyNtfsUsaFixup(rawBlock);
			if (readAscii(block, 0, 4) !== 'INDX') {
				return null;
			}
			step = searchNode(block, 24);
		}

		return step && 'found' in step ? step.found : null;
	}

	async resolvePath(winPath: string): Promise<number | null> {
		await this.init();
		const cleaned = winPath
			.replace(/^[A-Za-z]:/, '')
			.replace(/\\/g, '/')
			.replace(/^\/+|\/+$/g, '');
		if (!cleaned) {
			return NTFS_ROOT_DIR_RECORD;
		}

		const segments = cleaned.split('/').filter((s) => s.length > 0 && s !== '.');
		let currentRecord = NTFS_ROOT_DIR_RECORD;
		for (const seg of segments) {
			const next = await this.lookupInDirectory(currentRecord, seg);
			if (next === null) {
				return null;
			}
			currentRecord = next;
		}
		return currentRecord;
	}

	async listDirectory(winPath: string): Promise<string[]> {
		await this.init();
		const dirRecord = await this.resolvePath(winPath);
		if (dirRecord === null) {
			throw new Error(`Directory not found on NTFS volume: ${winPath}`);
		}

		const info = this.getVolumeInfo();
		const attrs = await this.collectAllAttributes(dirRecord);
		const indexRoot = attrs.find((a) => a.type === ATTR_INDEX_ROOT && a.name === '$I30');
		if (!indexRoot || !indexRoot.residentData || indexRoot.residentData.byteLength < 32) {
			return [];
		}

		const rootData = indexRoot.residentData;
		const rootDv = new DataView(rootData.buffer, rootData.byteOffset, rootData.byteLength);
		const indexBlockSize = rootDv.getUint32(8, true) || info.indexBlockSize;
		const vcnUnitBytes = indexBlockSize >= info.clusterSize ? info.clusterSize : info.bytesPerSector;

		const indexAllocAttrs = attrs
			.filter((a) => a.type === ATTR_INDEX_ALLOCATION && a.name === '$I30' && a.nonResident && a.dataRuns)
			.sort((a, b) => a.lowestVcn - b.lowestVcn);
		const indexAllocRuns: DataRun[] = [];
		for (const attr of indexAllocAttrs) {
			if (attr.dataRuns) indexAllocRuns.push(...attr.dataRuns);
		}

		const names = new Set<string>();
		const visitedVcns = new Set<number>();

		const walkNode = async (buf: Uint8Array, nodeHeaderOffset: number): Promise<void> => {
			if (nodeHeaderOffset + 16 > buf.byteLength) return;
			const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
			const entriesOffset = dv.getUint32(nodeHeaderOffset, true);
			const indexLength = dv.getUint32(nodeHeaderOffset + 4, true);
			const endPos = Math.min(buf.byteLength, nodeHeaderOffset + indexLength);
			const subVcns: number[] = [];

			let pos = nodeHeaderOffset + entriesOffset;
			while (pos + 16 <= endPos) {
				const entryLength = dv.getUint16(pos + 8, true);
				const keyLength = dv.getUint16(pos + 10, true);
				const flags = dv.getUint32(pos + 12, true);
				if (entryLength < 16 || pos + entryLength > buf.byteLength) break;

				if ((flags & INDEX_ENTRY_NODE) !== 0 && entryLength >= 24 && indexAllocRuns.length > 0) {
					const subVcn = readU64AsNumber(dv, pos + entryLength - 8);
					if (!visitedVcns.has(subVcn)) {
						visitedVcns.add(subVcn);
						subVcns.push(subVcn);
					}
				}

				if ((flags & INDEX_ENTRY_END) !== 0) {
					break;
				}

				if (keyLength >= 66 && pos + 16 + 66 <= buf.byteLength) {
					const fnOffset = pos + 16;
					const nameLen = buf[fnOffset + 64];
					const namespace = buf[fnOffset + 65];
					// Skip pure DOS 8.3 alias entries (namespace === 2) to avoid duplicates.
					if (namespace !== 2) {
						names.add(readUtf16Le(buf, fnOffset + 66, nameLen));
					}
				}

				pos += entryLength;
			}

			if (subVcns.length > 0) {
				await Promise.all(
					subVcns.map(async (subVcn) => {
						const rawBlock = await this.readFromRuns(indexAllocRuns, subVcn * vcnUnitBytes, indexBlockSize);
						const block = applyNtfsUsaFixup(rawBlock);
						if (readAscii(block, 0, 4) === 'INDX') {
							await walkNode(block, 24);
						}
					}),
				);
			}
		};

		await walkNode(rootData, 16);
		return [...names];
	}

	async readFile(winPath: string): Promise<Uint8Array> {
		await this.init();
		const recordIndex = await this.resolvePath(winPath);
		if (recordIndex === null) {
			throw new Error(`File not found on NTFS volume: ${winPath}`);
		}

		const attrs = await this.collectAllAttributes(recordIndex);
		const dataAttrs = attrs
			.filter((a) => a.type === ATTR_DATA && a.name === '')
			.sort((a, b) => a.lowestVcn - b.lowestVcn);

		if (dataAttrs.length === 0) {
			throw new Error(`No $DATA attribute found for file: ${winPath}`);
		}

		const first = dataAttrs[0];
		if (!first.nonResident) {
			return first.residentData ? first.residentData.slice() : new Uint8Array(0);
		}

		if ((first.flags & 0x0001) !== 0 && first.compressionUnit > 0) {
			throw new Error(`NTFS-compressed file is not supported: ${winPath}`);
		}

		const allRuns: DataRun[] = [];
		for (const attr of dataAttrs) {
			if (attr.dataRuns) allRuns.push(...attr.dataRuns);
		}
		return this.readFromRuns(allRuns, 0, first.realSize);
	}
}

function normalizeWinPathKey(winPath: string): string {
	return winPath
		.replace(/^[A-Za-z]:/, '')
		.replace(/\\/g, '/')
		.replace(/^\/+|\/+$/g, '')
		.toLowerCase();
}

function baseNameOf(winPath: string): string {
	const cleaned = winPath.replace(/\\/g, '/').replace(/\/+$/, '');
	const idx = cleaned.lastIndexOf('/');
	return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

const memoryFileCache = new Map<string, Uint8Array>();
const sharedVolumes = new Map<string, AsyncNtfsVolume>();
const sharedChunkCaches = new Map<string, Map<number, Uint8Array>>();

function getSharedChunkCache(options?: RemoteDiskOptions): Map<number, Uint8Array> {
	const baseUrl = normalizeBaseUrl(options?.baseUrl ?? DEFAULT_WIN2K_BASE_URL);
	const chunkSize = options?.chunkSize ?? DEFAULT_CHUNK_SIZE;
	const totalSize = options?.totalSize ?? DEFAULT_DISK_SIZE;
	const key = `${baseUrl}|${chunkSize}|${totalSize}`;
	let cache = sharedChunkCaches.get(key);
	if (!cache) {
		cache = new Map<number, Uint8Array>();
		sharedChunkCaches.set(key, cache);
	}
	return cache;
}

function warmWin2kIdbStores(useIdb: boolean): void {
	if (!useIdb) return;
	// Eagerly initialize both IDB stores so opening them overlaps with NTFS/network work.
	void getFileIdbStore();
	void getChunkIdbStore();
}

function getOrCreateVolume(options?: RemoteDiskOptions): AsyncNtfsVolume {
	const sharedChunkCache = options?.sharedChunkCache ?? getSharedChunkCache(options);
	// If custom fetchChunk/fetch/onProgress is passed, create a fresh volume instance
	// backed by the shared per-disk chunk cache so MBR/boot/$MFT/directory chunks stay hot across launches.
	if (options?.fetchChunk || options?.fetch || options?.onProgress) {
		const disk = new ChunkedDiskReader({ ...options, sharedChunkCache });
		return new AsyncNtfsVolume(disk, options.partitionOffset);
	}

	const baseUrl = normalizeBaseUrl(options?.baseUrl ?? DEFAULT_WIN2K_BASE_URL);
	const chunkSize = options?.chunkSize ?? DEFAULT_CHUNK_SIZE;
	const totalSize = options?.totalSize ?? DEFAULT_DISK_SIZE;
	const partKey = options?.partitionOffset ?? 'auto';
	const volumeKey = `${baseUrl}|${chunkSize}|${totalSize}|${partKey}`;
	let vol = sharedVolumes.get(volumeKey);
	if (!vol) {
		const disk = new ChunkedDiskReader({ ...options, baseUrl, chunkSize, totalSize, sharedChunkCache });
		vol = new AsyncNtfsVolume(disk, options?.partitionOffset);
		sharedVolumes.set(volumeKey, vol);
	}
	return vol;
}

export async function extractWin2kFile(winPath: string, options?: RemoteDiskOptions): Promise<Uint8Array> {
	const baseUrl = normalizeBaseUrl(options?.baseUrl ?? DEFAULT_WIN2K_BASE_URL);
	const normPath = normalizeWinPathKey(winPath);
	const cacheKey = `${baseUrl}|${normPath}`;
	const useIdb = options?.useIdbCache ?? typeof indexedDB !== 'undefined';
	warmWin2kIdbStores(useIdb);

	const memHit = memoryFileCache.get(cacheKey);
	if (memHit) {
		return memHit.slice();
	}

	if (useIdb) {
		const idb = getFileIdbStore();
		if (idb) {
			const idbHit = await idb.get(cacheKey);
			if (idbHit && idbHit.byteLength > 0) {
				memoryFileCache.set(cacheKey, idbHit);
				return idbHit.slice();
			}
		}
	}

	const volume = getOrCreateVolume(options);
	const bytes = await volume.readFile(winPath);
	memoryFileCache.set(cacheKey, bytes);

	if (useIdb) {
		const idb = getFileIdbStore();
		if (idb) {
			void idb.set(cacheKey, bytes);
		}
	}

	return bytes.slice();
}

export async function extractWin2kBundle(
	exePath: string,
	extraPaths: readonly string[] = [],
	options?: RemoteDiskOptions
): Promise<ExtractedWin2kBundle> {
	const baseUrl = normalizeBaseUrl(options?.baseUrl ?? DEFAULT_WIN2K_BASE_URL);
	const useIdb = options?.useIdbCache ?? typeof indexedDB !== 'undefined';
	warmWin2kIdbStores(useIdb);
	const allPaths = [exePath, ...extraPaths];
	const files: Record<string, Uint8Array> = {};

	// Share one AsyncNtfsVolume across all files in the bundle so MBR/boot/$MFT/directory chunks
	// are fetched only once even when a custom fetchChunk is provided.
	let bundleVolume: AsyncNtfsVolume | null = null;
	const getBundleVolume = (): AsyncNtfsVolume => {
		if (!bundleVolume) {
			bundleVolume = getOrCreateVolume(options);
		}
		return bundleVolume;
	};

	const results = await Promise.all(
		allPaths.map(async (path) => {
			const normPath = normalizeWinPathKey(path);
			const cacheKey = `${baseUrl}|${normPath}`;

			const memHit = memoryFileCache.get(cacheKey);
			if (memHit) {
				return { path, bytes: memHit.slice() };
			}

			if (useIdb) {
				const idb = getFileIdbStore();
				if (idb) {
					const idbHit = await idb.get(cacheKey);
					if (idbHit && idbHit.byteLength > 0) {
						memoryFileCache.set(cacheKey, idbHit);
						return { path, bytes: idbHit.slice() };
					}
				}
			}

			const bytes = await getBundleVolume().readFile(path);
			memoryFileCache.set(cacheKey, bytes);
			if (useIdb) {
				const idb = getFileIdbStore();
				if (idb) {
					void idb.set(cacheKey, bytes);
				}
			}
			return { path, bytes: bytes.slice() };
		})
	);

	for (const { path, bytes } of results) {
		files[baseNameOf(path).toLowerCase()] = bytes;
	}

	return {
		exeName: baseNameOf(exePath),
		files,
	};
}

export async function extractWinXpFile(winPath: string, options?: RemoteDiskOptions): Promise<Uint8Array> {
	return extractWin2kFile(winPath, {
		...SANDBOXP_WINXP_CONFIG,
		...options,
	});
}

export async function extractWinXpBundle(
	exePath: string,
	extraPaths: readonly string[] = [],
	options?: RemoteDiskOptions
): Promise<ExtractedWin2kBundle> {
	return extractWin2kBundle(exePath, extraPaths, {
		...SANDBOXP_WINXP_CONFIG,
		...options,
	});
}

export function clearWin2kExtractorMemoryCache(): void {
	memoryFileCache.clear();
	sharedVolumes.clear();
	sharedChunkCaches.clear();
}
