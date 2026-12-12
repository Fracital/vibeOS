// The disk sectors a stopped vibeBox VM has written, read from the saved state it resumes
// from, so /mnt/vm shows the disk the guest will see on its next start.
//
// A vibeDOS machine reads its disk as the base image (an extent catalog or image file) with
// the guest's own writes on top: the device dirty sectors and the IDE and AHCI copy-on-write
// sectors. Those live only in memory while the VM runs, and a saved state (VDS1) stores them
// in its JSON metadata. Which state the next start restores mirrors runtime.ts: the suspended
// state from Save State if there is one, else the built-in snapshot (stateImageUrl) unless it
// was discarded, else a cold boot from the bare image.
//
// The metadata is the first part of a VDS1 file (12-byte header, then the JSON): a browser with
// streaming Brotli decodes only that prefix (about 0.5 MB of the 23 MB winxp.vds.br), others
// decode the file on a worker. The sectors found are kept in CacheStorage per state version.
import type { BlockDevice } from '../storage/fs/blockDevice';
import { assetUrl } from './types';
import type { VmConfig } from './vibebox/model';

export const VM_SECTOR_SIZE = 512;

export type VmSectorMap = Map<number, Uint8Array>;

interface SerializedSector {
	lba: number;
	dataB64?: string;
	data?: string;
}

interface VdsDiskMeta {
	ide?: {
		drives?: Array<{ cowSectors?: SerializedSector[]; deviceDirtySectors?: SerializedSector[] } | null>;
	};
	ahci?: { cowSectors?: SerializedSector[] } | null;
	bios?: { extraDiskDirtySectors?: Array<{ drive: number; sectors: SerializedSector[] }> };
}

export interface VmResumeState {
	key: string;
	kind: 'suspended' | 'builtin' | 'none';
	bytes?: ArrayBuffer;
	url?: string;
}

interface StoreView {
	getSuspendedState(vmId: string): { stateBytes: ArrayBuffer; savedAt: number } | undefined;
	isSavedStateDiscarded(vmId: string): boolean;
}

export function vmResumeState(vm: Pick<VmConfig, 'id' | 'stateImageUrl'>, store: StoreView): VmResumeState {
	const suspended = store.getSuspendedState(vm.id);
	if (suspended) return { key: `suspended:${suspended.savedAt}`, kind: 'suspended', bytes: suspended.stateBytes };
	if (vm.stateImageUrl && !store.isSavedStateDiscarded(vm.id)) {
		return { key: `builtin:${vm.stateImageUrl}`, kind: 'builtin', url: vm.stateImageUrl };
	}
	return { key: 'none', kind: 'none' };
}

const b64 = (text: string): Uint8Array => {
	const fromBase64 = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
	if (fromBase64) return fromBase64(text);
	const bin = atob(text);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
};

const isVds1 = (b: Uint8Array): boolean => b.length >= 4 && b[0] === 0x56 && b[1] === 0x44 && b[2] === 0x53 && b[3] === 0x31;

const metaLengthOf = (prefix: Uint8Array): number =>
	prefix[8] | (prefix[9] << 8) | (prefix[10] << 16) | (prefix[11] * 0x1000000);

const parseMeta = (vds: Uint8Array): VdsDiskMeta => {
	if (!isVds1(vds) || vds.length < 12) throw new Error('not a VDS1 snapshot');
	const len = metaLengthOf(vds);
	if (12 + len > vds.length) throw new Error('truncated VDS1 metadata');
	return JSON.parse(new TextDecoder().decode(vds.subarray(12, 12 + len))) as VdsDiskMeta;
};

// reads a stream until the VDS1 header and metadata are in, then stops it
async function readMetaPrefix(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
	const reader = stream.getReader();
	const parts: Uint8Array[] = [];
	let have = 0;
	let need = Infinity;
	try {
		while (have < need) {
			const { done, value } = await reader.read();
			if (done) break;
			parts.push(value);
			have += value.length;
			if (need === Infinity && have >= 12) {
				const head = concat(parts, have);
				parts.length = 0;
				parts.push(head);
				need = 12 + metaLengthOf(head);
			}
		}
	} finally {
		void reader.cancel().catch(() => {});
	}
	return concat(parts, have);
}

function concat(parts: Uint8Array[], total: number): Uint8Array {
	if (parts.length === 1) return parts[0];
	const out = new Uint8Array(total);
	let off = 0;
	for (const p of parts) {
		out.set(p, off);
		off += p.length;
	}
	return out;
}

const brotliStreams = (): boolean => {
	try {
		new DecompressionStream('brotli' as CompressionFormat);
		return true;
	} catch {
		return false;
	}
};

