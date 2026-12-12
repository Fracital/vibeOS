// Icons of .exe (and .scr, .cpl) files on VM disks for the file manager, read the cheap way:
//   - only the PE headers, the resource directory and the one RT_ICON image are read, with
//     ranged reads (a 32x32 icon of a 4 MB program costs about 4 KiB of file data)
//   - the image is decoded and PNG-encoded on the host worker pool (src/dos/hostPool.ts),
//     inline where the pool is unavailable
//   - identical icon images share one decoded PNG and one blob URL
//   - results persist in IndexedDB keyed by disk, path, size and mtime, so a folder shows
//     its icons from the cache on the next visit and after a reload
import { iconImageToPng } from '../dos/hostPoolPeIcon';

export interface ExeIconSource {
	size: number;
	readRange(offset: number, length: number): Promise<Uint8Array>;
}

// the size the file manager draws (22 px slots): the first image at least this big wins
const WANT_SIZE = 24;
const MAX_ICON_BYTES = 256 * 1024;
const RSRC_FIRST_READ = 16 * 1024;
const NE_MAX_FILE = 2 * 1024 * 1024;
const RT_ICON = 3;
const RT_GROUP_ICON = 14;

const u16 = (b: Uint8Array, o: number): number => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number): number => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;

interface Section {
	va: number;
	vsize: number;
	raw: number;
	rawSize: number;
}

interface IconImageBytes {
	kind: 'png' | 'dib' | 'ne';
	bytes: Uint8Array;
}

// a reader over a file that keeps what it fetched, so the walk through the resource
// tree costs one or two ranged reads
class RangeCache {
	private readonly blocks: Array<{ off: number; data: Uint8Array }> = [];
	private readonly src: ExeIconSource;

	constructor(src: ExeIconSource) {
		this.src = src;
	}

	async read(off: number, len: number): Promise<Uint8Array> {
		for (const b of this.blocks) {
			if (off >= b.off && off + len <= b.off + b.data.length) return b.data.subarray(off - b.off, off - b.off + len);
		}
		const data = await this.src.readRange(off, len);
		this.blocks.push({ off, data });
		return data;
	}
}