// the snapshot response, from the cache vibeDosBridge fills when the VM boots, else the network
async function openSnapshotResponse(url: string): Promise<Response> {
	const full = assetUrl(url);
	try {
		if (typeof caches !== 'undefined') {
			const cache = await caches.open('vibebox-snapshots-v1');
			const hit = await cache.match(full);
			if (hit?.ok) return hit;
		}
	} catch {
		// fall through to the network
	}
	const res = await fetch(full);
	if (!res.ok) throw new Error(`HTTP ${res.status} reading saved state ${url}`);
	return res;
}

// a whole compressed state decoded on a worker (the vendored decoder cannot stop early)
async function decodeVds(raw: Uint8Array): Promise<Uint8Array> {
	if (isVds1(raw)) return raw;
	const { decodeBrotliOffThread } = await import('./vibebox/brotliWorkerPool');
	return decodeBrotliOffThread(raw);
}

async function loadMeta(state: VmResumeState, res?: Response): Promise<VdsDiskMeta | null> {
	if (state.kind === 'none') return null;
	if (state.kind === 'suspended' && state.bytes) return parseMeta(await decodeVds(new Uint8Array(state.bytes)));
	res ??= await openSnapshotResponse(state.url!);
	if (res.body && brotliStreams()) {
		const plain = res.body.pipeThrough(new DecompressionStream('brotli' as CompressionFormat));
		return parseMeta(await readMetaPrefix(plain));
	}
	return parseMeta(await decodeVds(new Uint8Array(await res.arrayBuffer())));
}

const putAll = (map: VmSectorMap, list: SerializedSector[] | undefined): void => {
	for (const s of list ?? []) {
		const text = s.dataB64 ?? s.data;
		if (typeof text !== 'string' || !Number.isFinite(s.lba)) continue;
		const data = b64(text);
		if (data.length >= VM_SECTOR_SIZE) map.set(s.lba, data.subarray(0, VM_SECTOR_SIZE));
	}
};

// the sectors one BIOS drive reads differently from its base image, in the order the
// controllers layer them: device dirty sectors, then IDE copy-on-write, then AHCI (which
// sits on drive 0x80 only)
export function sectorsForDrive(meta: VdsDiskMeta, drive: number): VmSectorMap {
	const map: VmSectorMap = new Map();
	if (drive === 0x80 || drive === 0x81) {
		const d = meta.ide?.drives?.[drive - 0x80];
		if (d) {
			putAll(map, d.deviceDirtySectors);
			putAll(map, d.cowSectors);
		}
		if (drive === 0x80) putAll(map, meta.ahci?.cowSectors);
		return map;
	}
	for (const entry of meta.bios?.extraDiskDirtySectors ?? []) {
		if (entry.drive === drive) putAll(map, entry.sectors);
	}
	return map;
}

type DriveMaps = Map<number, VmSectorMap>;

const drivesOf = (meta: VdsDiskMeta): number[] => {
	const drives = new Set<number>([0x80, 0x81]);
	for (const e of meta.bios?.extraDiskDirtySectors ?? []) drives.add(e.drive);
	return [...drives];
};

// the derived overlay persists per state file and version: decoding winxp.vds.br to find
// 9,286 sectors takes 1.8 s, reading them back 20 ms
const OVERLAY_CACHE = 'vibebox-disk-overlays-v1';

function encodeDriveMaps(maps: DriveMaps): Uint8Array {
	let n = 0;
	for (const m of maps.values()) n += m.size;
	const out = new Uint8Array(4 + n * (8 + VM_SECTOR_SIZE));
	const view = new DataView(out.buffer);
	view.setUint32(0, n, true);
	let off = 4;
	for (const [drive, m] of maps) {
		for (const [lba, data] of m) {
			view.setUint32(off, drive, true);
			view.setUint32(off + 4, lba, true);
			out.set(data, off + 8);
			off += 8 + VM_SECTOR_SIZE;
		}
	}
	return out;
}

function decodeDriveMaps(bytes: Uint8Array): DriveMaps {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const n = view.getUint32(0, true);
	if (4 + n * (8 + VM_SECTOR_SIZE) !== bytes.length) throw new Error('bad overlay cache entry');
	const maps: DriveMaps = new Map();
	for (let i = 0, off = 4; i < n; i++, off += 8 + VM_SECTOR_SIZE) {
		const drive = view.getUint32(off, true);
		let m = maps.get(drive);
		if (!m) maps.set(drive, (m = new Map()));
		m.set(view.getUint32(off + 4, true), bytes.subarray(off + 8, off + 8 + VM_SECTOR_SIZE));
	}
	return maps;
}

// ---------------------------------------------------------------------------
// Sidecars built by tooling/build-vm-state-sidecars.mjs for each shipped state: the boot
// volume's directories and program icons as the guest left them, and its written sectors,
// so a stopped VM lists, shows icons and reads files without decoding its state
// ---------------------------------------------------------------------------

const SIDECAR_BASE = '/vibedos-states/sidecars/';

interface SidecarEntry {
	bytes: number;
	drive: number;
	dirs: string;
	icons: string;
	overlay: string;
}

export interface VmStateSidecar {
	readonly stateUrl: string;
	readonly entry: SidecarEntry;
}

export type SidecarDirTuple = [string, number, number, number];

export interface SidecarDirs {
	fsType: string;
	// lower-case path -> entries with their own spelling
	dirs: Map<string, SidecarDirTuple[]>;
}

export interface SidecarIcons {
	icons: Map<string, number>;
	pngs: string[];
}

let manifestPromise: Promise<Record<string, SidecarEntry>> | null = null;
const sidecarChecks = new Map<string, Promise<VmStateSidecar | null>>();

const fetchBrotliJson = async <T>(path: string): Promise<T> => {
	const res = await fetch(assetUrl(SIDECAR_BASE + path));
	if (!res.ok) throw new Error(`HTTP ${res.status} reading ${path}`);
	const raw = new Uint8Array(await res.arrayBuffer());
	// a host that adds Content-Encoding hands over the JSON already decoded
	const plain = raw[0] === 0x7b ? raw : await decodeVds(raw);
	return JSON.parse(new TextDecoder().decode(plain)) as T;
};

// the state's byte length: from the snapshot cache when the VM ran before, else a HEAD request
async function stateLength(url: string): Promise<number | null> {
	const full = assetUrl(url);
	try {
		if (typeof caches !== 'undefined') {
			const hit = await (await caches.open('vibebox-snapshots-v1')).match(full);
			const len = Number(hit?.headers.get('content-length'));
			if (hit?.ok && len > 0) return len;
		}
	} catch {
		// ask the server
	}
	try {
		const res = await fetch(full, { method: 'HEAD' });
		const len = Number(res.headers.get('content-length'));
		return res.ok && len > 0 ? len : null;
	} catch {
		return null;
	}
}

// the sidecar of the state a VM's next start restores, when one was built for exactly
// that state file (same byte length); null for a suspended state, a cold boot or no match
export function vmStateSidecar(state: VmResumeState, drive: number): Promise<VmStateSidecar | null> {
	if (state.kind !== 'builtin' || !state.url) return Promise.resolve(null);
	const url = state.url;
	let pending = sidecarChecks.get(url);
	if (!pending) {
		manifestPromise ??= fetch(assetUrl(SIDECAR_BASE + 'index.json'))
			.then((r) => (r.ok ? r.json() : { states: {} }))
			.then((m: { states?: Record<string, SidecarEntry> }) => m.states ?? {})
			.catch(() => ({}));
		pending = (async () => {
			const [manifest, length] = await Promise.all([manifestPromise!, stateLength(url)]);
			const entry = manifest[url];
			return entry && length === entry.bytes ? { stateUrl: url, entry } : null;
		})().catch(() => null);
		sidecarChecks.set(url, pending);
	}
	return pending.then((sc) => (sc && sc.entry.drive === drive ? sc : null));
}

const dirsCache = new Map<string, Promise<SidecarDirs | null>>();
const iconsCache = new Map<string, Promise<SidecarIcons | null>>();

export function loadSidecarDirs(sc: VmStateSidecar): Promise<SidecarDirs | null> {
	let pending = dirsCache.get(sc.entry.dirs);
	if (!pending) {
		pending = fetchBrotliJson<{ fsType: string; dirs: Record<string, SidecarDirTuple[]> }>(sc.entry.dirs)
			.then((doc) => ({
				fsType: doc.fsType,
				dirs: new Map(Object.entries(doc.dirs).map(([k, v]) => [k.toLowerCase(), v])),
			}))
			.catch(() => null);
		dirsCache.set(sc.entry.dirs, pending);
	}
	return pending;
}

export function loadSidecarIcons(sc: VmStateSidecar): Promise<SidecarIcons | null> {
	let pending = iconsCache.get(sc.entry.icons);
	if (!pending) {
		pending = fetchBrotliJson<{ icons: Record<string, number>; pngs: string[] }>(sc.entry.icons)
			.then((doc) => ({ icons: new Map(Object.entries(doc.icons)), pngs: doc.pngs }))
			.catch(() => null);
		iconsCache.set(sc.entry.icons, pending);
	}
	return pending;
}