// the RT_ICON image of the first icon group of a PE or NE module that best fits WANT_SIZE
export async function readExeIconImage(src: ExeIconSource): Promise<IconImageBytes | null> {
	if (src.size < 64) return null;
	const io = new RangeCache(src);
	let head = await io.read(0, Math.min(src.size, 4096));
	if (head[0] !== 0x4d || head[1] !== 0x5a) return null;
	const peOff = u32(head, 0x3c);
	if (peOff + 24 > src.size) return null;
	if (peOff + 512 > head.length) head = await io.read(peOff, Math.min(4096, src.size - peOff)).then((h) => {
		const merged = new Uint8Array(peOff + h.length);
		merged.set(h, peOff);
		return merged;
	});
	if (head[peOff] === 0x4e && head[peOff + 1] === 0x45) {
		// 16-bit modules are small; their resource table is not worth a second parser
		if (src.size > NE_MAX_FILE) return null;
		return { kind: 'ne', bytes: await io.read(0, src.size) };
	}
	if (head[peOff] !== 0x50 || head[peOff + 1] !== 0x45 || head[peOff + 2] !== 0 || head[peOff + 3] !== 0) return null;
	const sectionCount = u16(head, peOff + 6);
	const optSize = u16(head, peOff + 20);
	const opt = peOff + 24;
	const magic = u16(head, opt);
	const ddBase = opt + (magic === 0x20b ? 112 : 96);
	const ddCount = u32(head, opt + (magic === 0x20b ? 108 : 92));
	if (ddCount < 3) return null;
	const rsrcRva = u32(head, ddBase + 16);
	const rsrcSize = u32(head, ddBase + 20);
	if (!rsrcRva || !rsrcSize) return null;
	const secBase = opt + optSize;
	if (secBase + sectionCount * 40 > head.length) return null;
	const sections: Section[] = [];
	for (let i = 0; i < sectionCount; i++) {
		const o = secBase + i * 40;
		sections.push({ vsize: u32(head, o + 8), va: u32(head, o + 12), rawSize: u32(head, o + 16), raw: u32(head, o + 20) });
	}
	const rvaToOff = (rva: number): number | null => {
		for (const s of sections) {
			if (rva >= s.va && rva < s.va + Math.max(s.vsize, s.rawSize)) return s.raw + (rva - s.va);
		}
		return null;
	};
	const rsrcOff = rvaToOff(rsrcRva);
	if (rsrcOff === null || rsrcOff >= src.size) return null;
	const rsrcLen = Math.min(rsrcSize, src.size - rsrcOff);
	const firstLen = Math.min(rsrcLen, RSRC_FIRST_READ);
	await io.read(rsrcOff, firstLen);
	const at = (rel: number, len: number): Promise<Uint8Array> =>
		rel < 0 || rel >= rsrcLen ? Promise.resolve(new Uint8Array(0)) : io.read(rsrcOff + rel, Math.min(len, rsrcLen - rel));

	// IMAGE_RESOURCE_DIRECTORY entries: named entries first, then ids ascending, as the
	// loader and ExtractIcon enumerate them
	const dirEntries = async (rel: number): Promise<Array<{ id: number | null; sub: boolean; off: number }>> => {
		const hdr = await at(rel, 16);
		if (hdr.length < 16) return [];
		const n = u16(hdr, 12) + u16(hdr, 14);
		if (n > 4096) return [];
		const body = await at(rel + 16, n * 8);
		const out: Array<{ id: number | null; sub: boolean; off: number }> = [];
		for (let i = 0; i < n && i * 8 + 8 <= body.length; i++) {
			const name = u32(body, i * 8);
			const data = u32(body, i * 8 + 4);
			out.push({ id: name >= 0x80000000 ? null : name, sub: data >= 0x80000000, off: data & 0x7fffffff });
		}
		return out;
	};
	const leafOf = async (entry: { sub: boolean; off: number }): Promise<{ rva: number; size: number } | null> => {
		let cur = entry;
		for (let depth = 0; cur.sub && depth < 3; depth++) {
			const next = (await dirEntries(cur.off))[0];
			if (!next) return null;
			cur = next;
		}
		if (cur.sub) return null;
		const leaf = await at(cur.off, 16);
		if (leaf.length < 8) return null;
		return { rva: u32(leaf, 0), size: u32(leaf, 4) };
	};
	const readRva = async (rva: number, size: number): Promise<Uint8Array | null> => {
		const off = rvaToOff(rva);
		if (off === null || size <= 0 || size > MAX_ICON_BYTES || off + size > src.size) return null;
		return io.read(off, size);
	};

	const types = await dirEntries(0);
	const groupType = types.find((t) => t.id === RT_GROUP_ICON && t.sub);
	const iconType = types.find((t) => t.id === RT_ICON && t.sub);
	if (!groupType || !iconType) return null;
	const groups = await dirEntries(groupType.off);
	if (groups.length === 0) return null;
	const groupLeaf = await leafOf(groups[0]);
	if (!groupLeaf) return null;
	const dir = await readRva(groupLeaf.rva, Math.min(groupLeaf.size, 6 + 14 * 64));
	if (!dir || dir.length < 6) return null;
	const count = Math.min(u16(dir, 4), Math.floor((dir.length - 6) / 14));
	const cands: Array<{ size: number; bits: number; colors: number; bytes: number; id: number }> = [];
	for (let i = 0; i < count; i++) {
		const o = 6 + i * 14;
		const colorCount = dir[o + 2];
		const rawBits = u16(dir, o + 6);
		const bits = rawBits || (colorCount > 0 ? Math.ceil(Math.log2(colorCount)) : 32);
		const colors = colorCount > 0 ? colorCount : 1 << Math.min(bits, 24);
		cands.push({ size: dir[o] || 256, bits, colors, bytes: u32(dir, o + 8), id: u16(dir, o + 12) });
	}
	const fit = (c: { size: number }): number => (c.size >= WANT_SIZE ? c.size - WANT_SIZE : 1000 + WANT_SIZE - c.size);
	cands.sort((x, y) => fit(x) - fit(y) || y.bits - x.bits || y.colors - x.colors);
	const icons = await dirEntries(iconType.off);
	for (const c of cands) {
		const entry = icons.find((e) => e.id === c.id);
		if (!entry) continue;
		const leaf = await leafOf(entry);
		if (!leaf) continue;
		const bytes = await readRva(leaf.rva, leaf.size);
		if (!bytes || bytes.length < 40) continue;
		const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
		return { kind: png ? 'png' : 'dib', bytes };
	}
	return null;
}