// PNG bytes of a program's icon, null when the program has none, undefined when the
// sidecar does not list the path
export async function sidecarIcon(sc: VmStateSidecar, relPath: string): Promise<Uint8Array | null | undefined> {
	const pack = await loadSidecarIcons(sc);
	if (!pack) return undefined;
	const idx = pack.icons.get(relPath.toLowerCase());
	if (idx === undefined) return undefined;
	return idx < 0 ? null : b64(pack.pngs[idx]);
}

async function loadDriveMaps(state: VmResumeState): Promise<DriveMaps> {
	if (state.kind === 'none') return new Map();
	if (state.kind === 'suspended') {
		const meta = await loadMeta(state);
		return new Map(meta ? drivesOf(meta).map((d) => [d, sectorsForDrive(meta, d)]) : []);
	}
	for (const drive of [0x80, 0x00]) {
		const sc = await vmStateSidecar(state, drive);
		if (!sc) continue;
		try {
			const res = await fetch(assetUrl(SIDECAR_BASE + sc.entry.overlay));
			if (!res.ok) break;
			return decodeDriveMaps(await decodeVds(new Uint8Array(await res.arrayBuffer())));
		} catch {
			break;
		}
	}
	const res = await openSnapshotResponse(state.url!);
	const version = res.headers.get('etag') ?? res.headers.get('last-modified') ?? res.headers.get('content-length') ?? '';
	const derivedUrl = `${assetUrl(state.url!)}?vibeos-disk-overlay=${encodeURIComponent(version)}`;
	let cache: Cache | null = null;
	try {
		cache = typeof caches !== 'undefined' ? await caches.open(OVERLAY_CACHE) : null;
		const hit = version ? await cache?.match(derivedUrl) : undefined;
		if (hit?.ok) {
			void res.body?.cancel().catch(() => {});
			return decodeDriveMaps(new Uint8Array(await hit.arrayBuffer()));
		}
	} catch {
		// derive it again below
	}
	const meta = await loadMeta(state, res);
	const maps: DriveMaps = new Map(meta ? drivesOf(meta).map((d) => [d, sectorsForDrive(meta, d)]) : []);
	if (cache && version) {
		const body = encodeDriveMaps(maps);
		void cache.put(derivedUrl, new Response(body as BodyInit)).catch(() => {});
	}
	return maps;
}

const mapsCache = new Map<string, Promise<DriveMaps>>();

// the guest's sectors for one drive of one VM, from the state its next start restores;
// an empty map for a cold boot or a state that cannot be read
export async function loadVmSectorOverlay(vmId: string, state: VmResumeState, drive: number): Promise<VmSectorMap> {
	const key = `${vmId}|${state.key}`;
	let pending = mapsCache.get(key);
	if (!pending) {
		for (const old of mapsCache.keys()) if (old.startsWith(`${vmId}|`)) mapsCache.delete(old);
		pending = loadDriveMaps(state).catch(() => new Map());
		mapsCache.set(key, pending);
	}
	return (await pending).get(drive) ?? new Map();
}

export function forgetVmSectorOverlay(vmId: string): void {
	for (const old of mapsCache.keys()) if (old.startsWith(`${vmId}|`)) mapsCache.delete(old);
}

// a base disk with the guest's sectors laid over it, read-only
export class OverlayBlockDevice implements BlockDevice {
	private readonly base: BlockDevice;
	private readonly sectors: VmSectorMap;

	constructor(base: BlockDevice, sectors: VmSectorMap) {
		this.base = base;
		this.sectors = sectors;
	}

	// an extent catalog learns its size on the first read, so ask the base each time
	get size(): number {
		return this.base.size;
	}

	get sectorSize(): number {
		return this.base.sectorSize;
	}

	get sectorCount(): number {
		return this.sectors.size;
	}

	async read(offset: number, length: number): Promise<Uint8Array> {
		const data = await this.base.read(offset, length);
		if (this.sectors.size === 0 || data.length === 0) return data;
		const first = Math.floor(offset / VM_SECTOR_SIZE);
		const last = Math.floor((offset + data.length - 1) / VM_SECTOR_SIZE);
		let out: Uint8Array | null = null;
		for (let lba = first; lba <= last; lba++) {
			const sector = this.sectors.get(lba);
			if (!sector) continue;
			// the base may hand out a view of its own cache: patch a copy
			out ??= data.slice();
			const secStart = lba * VM_SECTOR_SIZE;
			const from = Math.max(offset, secStart);
			const to = Math.min(offset + data.length, secStart + VM_SECTOR_SIZE);
			out.set(sector.subarray(from - secStart, to - secStart), from - offset);
		}
		return out ?? data;
	}
}