const contentKey = (b: Uint8Array): string => {
	let h1 = 0x811c9dc5;
	let h2 = 0;
	for (let i = 0; i < b.length; i++) {
		h1 = Math.imul(h1 ^ b[i], 0x01000193);
		h2 = (h2 * 31 + b[i]) | 0;
	}
	return `${b.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
};

const byContent = new Map<string, Promise<{ url: string; png: Uint8Array } | null>>();

async function pngUrlFor(img: IconImageBytes): Promise<{ url: string; png: Uint8Array } | null> {
	const key = contentKey(img.bytes);
	let pending = byContent.get(key);
	if (!pending) {
		pending = (async () => {
			let png: Uint8Array | null;
			if (img.kind === 'png') {
				png = img.bytes.slice();
			} else {
				// loaded on first use: node tooling imports this module, and hostPool.ts needs a browser
				const pool = (await import('../dos/hostPool')).getHostPool();
				if (pool) {
					const input = new Uint8Array(img.bytes.length + 1);
					input[0] = img.kind === 'ne' ? 1 : 0;
					input.set(img.bytes, 1);
					try {
						const out = await pool.run('pe-icon-png', input);
						png = out.length ? out.slice() : null;
					} catch {
						png = iconImageToPng(img.kind, img.bytes);
					}
				} else {
					png = iconImageToPng(img.kind, img.bytes);
				}
			}
			return png ? { url: URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' })), png } : null;
		})();
		byContent.set(key, pending);
	}
	return pending;
}

// ---------------------------------------------------------------------------
// IndexedDB: key -> PNG bytes (or null for a file without an icon)
// ---------------------------------------------------------------------------

const DB_NAME = 'vibeos-exe-icons';
const STORE = 'icons';
let dbPromise: Promise<IDBDatabase | null> | null = null;

const openDb = (): Promise<IDBDatabase | null> => {
	dbPromise ??= new Promise((resolve) => {
		try {
			if (typeof indexedDB === 'undefined') return resolve(null);
			const req = indexedDB.open(DB_NAME, 2);
			req.onupgradeneeded = () => {
				const db = req.result;
				if (db.objectStoreNames.contains(STORE)) db.deleteObjectStore(STORE);
				db.createObjectStore(STORE);
			};
			req.onsuccess = () => resolve(req.result);
			req.onerror = () => resolve(null);
			req.onblocked = () => resolve(null);
		} catch {
			resolve(null);
		}
	});
	return dbPromise;
};

// opened when the file manager module loads: the first open waits behind the desktop's own
// IndexedDB work at startup (about 2 s under load), which the first folder should not
void openDb();

type Stored = { png: Uint8Array | null };
let pendingGets = new Map<string, Array<(v: Stored | undefined) => void>>();
let getTimer = 0;

// lookups made in the same frame share one transaction
const dbGet = (key: string): Promise<Stored | undefined> =>
	new Promise((resolve) => {
		const list = pendingGets.get(key);
		if (list) list.push(resolve);
		else pendingGets.set(key, [resolve]);
		if (!getTimer) getTimer = setTimeout(flushGets, 0) as unknown as number;
	});

async function flushGets(): Promise<void> {
	getTimer = 0;
	const batch = pendingGets;
	pendingGets = new Map();
	const db = await openDb();
	if (!db) {
		for (const list of batch.values()) for (const r of list) r(undefined);
		return;
	}
	try {
		const store = db.transaction(STORE, 'readonly').objectStore(STORE);
		for (const [key, list] of batch) {
			const req = store.get(key);
			req.onsuccess = () => {
				for (const r of list) r(req.result as Stored | undefined);
			};
			req.onerror = () => {
				for (const r of list) r(undefined);
			};
		}
	} catch {
		for (const list of batch.values()) for (const r of list) r(undefined);
	}
}

let pendingPuts = new Map<string, Stored>();
let putTimer = 0;

const dbPut = (key: string, value: Stored): void => {
	pendingPuts.set(key, value);
	if (!putTimer) putTimer = setTimeout(flushPuts, 250) as unknown as number;
};

async function flushPuts(): Promise<void> {
	putTimer = 0;
	const batch = pendingPuts;
	pendingPuts = new Map();
	const db = await openDb();
	if (!db) return;
	try {
		const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
		for (const [key, value] of batch) store.put(value, key);
	} catch {
		// quota or a closed database: the icons stay in memory for this page
	}
}

// ---------------------------------------------------------------------------
// the loader the file manager calls per visible row
// ---------------------------------------------------------------------------

export interface ExeIconRequest {
	diskId: string;
	relPath: string;
	size: number;
	mtimeMs: number;
	source: ExeIconSource;
	// false once the row scrolled away: a queued read for it is dropped
	wanted?: () => boolean;
	// the icon built ahead of time for this disk (PNG, null for none, undefined to read it)
	prebuilt?: () => Promise<Uint8Array | null | undefined>;
}

const MAX_CONCURRENT_READS = Math.max(4, Math.min(8, (globalThis.navigator?.hardwareConcurrency ?? 4) >> 1));
const memory = new Map<string, string | null>();
const inFlight = new Map<string, { promise: Promise<string | null>; wants: Array<() => boolean> }>();
const queue: Array<() => void> = [];
let active = 0;

const cacheKeyOf = (r: Pick<ExeIconRequest, 'diskId' | 'relPath' | 'size' | 'mtimeMs'>): string =>
	// whole seconds: the pre-baked index stores seconds, the filesystem milliseconds
	`${r.diskId}|${r.relPath.toLowerCase()}|${r.size}|${Math.floor(r.mtimeMs / 1000)}`;

// the icon already known for a file in this page, undefined when it has to be loaded
export function peekExeIcon(r: Pick<ExeIconRequest, 'diskId' | 'relPath' | 'size' | 'mtimeMs'>): string | null | undefined {
	return memory.get(cacheKeyOf(r));
}

const schedule = <T>(task: () => Promise<T>, wanted?: () => boolean): Promise<T | null> =>
	new Promise((resolve, reject) => {
		const start = (): void => {
			if (wanted && !wanted()) {
				resolve(null);
				const next = queue.shift();
				if (next) next();
				return;
			}
			active++;
			task()
				.then(resolve, reject)
				.finally(() => {
					active--;
					const next = queue.shift();
					if (next) next();
				});
		};
		if (active < MAX_CONCURRENT_READS) start();
		else queue.push(start);
	});

export function loadExeIcon(r: ExeIconRequest): Promise<string | null> {
	const key = cacheKeyOf(r);
	if (memory.has(key)) return Promise.resolve(memory.get(key)!);
	const existing = inFlight.get(key);
	if (existing) {
		// a redraw made a new row for the same file: the read is wanted while either is
		existing.wants.push(r.wanted ?? (() => true));
		return existing.promise;
	}
	const wants: Array<() => boolean> = [r.wanted ?? (() => true)];
	const pending = (async (): Promise<string | null> => {
		// the IndexedDB cache and the prebuilt pack race: the first open of the database can
		// wait behind the desktop's own IndexedDB work, the pack is one fetch per disk
		const storedP = dbGet(key);
		const preP = r.prebuilt ? r.prebuilt().catch(() => undefined) : Promise.resolve(undefined);
		const first = await Promise.race([
			storedP.then((v) => ({ db: true, png: v ? v.png : undefined })),
			preP.then((v) => ({ db: false, png: v })),
		]);
		let png = first.png;
		if (png === undefined) {
			const [stored, pre] = await Promise.all([storedP, preP]);
			png = stored ? stored.png : pre;
			if (!stored && pre !== undefined) dbPut(key, { png: pre });
		} else if (!first.db) {
			dbPut(key, { png });
		}
		if (png !== undefined) {
			const url = png ? ((await pngUrlFor({ kind: 'png', bytes: png }))?.url ?? null) : null;
			memory.set(key, url);
			return url;
		}
		let decided = false;
		const url = await schedule(async () => {
			decided = true;
			const img = await readExeIconImage(r.source);
			if (!img) {
				dbPut(key, { png: null });
				return null;
			}
			const out = await pngUrlFor(img);
			dbPut(key, { png: out ? out.png : null });
			return out?.url ?? null;
		}, () => wants.some((w) => w())).catch(() => null);
		// a read skipped because the row left the view is not remembered as "no icon"
		if (decided) memory.set(key, url);
		return url;
	})().finally(() => inFlight.delete(key));
	inFlight.set(key, { promise: pending, wants });
	return pending;
}
