// vibeDOS 16-bit x86 real-mode emulator bridge for vibeBox.
// Runs VibeDosMachine inside an isolated cross-origin /vibedos-host iframe
// (with SharedArrayBuffer + Web Worker inside that origin) and bridges control,
// telemetry, and streamed remote disk chunks over a MessagePort.
import type { WispNetStats } from '../../dos/wispNet';
import { CatalogExtentBlockDevice, PackReadAhead } from '../../dos/catalogExtentBlockDevice';
import { trySynthesizeBuiltinVirtualDisk } from '../../dos/virtualFatDisk';
import { assetUrl } from '../types';
import { stompFetch } from '../browser';
import { isRelayAvailable } from '../relayEndpoints';
import {
	VIBEDOS_MAX_MEMORY_MB,
	defaultEnable3d,
	defaultGraphicsController,
	is3dCapableController,
	resolveEffectiveCpuCount,
	vibeBoxStore,
} from './model';
import { checkSnapshotCompatibility, inspectVdsSnapshotHeader } from './snapshotGuard';
import { BrowserMicCapture } from './micCapture';
import { VmAudioPlayer } from './vmAudioPlayer';
import { createBootTrace, type VmBootTrace } from './vmBootTrace';
import {
	extentMapVersion,
	fetchPersistedSmallAsset,
	packCacheKey,
	setVmAssetFetch,
	startVmAssetPrefetch,
	vmAssetScheduler,
	type VmPrefetchHandle,
} from './vmBootPrefetch';
import { PRIORITY_BLOCKING } from './vmAssetScheduler';
import { decodeBrotliOffThread } from './brotliWorkerPool';
import { guestKernelHleOf, type VmConfig, type VmStorageSlot } from './model';
import { activeVmSessions } from './session';
import { preloadEditionWasmModules } from './xpWasmAppRouter';
import type { VmProcessMeta, VmSession, VmSessionCallbacks, VmSessionStats } from './session';
import {
	registerHostProcess,
	unregisterHostProcess,
	type HostProcessTelemetry,
} from '../hostProcessRegistry';
import {
	VIBEDOS_HOST_PROTOCOL,
	buildRemoteChunkUrl,
	type GuestWindowEra,
	type GuestWindowInfo,
	type HostToRunnerMsg,
	type RunnerToHostMsg,
	type VibeDosBootProgress,
	type VibeDosCpuRegs,
	type VibeDosGpuInfo,
	type VibeDosHandshakeMsg,
	type VibeDosRemoteDiskMeta,
	type VibeDosShaderMode,
	type VibeDosSplashReleaseReason,
} from './vibeDosProtocol';
import type { WindowsBootSplashKind } from './osBootSplash';
import {
	alignGuestDisplaySize,
	computeSeamlessDisplayGeometry,
	type SeamlessDisplayGeometry,
} from './seamlessMode';
import {
	VmKeyboardTracker,
	isCtrlAltDelChord,
	isEditableOrMenuTarget,
	sendSpacedCtrlAltDel,
} from './keyboardShortcuts';

import type { GuestHwndSyncEvent } from './vibeRustProtocol';

export type VibeDosSessionCallbacks = VmSessionCallbacks & {
	onHwndSync?: (ev: GuestHwndSyncEvent) => void;
};

export type { VibeDosBootProgress, VibeDosGpuInfo, VibeDosShaderMode };

type RunnerMessageType = RunnerToHostMsg['type'];
type RunnerMessageOf<T extends RunnerMessageType> = Extract<RunnerToHostMsg, { type: T }>;
type RunnerMessageHandlerMap = {
	[K in RunnerMessageType]: (msg: RunnerMessageOf<K>, sequence: number) => void;
};

type LiveDiskInfo = {
	size: number;
	sectorSize: number;
	drive: number;
	readOnly: boolean;
};

const WIN_META_SHORTCUT_SCANCODES: Readonly<Record<string, number>> = {
	KeyS: 0x1f,
	KeyR: 0x13,
	KeyE: 0x12,
	Tab: 0x0f,
	KeyD: 0x20,
	KeyL: 0x26,
	KeyM: 0x32,
	KeyX: 0x2d,
	KeyI: 0x17,
	KeyZ: 0x2c,
	KeyV: 0x2f,
	Period: 0x34,
	Digit1: 0x02,
	Digit2: 0x03,
	Digit3: 0x04,
	Digit4: 0x05,
	Digit5: 0x06,
	Digit6: 0x07,
	Digit7: 0x08,
	Digit8: 0x09,
	Digit9: 0x0a,
};

const WIN_META_EXT_SHORTCUT_SCANCODES: Readonly<Record<string, number>> = {
	ArrowLeft: 0x4b,
	ArrowRight: 0x4d,
	ArrowUp: 0x48,
	ArrowDown: 0x50,
};

function resolveGuestShortcutScancodes(
	ev: Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>
): number[] | null {
	if (ev.metaKey && !ev.ctrlKey && !ev.altKey) {
		if (ev.shiftKey) {
			return ev.code === 'KeyS' ? [0xe0, 0x5b, 0x2a, 0x1f, 0x9f, 0xaa, 0xe0, 0xdb] : null;
		}
		if (ev.code === 'PrintScreen') {
			return [0xe0, 0x5b, 0xe0, 0x37, 0xe0, 0xb7, 0xe0, 0xdb];
		}
		const ext = WIN_META_EXT_SHORTCUT_SCANCODES[ev.code];
		if (ext !== undefined) {
			return [0xe0, 0x5b, 0xe0, ext, 0xe0, ext | 0x80, 0xe0, 0xdb];
		}
		const sc = WIN_META_SHORTCUT_SCANCODES[ev.code];
		if (sc !== undefined) {
			return [0xe0, 0x5b, sc, sc | 0x80, 0xe0, 0xdb];
		}
		return null;
	}
	if (ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey && ev.code === 'Escape') {
		return [0x1d, 0x2a, 0x01, 0x81, 0xaa, 0x9d];
	}
	if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && ev.code === 'Space') {
		return [0x38, 0x39, 0xb9, 0xb8];
	}
	if (ev.code === 'PrintScreen' && !ev.ctrlKey && !ev.shiftKey && !ev.metaKey) {
		return ev.altKey
			? [0x38, 0xe0, 0x37, 0xe0, 0xb7, 0xb8]
			: [0xe0, 0x37, 0xe0, 0xb7];
	}
	return null;
}

function isHelloHandshakeMsg(
	data: unknown
): data is Extract<VibeDosHandshakeMsg, { type: 'hello' }> {
	if (!data || typeof data !== 'object') return false;
	const candidate = data as Record<string, unknown>;
	return (
		candidate.protocol === VIBEDOS_HOST_PROTOCOL &&
		candidate.type === 'hello' &&
		typeof candidate.crossOriginIsolated === 'boolean'
	);
}

interface PendingBridgeEntry<T> {
	timer: number;
	resolve: (value: T) => void;
	reject: (err: Error) => void;
}

class PendingBridgeRequests<T> {
	private readonly entries = new Map<number, PendingBridgeEntry<T>>();

	register(
		requestId: number,
		timeoutMs: number,
		onTimeout: (entry: PendingBridgeEntry<T>) => void
	): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const entry: PendingBridgeEntry<T> = {
				timer: 0,
				resolve,
				reject,
			};
			entry.timer = window.setTimeout(() => {
				const pending = this.entries.get(requestId);
				if (!pending) return;
				this.entries.delete(requestId);
				onTimeout(pending);
			}, timeoutMs);
			this.entries.set(requestId, entry);
		});
	}

	resolve(requestId: number, value: T): boolean {
		const pending = this.entries.get(requestId);
		if (!pending) return false;
		this.entries.delete(requestId);
		window.clearTimeout(pending.timer);
		pending.resolve(value);
		return true;
	}

	reject(requestId: number, err: Error): boolean {
		const pending = this.entries.get(requestId);
		if (!pending) return false;
		this.entries.delete(requestId);
		window.clearTimeout(pending.timer);
		pending.reject(err);
		return true;
	}

	resolveAll(value: T): void {
		for (const pending of this.entries.values()) {
			window.clearTimeout(pending.timer);
			pending.resolve(value);
		}
		this.entries.clear();
	}

	rejectAll(message: string): void {
		for (const pending of this.entries.values()) {
			window.clearTimeout(pending.timer);
			pending.reject(new Error(message));
		}
		this.entries.clear();
	}
}

const EL_TORITO_SECTOR_SIZE = 2048;
const EL_TORITO_SIG = 'EL TORITO SPECIFICATION';

function hasValidMbrSignature(bytes: Uint8Array): boolean {
	return bytes.length >= 512 && bytes[510] === 0x55 && bytes[511] === 0xaa;
}

function hasValidElToritoBootRecord(bytes: Uint8Array): boolean {
	if (bytes.length < 18 * EL_TORITO_SECTOR_SIZE) return false;
	for (let lba = 17; lba < 32; lba++) {
		const off = lba * EL_TORITO_SECTOR_SIZE;
		if (off + EL_TORITO_SECTOR_SIZE > bytes.length) break;
		// ISO 9660 identifier "CD001" at bytes 1..5
		if (
			bytes[off + 1] !== 0x43 ||
			bytes[off + 2] !== 0x44 ||
			bytes[off + 3] !== 0x30 ||
			bytes[off + 4] !== 0x30 ||
			bytes[off + 5] !== 0x31
		) {
			break;
		}
		const vdType = bytes[off];
		if (vdType === 0xff) break;
		if (vdType !== 0x00 || bytes[off + 6] !== 0x01) continue;
		let match = true;
		for (let i = 0; i < EL_TORITO_SIG.length; i++) {
			if (bytes[off + 7 + i] !== EL_TORITO_SIG.charCodeAt(i)) {
				match = false;
				break;
			}
		}
		if (match) return true;
	}
	return false;
}

function isBootableCdromImage(bytes: Uint8Array): boolean {
	return hasValidElToritoBootRecord(bytes) || hasValidMbrSignature(bytes);
}

const NON_WINDOWS_OS_FAMILIES: ReadonlySet<VmConfig['osFamily']> = new Set([
	'dos',
	'linux',
	'archlinux',
	'debian',
	'freebsd',
	'kolibri',
	'reactos',
	'other',
]);

// Determines whether a VM start should fetch and restore its saved snapshot.
// Always returns false on explicit cold boot, boot menu, discarded state, or missing snapshot.
export function shouldRestoreSavedState(
	vm: Pick<VmConfig, 'stateImageUrl' | 'bootMenu'>,
	options?: { cold?: boolean },
	isSavedStateDiscarded = false
): boolean {
	if (options?.cold) return false;
	if (vm.bootMenu) return false;
	if (isSavedStateDiscarded) return false;
	return Boolean(vm.stateImageUrl && vm.stateImageUrl.trim());
}

// Determines whether the Windows boot splash may hold back frames during this boot.
// Explicit cold boots, F12 boot menus, and non-Windows OS families (DOS/Linux/BSD/ReactOS)
// must never hide BIOS or text-mode boot output behind a splash hold.
export function shouldHoldSplashForBoot(
	vm: Pick<VmConfig, 'osFamily' | 'bootMenu'>,
	options?: { cold?: boolean }
): boolean {
	if (options?.cold) return false;
	if (vm.bootMenu) return false;
	if (NON_WINDOWS_OS_FAMILIES.has(vm.osFamily)) return false;
	return true;
}

// On cold boot (or when the remote disk size is not yet known from metadata), fetch chunk 0
// upfront to validate the MBR and discover totalSize. On saved-state resume with a known
// disk size, skip the blocking fetch so resume never stalls downloading the first extent pack.
export function shouldFetchInitialHdaChunks(willRestoreState: boolean, totalSize: number): boolean {
	if (!willRestoreState) return true;
	return totalSize <= 0;
}

export interface BootMediaCandidates {
	fdaBytes?: Uint8Array | null;
	hdaBootSector?: Uint8Array | null;
	hasHda?: boolean;
	cdromBytes?: Uint8Array | null;
}

// Selects the BIOS boot drive (0x00 floppy, 0x80 hard disk, 0xe0 CD-ROM) according to bootOrder,
// skipping empty slots and non-bootable data floppies/CDs so hard-disk OSes never stall on an
// empty or non-system floppy.
export function selectBootDrive(
	bootOrder: readonly ('fda' | 'cdrom' | 'hda')[],
	media: BootMediaCandidates
): number | null {
	const fda = media.fdaBytes ?? null;
	const hdaSector = media.hdaBootSector ?? null;
	const hasHda = Boolean(media.hasHda ?? hdaSector);
	const cdrom = media.cdromBytes ?? null;

	const fdaBootable = Boolean(fda && hasValidMbrSignature(fda));
	const hdaBootable = Boolean(hasHda && (!hdaSector || hasValidMbrSignature(hdaSector)));
	const cdromBootable = Boolean(cdrom && isBootableCdromImage(cdrom));

	for (const slotKind of bootOrder) {
		if (slotKind === 'fda' && fdaBootable) return 0x00;
		if (slotKind === 'hda' && hdaBootable) return 0x80;
		if (slotKind === 'cdrom' && cdromBootable) return 0xe0;
	}

	// Fallback when bootOrder is empty or none of the ordered entries was bootable:
	// prefer any bootable medium before falling back to an attached unbootable medium
	// (so the caller surfaces the specific missing-boot-sector error).
	if (hdaBootable) return 0x80;
	if (cdromBootable) return 0xe0;
	if (fdaBootable) return 0x00;
	if (hasHda) return 0x80;
	if (cdrom) return 0xe0;
	if (fda) return 0x00;
	return null;
}

const SANDBOX_ORIGIN = 'https://vibeos.yeetahyeetah.workers.dev';
const RUNNER_HANDSHAKE_TIMEOUT_MS = 15000;
const DEFAULT_REMOTE_CHUNK_SIZE = 262_144;
const REMOTE_MAIN_CACHE_MAX_CHUNKS = 256;
const MAX_VEXT_PREFETCH_IN_FLIGHT = 4;
const WIN2K_EARLY_BOOT_PACK_IDS: readonly number[] = [
	0, 1, 7, 67, 86, 87, 143, 145, 164, 165, 222, 232, 236, 249, 250, 251, 252, 257, 263, 275, 277,
];

const SNAPSHOT_CACHE_NAME = 'vibebox-snapshots-v21';
const SNAPSHOT_CHUNK_CACHE_NAME = 'vibebox-snapshot-chunks-v1';
const LEGACY_SNAPSHOT_CACHE_NAMES = ['vibebox-snapshots-v1'];
const SNAPSHOT_MANIFEST_PATH = '/vibedos-states/manifest.json';
const SHARDED_SNAPSHOT_SUFFIX = '.vds.manifest.json';
const SHARDED_MAX_CHUNK_BYTES = 25 * 1024 * 1024;
const SHARDED_MAX_CONCURRENT_CHUNKS = 4;
const SHARDED_RETRY_BACKOFF_MS: readonly number[] = [250, 500, 1000];
const SHA256_LOWER_HEX_RE = /^[0-9a-f]{64}$/;
let legacySnapshotCachesPurged = false;
let snapshotManifestPromise: Promise<Record<string, string>> | null = null;
const evictedSnapshotPathHashes = new Set<string>();
const snapshotPrefetchInFlight = new Map<string, Promise<void>>();
interface InFlightSnapshotFetch {
	promise: Promise<ArrayBuffer | null>;
	priority?: 'low';
	skippedLowPriority: boolean;
	controller: AbortController | null;
	abortableWaiters: Set<AbortSignal>;
	pinned: boolean;
	progressListeners: Set<(progress: ShardedSnapshotProgress) => void>;
}

const snapshotBytesInFlight = new Map<string, InFlightSnapshotFetch>();
const snapshotRevalidateInFlight = new Set<string>();
const snapshotRecentBytes = new Map<string, { buf: ArrayBuffer; expiresAt: number }>();
const RECENT_SNAPSHOT_TTL_MS = 60_000;
const RECENT_SNAPSHOT_MAX_BYTES = 64 * 1024 * 1024;

export interface VdsShardChunkRef {
	hash: string;
	offset: number;
	size: number;
}

export interface VdsShardManifest {
	version: number;
	kind: 'vds-brotli';
	id: string;
	filename: string;
	codec: 'br';
	totalBytes: number;
	sha256: string;
	chunkDir: string;
	chunkMaxBytes: number;
	chunks: VdsShardChunkRef[];
}

export interface ShardedSnapshotProgress {
	url: string;
	loadedBytes: number;
	totalBytes: number;
	chunksDone: number;
	chunksTotal: number;
}

export function isShardedSnapshotUrl(stateImageUrl: string): boolean {
	const trimmed = stateImageUrl.trim();
	if (!trimmed) return false;
	const q = trimmed.indexOf('?');
	const h = trimmed.indexOf('#');
	const end = q === -1 ? (h === -1 ? trimmed.length : h) : h === -1 ? q : Math.min(q, h);
	return trimmed.slice(0, end).toLowerCase().endsWith(SHARDED_SNAPSHOT_SUFFIX);
}

function isSafeRelativeChunkDir(dir: string): boolean {
	if (!dir || dir.startsWith('/') || dir.includes('\\')) return false;
	const parts = dir.split('/');
	for (const part of parts) {
		if (!part || part === '.' || part === '..') return false;
	}
	return true;
}

function createAbortError(message = 'Aborted'): Error {
	const err = new Error(message);
	err.name = 'AbortError';
	return err;
}

function isAbortError(err: unknown): boolean {
	return Boolean(err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError');
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
	const view = new Uint8Array(digest);
	let hex = '';
	for (let i = 0; i < view.length; i++) {
		hex += view[i].toString(16).padStart(2, '0');
	}
	return hex;
}

export function parseVdsShardManifest(raw: unknown): VdsShardManifest {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new Error('Invalid VDS shard manifest: expected object.');
	}
	const obj = raw as Record<string, unknown>;
	if (obj.version !== 1) {
		throw new Error(`Invalid VDS shard manifest: unsupported version ${String(obj.version)}.`);
	}
	if (obj.kind !== 'vds-brotli') {
		throw new Error(`Invalid VDS shard manifest: unsupported kind ${String(obj.kind)}.`);
	}
	if (obj.codec !== 'br') {
		throw new Error(`Invalid VDS shard manifest: unsupported codec ${String(obj.codec)}.`);
	}
	const id = typeof obj.id === 'string' ? obj.id.trim() : '';
	if (!id) {
		throw new Error('Invalid VDS shard manifest: missing id.');
	}
	const filename = typeof obj.filename === 'string' ? obj.filename.trim() : '';
	if (!filename) {
		throw new Error('Invalid VDS shard manifest: missing filename.');
	}
	const totalBytes = obj.totalBytes;
	if (typeof totalBytes !== 'number' || !Number.isSafeInteger(totalBytes) || totalBytes < 0) {
		throw new Error('Invalid VDS shard manifest: invalid totalBytes.');
	}
	const sha256 = typeof obj.sha256 === 'string' ? obj.sha256.trim() : '';
	if (!SHA256_LOWER_HEX_RE.test(sha256)) {
		throw new Error('Invalid VDS shard manifest: invalid full sha256.');
	}
	const chunkDirRaw = obj.chunkDir === undefined ? 'chunks' : obj.chunkDir;
	if (typeof chunkDirRaw !== 'string') {
		throw new Error('Invalid VDS shard manifest: invalid chunkDir.');
	}
	const chunkDir = chunkDirRaw.trim().replace(/\/+$/, '');
	if (!isSafeRelativeChunkDir(chunkDir)) {
		throw new Error(`Invalid VDS shard manifest: unsafe chunkDir ${JSON.stringify(chunkDirRaw)}.`);
	}
	const chunkMaxBytes = obj.chunkMaxBytes;
	if (
		typeof chunkMaxBytes !== 'number' ||
		!Number.isSafeInteger(chunkMaxBytes) ||
		chunkMaxBytes <= 0 ||
		chunkMaxBytes > SHARDED_MAX_CHUNK_BYTES
	) {
		throw new Error('Invalid VDS shard manifest: invalid chunkMaxBytes.');
	}
	if (!Array.isArray(obj.chunks)) {
		throw new Error('Invalid VDS shard manifest: chunks must be an array.');
	}
	if (totalBytes > 0 && obj.chunks.length === 0) {
		throw new Error('Invalid VDS shard manifest: non-empty snapshot has no chunks.');
	}
	let expectedOffset = 0;
	const chunks: VdsShardChunkRef[] = [];
	for (let i = 0; i < obj.chunks.length; i++) {
		const item = obj.chunks[i];
		if (!item || typeof item !== 'object' || Array.isArray(item)) {
			throw new Error(`Invalid VDS shard manifest: chunk ${i} must be an object.`);
		}
		const entry = item as Record<string, unknown>;
		const hash = typeof entry.hash === 'string' ? entry.hash.trim() : '';
		if (!SHA256_LOWER_HEX_RE.test(hash)) {
			throw new Error(`Invalid VDS shard manifest: chunk ${i} has invalid hash.`);
		}
		const offset = entry.offset;
		const size = entry.size;
		if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset !== expectedOffset) {
			throw new Error(
				`Invalid VDS shard manifest: chunk ${i} offset ${String(offset)} != expected ${expectedOffset}.`
			);
		}
		if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > chunkMaxBytes) {
			throw new Error(`Invalid VDS shard manifest: chunk ${i} has invalid size ${String(size)}.`);
		}
		chunks.push({ hash, offset, size });
		expectedOffset += size;
	}
	if (expectedOffset !== totalBytes) {
		throw new Error(
			`Invalid VDS shard manifest: chunk sizes sum to ${expectedOffset}, expected ${totalBytes}.`
		);
	}
	return {
		version: 1,
		kind: 'vds-brotli',
		id,
		filename,
		codec: 'br',
		totalBytes,
		sha256,
		chunkDir,
		chunkMaxBytes,
		chunks,
	};
}

function resolveShardChunkUrl(manifestUrl: string, chunkDir: string, hash: string): string {
	const rel = `${chunkDir}/${hash}.bin`;
	const trimmed = manifestUrl.trim();
	const q = trimmed.indexOf('?');
	const h = trimmed.indexOf('#');
	const end = q === -1 ? (h === -1 ? trimmed.length : h) : h === -1 ? q : Math.min(q, h);
	const clean = trimmed.slice(0, end);
	const slash = clean.lastIndexOf('/');
	const baseDir = slash === -1 ? '' : clean.slice(0, slash + 1);
	return `${baseDir}${rel}`;
}

async function openSnapshotChunkCache(): Promise<Cache | null> {
	if (typeof caches === 'undefined' || !caches || typeof caches.open !== 'function') {
		return null;
	}
	try {
		return await caches.open(SNAPSHOT_CHUNK_CACHE_NAME);
	} catch {
		return null;
	}
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) return Promise.reject(createAbortError());
	return new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			if (signal) signal.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(createAbortError());
		};
		if (signal) signal.addEventListener('abort', onAbort, { once: true });
	});
}

async function fetchVerifiedShardChunk(
	chunkUrl: string,
	chunk: VdsShardChunkRef,
	chunkCache: Cache | null,
	signal?: AbortSignal
): Promise<Uint8Array> {
	if (signal?.aborted) throw createAbortError();

	if (chunkCache) {
		try {
			const cached = await chunkCache.match(chunkUrl);
			if (cached && cached.ok) {
				const bytes = new Uint8Array(await cached.arrayBuffer());
				if (bytes.byteLength === chunk.size && (await computeSha256Hex(bytes)) === chunk.hash) {
					return bytes;
				}
				try {
					await chunkCache.delete(chunkUrl);
				} catch {
					// Ignore CacheStorage delete failures.
				}
			}
		} catch {
			// Fall through to network fetch on CacheStorage read error.
		}
	}

	let verificationRetries = 0;
	for (;;) {
		let lastErr: Error | null = null;
		let bytes: Uint8Array | null = null;
		for (let attempt = 0; attempt <= SHARDED_RETRY_BACKOFF_MS.length; attempt++) {
			if (signal?.aborted) throw createAbortError();
			try {
				const res = await fetch(chunkUrl, signal ? { signal } : undefined);
				if (!res.ok) {
					const retryable = res.status === 429 || res.status >= 500;
					const err = new Error(`Chunk fetch failed (${res.status}) for ${chunkUrl}`);
					if (!retryable) throw err;
					lastErr = err;
				} else {
					bytes = new Uint8Array(await res.arrayBuffer());
					break;
				}
			} catch (err) {
				if (signal?.aborted || isAbortError(err)) {
					throw createAbortError();
				}
				if (err instanceof Error && err.message.startsWith('Chunk fetch failed (')) {
					const match = /^Chunk fetch failed \((\d+)\)/.exec(err.message);
					const status = match ? Number(match[1]) : 0;
					if (status && status !== 429 && status < 500) {
						throw err;
					}
				}
				lastErr = err instanceof Error ? err : new Error(String(err));
			}
			if (attempt < SHARDED_RETRY_BACKOFF_MS.length) {
				await sleepWithAbort(SHARDED_RETRY_BACKOFF_MS[attempt], signal);
			}
		}
		if (!bytes) {
			throw lastErr ?? new Error(`Failed to fetch chunk ${chunk.hash} from ${chunkUrl}`);
		}
		if (bytes.byteLength !== chunk.size) {
			if (verificationRetries < 1) {
				verificationRetries++;
				continue;
			}
			throw new Error(
				`Chunk size mismatch for ${chunk.hash}: got ${bytes.byteLength}, expected ${chunk.size}`
			);
		}
		const actualHash = await computeSha256Hex(bytes);
		if (actualHash !== chunk.hash) {
			if (verificationRetries < 1) {
				verificationRetries++;
				continue;
			}
			throw new Error(
				`Chunk SHA-256 mismatch for ${chunkUrl}: expected ${chunk.hash}, got ${actualHash}`
			);
		}
		if (chunkCache) {
			try {
				const cacheBody = new Uint8Array(bytes.byteLength);
				cacheBody.set(bytes);
				await chunkCache.put(
					chunkUrl,
					new Response(cacheBody.buffer, {
						status: 200,
						headers: {
							'Content-Type': 'application/octet-stream',
							'Cache-Control': 'public, max-age=31536000, immutable',
						},
					})
				);
			} catch {
				// Ignore CacheStorage quota or write failures and still return verified bytes.
			}
		}
		return bytes;
	}
}

export async function fetchShardedSnapshotBytes(
	manifestUrl: string,
	signal?: AbortSignal,
	onProgress?: (progress: ShardedSnapshotProgress) => void
): Promise<ArrayBuffer> {
	if (signal?.aborted) throw createAbortError();
	const res = await fetch(manifestUrl, { cache: 'no-cache', signal });
	if (!res.ok) {
		throw new Error(`Snapshot manifest fetch failed (${res.status}) for ${manifestUrl}`);
	}
	const manifest = parseVdsShardManifest(await res.json());
	const chunkCache = await openSnapshotChunkCache();
	const out = new Uint8Array(manifest.totalBytes);
	const chunksTotal = manifest.chunks.length;
	let loadedBytes = 0;
	let chunksDone = 0;
	let nextIndex = 0;
	let firstError: unknown = null;
	const workerCount = Math.min(SHARDED_MAX_CONCURRENT_CHUNKS, Math.max(1, chunksTotal));

	const runWorker = async (): Promise<void> => {
		for (;;) {
			if (firstError !== null) return;
			if (signal?.aborted) {
				firstError = createAbortError();
				return;
			}
			const idx = nextIndex++;
			if (idx >= chunksTotal) return;
			const chunk = manifest.chunks[idx];
			const chunkUrl = resolveShardChunkUrl(manifestUrl, manifest.chunkDir, chunk.hash);
			try {
				const bytes = await fetchVerifiedShardChunk(chunkUrl, chunk, chunkCache, signal);
				out.set(bytes, chunk.offset);
				loadedBytes += bytes.byteLength;
				chunksDone++;
				onProgress?.({
					url: manifestUrl,
					loadedBytes,
					totalBytes: manifest.totalBytes,
					chunksDone,
					chunksTotal,
				});
			} catch (err) {
				if (firstError === null) firstError = err;
				return;
			}
		}
	};

	const workers: Promise<void>[] = [];
	for (let i = 0; i < workerCount; i++) {
		workers.push(runWorker());
	}
	await Promise.all(workers);
	if (firstError !== null) throw firstError;
	if (signal?.aborted) throw createAbortError();

	if (!(chunksTotal === 1 && manifest.chunks[0].hash === manifest.sha256)) {
		const fullHash = await computeSha256Hex(out);
		if (fullHash !== manifest.sha256) {
			throw new Error(
				`Reassembled snapshot SHA-256 mismatch for ${manifestUrl}: expected ${manifest.sha256}, got ${fullHash}`
			);
		}
	}

	return out.buffer;
}

export function resetSnapshotCacheStateForTest(): void {
	snapshotManifestPromise = null;
	evictedSnapshotPathHashes.clear();
	snapshotPrefetchInFlight.clear();
	snapshotBytesInFlight.clear();
	snapshotRevalidateInFlight.clear();
	snapshotRecentBytes.clear();
	snapshotMissingUntil.clear();
	legacySnapshotCachesPurged = false;
}

export function loadSnapshotManifest(): Promise<Record<string, string>> {
	if (snapshotManifestPromise) return snapshotManifestPromise;
	snapshotManifestPromise = (async (): Promise<Record<string, string>> => {
		if (typeof fetch !== 'function') return {};
		try {
			const res = await fetch(assetUrl(SNAPSHOT_MANIFEST_PATH), { cache: 'no-store' });
			if (!res.ok) return {};
			const raw: unknown = await res.json();
			if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
			const manifest: Record<string, string> = {};
			for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
				if (typeof value === 'string' && value.trim().length > 0) {
					manifest[key] = value.trim();
				}
			}
			return manifest;
		} catch {
			return {};
		}
	})();
	return snapshotManifestPromise;
}

function snapshotBaseOrigin(): string {
	return typeof location !== 'undefined' && location?.origin && location.origin !== 'null'
		? location.origin
		: 'http://localhost';
}

function extractSnapshotManifestKey(stateImageUrl: string): string | null {
	const trimmed = stateImageUrl.trim();
	if (!trimmed) return null;
	if (trimmed.startsWith('/vibedos-states/')) {
		const q = trimmed.indexOf('?');
		const h = trimmed.indexOf('#');
		const end = q === -1 ? (h === -1 ? trimmed.length : h) : h === -1 ? q : Math.min(q, h);
		return trimmed.slice(0, end);
	}
	try {
		const origin = snapshotBaseOrigin();
		const parsed = new URL(trimmed, origin);
		if (parsed.origin === origin && parsed.pathname.startsWith('/vibedos-states/')) {
			return parsed.pathname;
		}
		if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
			return `${parsed.origin}${parsed.pathname}`;
		}
	} catch {
		// Ignore unparseable URLs.
	}
	return null;
}

export function resolveVersionedSnapshotUrl(
	stateImageUrl: string,
	manifest: Readonly<Record<string, string>>
): { baseUrl: string; versionedUrl: string; hash: string | null } {
	const baseUrl = assetUrl(stateImageUrl);
	const key = extractSnapshotManifestKey(stateImageUrl);
	const hash =
		key && Object.prototype.hasOwnProperty.call(manifest, key) && manifest[key]
			? manifest[key]
			: null;
	if (!hash) {
		return { baseUrl, versionedUrl: baseUrl, hash: null };
	}
	const hashIdx = baseUrl.indexOf('#');
	const withoutFragment = hashIdx === -1 ? baseUrl : baseUrl.slice(0, hashIdx);
	const fragment = hashIdx === -1 ? '' : baseUrl.slice(hashIdx);
	const queryIdx = withoutFragment.indexOf('?');
	const pathPart = queryIdx === -1 ? withoutFragment : withoutFragment.slice(0, queryIdx);
	const params = new URLSearchParams(queryIdx === -1 ? '' : withoutFragment.slice(queryIdx + 1));
	params.set('h', hash);
	return {
		baseUrl,
		versionedUrl: `${pathPart}?${params.toString()}${fragment}`,
		hash,
	};
}

export async function evictStaleSnapshotCacheEntries(
	cache: Cache,
	versionedUrl: string,
	expectedHash: string
): Promise<number> {
	if (typeof cache.keys !== 'function' || typeof cache.delete !== 'function') {
		return 0;
	}
	const origin = snapshotBaseOrigin();
	let targetUrl: URL;
	try {
		targetUrl = new URL(versionedUrl, origin);
	} catch {
		return 0;
	}
	let keys: readonly Request[];
	try {
		keys = await cache.keys();
	} catch {
		return 0;
	}
	let deleted = 0;
	for (const req of keys) {
		const reqUrlStr = typeof req === 'string' ? req : req?.url;
		if (!reqUrlStr) continue;
		let entryUrl: URL;
		try {
			entryUrl = new URL(reqUrlStr, origin);
		} catch {
			continue;
		}
		if (entryUrl.origin !== targetUrl.origin || entryUrl.pathname !== targetUrl.pathname) {
			continue;
		}
		if (entryUrl.searchParams.get('h') !== expectedHash) {
			try {
				if (await cache.delete(req)) deleted++;
			} catch {
				// Ignore individual CacheStorage delete failures.
			}
		}
	}
	return deleted;
}

async function evictStaleSnapshotOnce(
	cache: Cache,
	versionedUrl: string,
	expectedHash: string
): Promise<void> {
	const origin = snapshotBaseOrigin();
	let dedupKey: string;
	try {
		const parsed = new URL(versionedUrl, origin);
		dedupKey = `${parsed.origin}${parsed.pathname}@${expectedHash}`;
	} catch {
		dedupKey = `${versionedUrl}@${expectedHash}`;
	}
	if (evictedSnapshotPathHashes.has(dedupKey)) return;
	evictedSnapshotPathHashes.add(dedupKey);
	await evictStaleSnapshotCacheEntries(cache, versionedUrl, expectedHash);
}

async function openSnapshotCache(): Promise<Cache | null> {
	if (typeof caches === 'undefined' || !caches || typeof caches.open !== 'function') {
		return null;
	}
	try {
		if (!legacySnapshotCachesPurged && typeof caches.delete === 'function') {
			legacySnapshotCachesPurged = true;
			for (const oldName of LEGACY_SNAPSHOT_CACHE_NAMES) {
				void caches.delete(oldName).catch(() => {});
			}
		}
		return await caches.open(SNAPSHOT_CACHE_NAME);
	} catch {
		return null;
	}
}

function revalidateSnapshotInBackground(cache: Cache, url: string, cachedResponse: Response): void {
	if (snapshotRevalidateInFlight.has(url)) return;
	snapshotRevalidateInFlight.add(url);
	void (async () => {
		try {
			const headers: Record<string, string> = {};
			const etag = cachedResponse.headers.get('ETag');
			if (etag) headers['If-None-Match'] = etag;
			const lastModified = cachedResponse.headers.get('Last-Modified');
			if (lastModified) headers['If-Modified-Since'] = lastModified;
			const fetchOpts: RequestInit & { priority?: string } = {
				headers,
				cache: 'no-cache',
				priority: 'low',
			};
			const res = await fetch(url, fetchOpts);
			if (res.status === 304) return;
			if (res.ok) {
				await cache.put(url, res);
			}
		} catch {
			// Ignore background revalidation failures (offline, transient network error, quota).
		} finally {
			snapshotRevalidateInFlight.delete(url);
		}
	})();
}

async function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | null> {
	if (!signal) return await promise;
	if (signal.aborted) return null;
	return await Promise.race([
		promise,
		new Promise<null>((resolve) => {
			signal.addEventListener('abort', () => resolve(null), { once: true });
		}),
	]);
}

const MISSING_SNAPSHOT_TTL_MS = 5 * 60_000;
const snapshotMissingUntil = new Map<string, number>();

function readRecentSnapshotBytes(url: string): ArrayBuffer | null {
	const entry = snapshotRecentBytes.get(url);
	if (!entry) return null;
	if (Date.now() >= entry.expiresAt) {
		snapshotRecentBytes.delete(url);
		return null;
	}
	return entry.buf.slice(0);
}

function rememberRecentSnapshotBytes(url: string, buf: ArrayBuffer): void {
	if (buf.byteLength > RECENT_SNAPSHOT_MAX_BYTES) return;
	const now = Date.now();
	let total = 0;
	for (const [k, v] of snapshotRecentBytes) {
		if (now >= v.expiresAt) {
			snapshotRecentBytes.delete(k);
		} else {
			total += v.buf.byteLength;
		}
	}
	const existing = snapshotRecentBytes.get(url);
	if (existing) {
		total -= existing.buf.byteLength;
		snapshotRecentBytes.delete(url);
	}
	while (total + buf.byteLength > RECENT_SNAPSHOT_MAX_BYTES && snapshotRecentBytes.size > 0) {
		const oldestKey = snapshotRecentBytes.keys().next().value;
		if (oldestKey === undefined) break;
		const oldest = snapshotRecentBytes.get(oldestKey);
		if (oldest) total -= oldest.buf.byteLength;
		snapshotRecentBytes.delete(oldestKey);
	}
	snapshotRecentBytes.set(url, { buf: buf.slice(0), expiresAt: now + RECENT_SNAPSHOT_TTL_MS });
}

const RANGE_SNAPSHOT_CHUNK_BYTES = 8 * 1024 * 1024;
const RANGE_SNAPSHOT_MAX_CONCURRENCY = 4;
const RANGE_SNAPSHOT_RETRY_BACKOFF_MS: readonly number[] = [500, 1000, 2000, 4000, 8000];
const RANGE_SNAPSHOT_PREFETCH_MAX_BYTES = 64 * 1024 * 1024;
const SNAPSHOT_PROGRESS_THROTTLE_MS = 250;

export function formatSnapshotDownloadProgress(progress: ShardedSnapshotProgress): {
	label: string;
	fraction: number;
} {
	const total = Math.max(0, progress.totalBytes);
	const loaded = Math.max(0, total > 0 ? Math.min(total, progress.loadedBytes) : progress.loadedBytes);
	const fraction = total > 0 ? Math.max(0, Math.min(1, loaded / total)) : 0;
	const loadedMb = Math.round(loaded / (1024 * 1024));
	const totalMb = total > 0 ? Math.max(1, Math.round(total / (1024 * 1024))) : 0;
	const label =
		total > 0
			? `Downloading snapshot (${Math.min(loadedMb, totalMb)} / ${totalMb} MB)...`
			: `Downloading snapshot (${loadedMb} MB)...`;
	return { label, fraction };
}

export function createThrottledSnapshotProgress(
	emit: (label: string, fraction: number) => void,
	baseFraction = 0.05,
	spanFraction = 0.83,
	minIntervalMs = SNAPSHOT_PROGRESS_THROTTLE_MS
): (progress: ShardedSnapshotProgress) => void {
	let lastEmitAt = -Infinity;
	let lastLabel = '';
	let lastChunksDone = -1;
	return (progress: ShardedSnapshotProgress): void => {
		const now =
			typeof performance !== 'undefined' && typeof performance.now === 'function'
				? performance.now()
				: Date.now();
		const isFirst = lastChunksDone === -1;
		const isFinal = progress.chunksTotal > 0 && progress.chunksDone >= progress.chunksTotal;
		if (!isFirst && !isFinal && now - lastEmitAt < minIntervalMs) {
			return;
		}
		const { label, fraction } = formatSnapshotDownloadProgress(progress);
		if (!isFirst && !isFinal && label === lastLabel && progress.chunksDone === lastChunksDone) {
			return;
		}
		lastEmitAt = now;
		lastLabel = label;
		lastChunksDone = progress.chunksDone;
		emit(label, Math.max(0, Math.min(0.95, baseFraction + fraction * spanFraction)));
	};
}

function isCrossOriginVdsBrUrl(url: string): boolean {
	try {
		const origin = snapshotBaseOrigin();
		const parsed = new URL(url, origin);
		return (
			parsed.protocol === 'https:' &&
			parsed.origin !== origin &&
			parsed.pathname.toLowerCase().endsWith('.vds.br')
		);
	} catch {
		return false;
	}
}

function parseContentRangeHeader(
	header: string | null
): { start: number; end: number; total: number } | null {
	if (!header) return null;
	const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(header.trim());
	if (!match) return null;
	const start = Number(match[1]);
	const end = Number(match[2]);
	const total = Number(match[3]);
	if (
		!Number.isSafeInteger(start) ||
		!Number.isSafeInteger(end) ||
		!Number.isSafeInteger(total) ||
		start < 0 ||
		end < start ||
		total <= end
	) {
		return null;
	}
	return { start, end, total };
}

function copySnapshotCacheHeaders(headers: Headers): Array<[string, string]> {
	const out: Array<[string, string]> = [];
	for (const name of ['ETag', 'Last-Modified', 'Content-Type']) {
		const value = headers.get(name);
		if (value) out.push([name, value]);
	}
	return out;
}

function isTransientRangeError(err: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted) return false;
	if (err instanceof TypeError) return true;
	if (err instanceof Error && err.name === 'TypeError') return true;
	if (isAbortError(err)) return true;
	const msg = err instanceof Error ? err.message : String(err);
	return /ERR_QUIC_PROTOCOL_ERROR|ERR_HTTP2_PROTOCOL_ERROR/i.test(msg);
}

async function cancelResponseBodyQuietly(res: Response): Promise<void> {
	try {
		await res.body?.cancel?.();
	} catch {
		// Ignore body cancellation errors.
	}
}

async function storeSnapshotBuffer(
	versionedUrl: string,
	cache: Cache | null,
	buf: ArrayBuffer,
	cacheHeaders: ReadonlyArray<readonly [string, string]>
): Promise<void> {
	let cachePutFailed = false;
	if (cache) {
		try {
			const headers = new Headers();
			for (const [k, v] of cacheHeaders) {
				headers.set(k, v);
			}
			if (!headers.has('Content-Length')) {
				headers.set('Content-Length', String(buf.byteLength));
			}
			await cache.put(versionedUrl, new Response(buf, { status: 200, headers }));
		} catch {
			cachePutFailed = true;
		}
	}
	if (!cache || cachePutFailed) {
		rememberRecentSnapshotBytes(versionedUrl, buf);
	}
}

async function fetchRangeSnapshotBytes(
	versionedUrl: string,
	cache: Cache | null,
	entry: InFlightSnapshotFetch
): Promise<ArrayBuffer | null> {
	const signal = entry.controller?.signal;
	const emitProgress = (progress: ShardedSnapshotProgress): void => {
		for (const listener of entry.progressListeners) {
			try {
				listener(progress);
			} catch {
				// Ignore progress callback errors.
			}
		}
	};
	const makeFetchOpts = (rangeHeader: string): RequestInit & { priority?: string } => {
		const opts: RequestInit & { priority?: string } = {
			headers: { Range: rangeHeader },
		};
		if (entry.priority) opts.priority = entry.priority;
		if (signal) opts.signal = signal;
		return opts;
	};

	const firstRangeEnd = RANGE_SNAPSHOT_CHUNK_BYTES - 1;
	let chunk0: Uint8Array | null = null;
	let firstRange: { start: number; end: number; total: number } | null = null;
	let cacheHeaders: Array<[string, string]> = [];
	let lastFirstErr: unknown = null;

	let probeDone = entry.priority !== 'low';
	for (let attempt = 0; attempt <= RANGE_SNAPSHOT_RETRY_BACKOFF_MS.length; ) {
		if (signal?.aborted) return null;
		const isProbe = !probeDone;
		const reqRange = isProbe ? 'bytes=0-0' : `bytes=0-${firstRangeEnd}`;
		try {
			const res = await fetch(versionedUrl, makeFetchOpts(reqRange));
			if (res.status === 404 || res.status === 410) {
				await cancelResponseBodyQuietly(res);
				snapshotMissingUntil.set(versionedUrl, Date.now() + MISSING_SNAPSHOT_TTL_MS);
				return null;
			}
			if (res.status === 200) {
				snapshotMissingUntil.delete(versionedUrl);
				if (isProbe && entry.priority === 'low') {
					const cl = Number(res.headers.get('Content-Length'));
					if (Number.isFinite(cl) && cl > RANGE_SNAPSHOT_PREFETCH_MAX_BYTES) {
						entry.skippedLowPriority = true;
						await cancelResponseBodyQuietly(res);
						return null;
					}
				}
				const hdrs = copySnapshotCacheHeaders(res.headers);
				const buf = await res.arrayBuffer();
				await storeSnapshotBuffer(versionedUrl, cache, buf, hdrs);
				emitProgress({
					url: versionedUrl,
					loadedBytes: buf.byteLength,
					totalBytes: buf.byteLength,
					chunksDone: 1,
					chunksTotal: 1,
				});
				return buf;
			}
			if (res.status === 206) {
				const parsed = parseContentRangeHeader(res.headers.get('Content-Range'));
				if (!parsed || parsed.start !== 0) {
					await cancelResponseBodyQuietly(res);
					throw new Error(
						`Invalid Content-Range header on 206 response for ${versionedUrl}: ${String(
							res.headers.get('Content-Range')
						)}`
					);
				}
				snapshotMissingUntil.delete(versionedUrl);
				if (entry.priority === 'low' && parsed.total > RANGE_SNAPSHOT_PREFETCH_MAX_BYTES) {
					entry.skippedLowPriority = true;
					await cancelResponseBodyQuietly(res);
					return null;
				}
				if (isProbe && parsed.total > 1) {
					await cancelResponseBodyQuietly(res);
					probeDone = true;
					attempt = 0;
					continue;
				}
				const hdrs = copySnapshotCacheHeaders(res.headers);
				const bytes = new Uint8Array(await res.arrayBuffer());
				const expectedLen = parsed.end - parsed.start + 1;
				if (bytes.byteLength !== expectedLen) {
					throw new Error(
						`Initial range chunk length mismatch for ${versionedUrl}: got ${bytes.byteLength}, expected ${expectedLen}`
					);
				}
				chunk0 = bytes;
				firstRange = parsed;
				cacheHeaders = hdrs;
				break;
			}
			await cancelResponseBodyQuietly(res);
			if (res.status === 429 || res.status >= 500) {
				lastFirstErr = new Error(`Snapshot range request failed (${res.status}) for ${versionedUrl}`);
			} else {
				return null;
			}
		} catch (err) {
			if (signal?.aborted) return null;
			const retryable =
				isTransientRangeError(err, signal) ||
				(err instanceof Error &&
					/Invalid Content-Range header|Initial range chunk length mismatch/.test(err.message));
			if (!retryable) {
				throw err;
			}
			lastFirstErr = err;
		}
		if (attempt < RANGE_SNAPSHOT_RETRY_BACKOFF_MS.length) {
			try {
				await sleepWithAbort(RANGE_SNAPSHOT_RETRY_BACKOFF_MS[attempt], signal);
			} catch (err) {
				if (signal?.aborted) return null;
				throw err;
			}
		}
		attempt++;
	}

	if (!chunk0 || !firstRange) {
		throw lastFirstErr ?? new Error(`Failed to fetch initial snapshot range for ${versionedUrl}`);
	}

	const totalBytes = firstRange.total;
	const out = new Uint8Array(totalBytes);
	out.set(chunk0, 0);

	const remainingRanges: Array<{ start: number; end: number }> = [];
	for (let offset = firstRange.end + 1; offset < totalBytes; offset += RANGE_SNAPSHOT_CHUNK_BYTES) {
		remainingRanges.push({
			start: offset,
			end: Math.min(totalBytes - 1, offset + RANGE_SNAPSHOT_CHUNK_BYTES - 1),
		});
	}

	const chunksTotal = 1 + remainingRanges.length;
	let loadedBytes = chunk0.byteLength;
	let chunksDone = 1;
	emitProgress({
		url: versionedUrl,
		loadedBytes,
		totalBytes,
		chunksDone,
		chunksTotal,
	});

	if (remainingRanges.length > 0) {
		let nextIndex = 0;
		let firstError: unknown = null;
		let missingHit = false;
		const workerCount = Math.min(RANGE_SNAPSHOT_MAX_CONCURRENCY, remainingRanges.length);

		const fetchOneChunk = async (start: number, end: number): Promise<Uint8Array | null> => {
			const expectedLen = end - start + 1;
			let lastErr: unknown = null;
			for (let attempt = 0; attempt <= RANGE_SNAPSHOT_RETRY_BACKOFF_MS.length; attempt++) {
				if (signal?.aborted) return null;
				try {
					const res = await fetch(versionedUrl, makeFetchOpts(`bytes=${start}-${end}`));
					if (res.status === 404 || res.status === 410) {
						await cancelResponseBodyQuietly(res);
						snapshotMissingUntil.set(versionedUrl, Date.now() + MISSING_SNAPSHOT_TTL_MS);
						missingHit = true;
						return null;
					}
					if (res.status === 206) {
						const cr = parseContentRangeHeader(res.headers.get('Content-Range'));
						if (cr && (cr.start !== start || cr.end !== end || cr.total !== totalBytes)) {
							await cancelResponseBodyQuietly(res);
							throw new Error(
								`Unexpected Content-Range for ${versionedUrl}: got bytes ${cr.start}-${cr.end}/${cr.total}, expected ${start}-${end}/${totalBytes}`
							);
						}
						const bytes = new Uint8Array(await res.arrayBuffer());
						if (bytes.byteLength !== expectedLen) {
							throw new Error(
								`Range chunk length mismatch for ${versionedUrl}: got ${bytes.byteLength}, expected ${expectedLen}`
							);
						}
						return bytes;
					}
					if (res.status === 200) {
						const bytes = new Uint8Array(await res.arrayBuffer());
						if (bytes.byteLength !== expectedLen) {
							throw new Error(
								`Range chunk 200 length mismatch for ${versionedUrl}: got ${bytes.byteLength}, expected ${expectedLen}`
							);
						}
						return bytes;
					}
					await cancelResponseBodyQuietly(res);
					if (res.status === 429 || res.status >= 500) {
						lastErr = new Error(
							`Snapshot range chunk ${start}-${end} failed (${res.status}) for ${versionedUrl}`
						);
					} else {
						throw new Error(
							`Snapshot range chunk ${start}-${end} failed (${res.status}) for ${versionedUrl}`
						);
					}
				} catch (err) {
					if (signal?.aborted) return null;
					const retryable =
						isTransientRangeError(err, signal) ||
						(err instanceof Error &&
							/Unexpected Content-Range|Range chunk (?:200 )?length mismatch|failed \((?:429|5\d\d)\)/.test(
								err.message
							));
					if (!retryable) {
						throw err;
					}
					lastErr = err;
				}
				if (attempt < RANGE_SNAPSHOT_RETRY_BACKOFF_MS.length) {
					try {
						await sleepWithAbort(RANGE_SNAPSHOT_RETRY_BACKOFF_MS[attempt], signal);
					} catch (err) {
						if (signal?.aborted) return null;
						throw err;
					}
				}
			}
			throw lastErr ?? new Error(`Failed to fetch snapshot chunk ${start}-${end} for ${versionedUrl}`);
		};

		const runWorker = async (): Promise<void> => {
			for (;;) {
				if (firstError !== null || missingHit || signal?.aborted) return;
				const idx = nextIndex++;
				if (idx >= remainingRanges.length) return;
				const { start, end } = remainingRanges[idx];
				try {
					const bytes = await fetchOneChunk(start, end);
					if (!bytes) return;
					out.set(bytes, start);
					loadedBytes += bytes.byteLength;
					chunksDone++;
					emitProgress({
						url: versionedUrl,
						loadedBytes,
						totalBytes,
						chunksDone,
						chunksTotal,
					});
				} catch (err) {
					if (firstError === null) firstError = err;
					return;
				}
			}
		};

		const workers: Promise<void>[] = [];
		for (let i = 0; i < workerCount; i++) {
			workers.push(runWorker());
		}
		await Promise.all(workers);
		if (signal?.aborted || missingHit) return null;
		if (firstError !== null) throw firstError;
	}

	await storeSnapshotBuffer(versionedUrl, cache, out.buffer, cacheHeaders);
	return out.buffer;
}

async function awaitInFlightSnapshot(
	entry: InFlightSnapshotFetch,
	signal?: AbortSignal,
	onProgress?: (progress: ShardedSnapshotProgress) => void
): Promise<ArrayBuffer | null> {
	if (onProgress) entry.progressListeners.add(onProgress);
	let onAbort: (() => void) | null = null;
	if (!signal) {
		entry.pinned = true;
	} else {
		if (signal.aborted) {
			if (onProgress) entry.progressListeners.delete(onProgress);
			return null;
		}
		entry.abortableWaiters.add(signal);
		onAbort = () => {
			entry.abortableWaiters.delete(signal);
			if (!entry.pinned && entry.abortableWaiters.size === 0 && entry.controller) {
				entry.controller.abort();
			}
			// Prevent unhandled rejection if caller already stopped awaiting this race.
			entry.promise.catch(() => {});
		};
		signal.addEventListener('abort', onAbort, { once: true });
	}
	try {
		return await awaitWithAbort(entry.promise, signal);
	} finally {
		if (onProgress) entry.progressListeners.delete(onProgress);
		if (signal && onAbort) {
			signal.removeEventListener('abort', onAbort);
			entry.abortableWaiters.delete(signal);
		}
	}
}

function startSnapshotBytesFetch(
	versionedUrl: string,
	cache: Cache | null,
	priority?: 'low',
	onProgress?: (progress: ShardedSnapshotProgress) => void
): InFlightSnapshotFetch | null {
	const existing = snapshotBytesInFlight.get(versionedUrl);
	if (existing) {
		if (!priority && existing.priority === 'low') {
			existing.priority = undefined;
		}
		if (onProgress) existing.progressListeners.add(onProgress);
		return existing;
	}
	const missingUntil = snapshotMissingUntil.get(versionedUrl);
	if (missingUntil !== undefined && Date.now() < missingUntil) {
		return null;
	}
	const useRangeFetch = isCrossOriginVdsBrUrl(versionedUrl);
	const entry: InFlightSnapshotFetch = {
		promise: Promise.resolve(null),
		priority,
		skippedLowPriority: false,
		controller: useRangeFetch ? new AbortController() : null,
		abortableWaiters: new Set(),
		pinned: false,
		progressListeners: new Set(onProgress ? [onProgress] : []),
	};
	const fetchOpts: RequestInit & { priority?: string } | undefined = priority ? { priority } : undefined;
	const task = (
		useRangeFetch
			? fetchRangeSnapshotBytes(versionedUrl, cache, entry)
			: (async (): Promise<ArrayBuffer | null> => {
					const res = await fetch(versionedUrl, fetchOpts);
					if (!res.ok) {
						if (res.status === 404 || res.status === 410) {
							snapshotMissingUntil.set(versionedUrl, Date.now() + MISSING_SNAPSHOT_TTL_MS);
						}
						return null;
					}
					snapshotMissingUntil.delete(versionedUrl);
					let cachePutFailed = false;
					let cachePutPromise: Promise<void> | null = null;
					if (cache) {
						try {
							const toCache = res.clone();
							// Await cache.put before clearing snapshotBytesInFlight so a caller racing
							// prefetchSnapshot always sees either the in-flight promise or the cached entry.
							cachePutPromise = cache.put(versionedUrl, toCache).catch(() => {
								cachePutFailed = true;
							});
						} catch {
							cachePutFailed = true;
						}
					}
					const [buf] = await Promise.all([res.arrayBuffer(), cachePutPromise ?? Promise.resolve()]);
					if (!cache || cachePutFailed) {
						rememberRecentSnapshotBytes(versionedUrl, buf);
					}
					return buf;
				})()
	).finally(() => {
		snapshotBytesInFlight.delete(versionedUrl);
	});
	entry.promise = task;
	snapshotBytesInFlight.set(versionedUrl, entry);
	return entry;
}

export async function fetchCachedSnapshotBytes(
	stateImageUrl: string,
	signal?: AbortSignal,
	onProgress?: (progress: ShardedSnapshotProgress) => void
): Promise<ArrayBuffer | null> {
	if (isShardedSnapshotUrl(stateImageUrl)) {
		return await fetchShardedSnapshotBytes(assetUrl(stateImageUrl), signal, onProgress);
	}
	const [manifest, cache] = await Promise.all([loadSnapshotManifest(), openSnapshotCache()]);
	const { baseUrl, versionedUrl, hash } = resolveVersionedSnapshotUrl(stateImageUrl, manifest);
	const inFlightBytes = snapshotBytesInFlight.get(versionedUrl);
	if (inFlightBytes) {
		if (inFlightBytes.priority === 'low') {
			inFlightBytes.priority = undefined;
		}
		const shared = await awaitInFlightSnapshot(inFlightBytes, signal, onProgress);
		if (shared) return shared.slice(0);
		if (signal?.aborted || !inFlightBytes.skippedLowPriority) return null;
	}
	const recent = readRecentSnapshotBytes(versionedUrl);
	if (recent) return recent;
	if (cache) {
		if (hash) {
			void evictStaleSnapshotOnce(cache, versionedUrl, hash).catch(() => {});
		}
		try {
			const cached = await cache.match(versionedUrl);
			if (cached && cached.ok) {
				if (!hash) {
					revalidateSnapshotInBackground(cache, versionedUrl, cached);
				}
				return await cached.arrayBuffer();
			}
		} catch {
			// Fall through to network fetch if CacheStorage read fails.
		}
		const pendingPrefetch = snapshotPrefetchInFlight.get(versionedUrl) ?? snapshotPrefetchInFlight.get(baseUrl);
		if (pendingPrefetch) {
			await awaitWithAbort(pendingPrefetch, signal);
			if (signal?.aborted) return null;
			const afterShared = snapshotBytesInFlight.get(versionedUrl);
			if (afterShared) {
				if (afterShared.priority === 'low') {
					afterShared.priority = undefined;
				}
				const shared = await awaitInFlightSnapshot(afterShared, signal, onProgress);
				if (shared) return shared.slice(0);
				if (signal?.aborted || !afterShared.skippedLowPriority) return null;
			}
			const afterRecent = readRecentSnapshotBytes(versionedUrl);
			if (afterRecent) return afterRecent;
			try {
				const afterPrefetch = await cache.match(versionedUrl);
				if (afterPrefetch && afterPrefetch.ok) {
					return await afterPrefetch.arrayBuffer();
				}
			} catch {
				// Fall through to network fetch.
			}
		}
	}

	if (signal?.aborted) return null;
	const entry = startSnapshotBytesFetch(versionedUrl, cache, undefined, onProgress);
	if (!entry) return null;
	const shared = await awaitInFlightSnapshot(entry, signal, onProgress);
	return shared ? shared.slice(0) : null;
}

export function prefetchSnapshot(stateImageUrl: string): void {
	if (!stateImageUrl || !stateImageUrl.trim()) return;
	if (isShardedSnapshotUrl(stateImageUrl)) return;
	const baseUrl = assetUrl(stateImageUrl);
	if (snapshotPrefetchInFlight.has(baseUrl)) return;
	let task!: Promise<void>;
	task = (async () => {
		const [manifest, cache] = await Promise.all([loadSnapshotManifest(), openSnapshotCache()]);
		const { versionedUrl, hash } = resolveVersionedSnapshotUrl(stateImageUrl, manifest);
		const existing = snapshotBytesInFlight.get(versionedUrl);
		if (existing) {
			await existing.promise;
			return;
		}
		if (readRecentSnapshotBytes(versionedUrl)) return;
		if (!cache) return;
		snapshotPrefetchInFlight.set(versionedUrl, task);
		if (hash) {
			void evictStaleSnapshotOnce(cache, versionedUrl, hash).catch(() => {});
		}
		const cached = await cache.match(versionedUrl);
		if (cached && cached.ok) {
			if (!hash) {
				revalidateSnapshotInBackground(cache, versionedUrl, cached);
			}
			return;
		}
		const entry = startSnapshotBytesFetch(versionedUrl, cache, 'low');
		if (entry) {
			entry.pinned = true;
			await entry.promise;
		}
	})()
		.catch(() => {
			// Ignore speculative prefetch errors.
		})
		.finally(() => {
			snapshotPrefetchInFlight.delete(baseUrl);
			for (const [k, v] of snapshotPrefetchInFlight) {
				if (v === task) snapshotPrefetchInFlight.delete(k);
			}
		});
	snapshotPrefetchInFlight.set(baseUrl, task);
}

function hasVds1Magic(buf: ArrayBuffer): boolean {
	if (buf.byteLength < 4) return false;
	const hdr = new Uint8Array(buf, 0, 4);
	return hdr[0] === 0x56 && hdr[1] === 0x44 && hdr[2] === 0x53 && hdr[3] === 0x31;
}

function toTransferableUint8Array(bytes: Uint8Array): Uint8Array {
	if (
		bytes.byteOffset === 0 &&
		bytes.byteLength === bytes.buffer.byteLength &&
		bytes.buffer instanceof ArrayBuffer
	) {
		return bytes;
	}
	return bytes.slice();
}

export async function decompressVdsSnapshot(buf: ArrayBuffer): Promise<ArrayBuffer> {
	if (hasVds1Magic(buf)) {
		return buf;
	}
	const [{ brotliDecode }, { ensureVibeHotLoaded }] = await Promise.all([
		import('../../dos/brotliDecode'),
		import('../../dos/vibeHot'),
	]);
	await ensureVibeHotLoaded();
	const decoded = brotliDecode(new Uint8Array(buf));
	const out =
		decoded.byteOffset === 0 && decoded.byteLength === decoded.buffer.byteLength
			? (decoded.buffer as ArrayBuffer)
			: decoded.slice().buffer;
	if (!hasVds1Magic(out)) {
		throw new Error('Decompressed vibeDOS snapshot does not start with VDS1 magic.');
	}
	return out;
}

interface VibeDosOriginTarget {
	origin: string;
	url: string;
	crossOrigin: boolean;
}

export function selectVibeDosOrigin(): VibeDosOriginTarget {
	const override =
		new URLSearchParams(location.search).get('vibedosOrigin') ??
		(window as { __vibeosVibeDosOrigin?: string }).__vibeosVibeDosOrigin;
	if (override) {
		try {
			const parsed = new URL(override);
			if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
				return {
					origin: parsed.origin,
					url: `${parsed.origin}/vibedos-host.html`,
					crossOrigin: parsed.origin !== location.origin,
				};
			}
		} catch {
			// Fall through to automatic origin selection if override URL is invalid.
		}
	}

	// When the parent page is already cross-origin isolated (COEP + COOP), a cross-origin
	// iframe without delegated cross-origin-isolated cannot use SharedArrayBuffer and would
	// always fail the isolation check and fall back to same-origin anyway. Use same-origin
	// directly to eliminate the wasted cross-origin mount/teardown hang.
	if (typeof self !== 'undefined' && Boolean((self as { crossOriginIsolated?: boolean }).crossOriginIsolated)) {
		return {
			origin: location.origin,
			url: `${location.origin}/vibedos-host.html`,
			crossOrigin: false,
		};
	}

	if (location.hostname === 'vibeos.fracit.al') {
		return {
			origin: SANDBOX_ORIGIN,
			url: `${SANDBOX_ORIGIN}/vibedos-host.html`,
			crossOrigin: true,
		};
	}

	if (location.hostname === 'localhost') {
		const portSuffix = location.port ? `:${location.port}` : '';
		const origin = `${location.protocol}//127.0.0.1${portSuffix}`;
		return {
			origin,
			url: `${origin}/vibedos-host.html`,
			crossOrigin: true,
		};
	}

	if (location.hostname === '127.0.0.1') {
		const portSuffix = location.port ? `:${location.port}` : '';
		const origin = `${location.protocol}//localhost${portSuffix}`;
		return {
			origin,
			url: `${origin}/vibedos-host.html`,
			crossOrigin: true,
		};
	}

	return {
		origin: location.origin,
		url: `${location.origin}/vibedos-host.html`,
		crossOrigin: false,
	};
}

const relayFallbackOrigins = new Set<string>();

function originOfUrl(url: string): string | null {
	try {
		return new URL(url, location.href).origin;
	} catch {
		return null;
	}
}

async function directFetchWithWispFallback(
	url: string,
	init: { headers?: Record<string, string>; signal?: AbortSignal } = {},
	preferRelay = false
): Promise<Response> {
	const origin = originOfUrl(url);
	const knownRelay = preferRelay || (origin !== null && relayFallbackOrigins.has(origin));
	if (!knownRelay || !isRelayAvailable()) {
		try {
			const res = await fetch(url, {
				headers: init.headers,
				signal: init.signal,
				mode: 'cors',
			});
			if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 403)) {
				return res;
			}
			if (!isRelayAvailable()) {
				return res;
			}
			// Fall through to Wisp relay on 403/5xx/opaque error.
		} catch (err) {
			if (init.signal?.aborted) throw err;
			if (!isRelayAvailable()) throw err;
			if (origin && origin !== location.origin) {
				relayFallbackOrigins.add(origin);
			}
		}
	}
	if (!isRelayAvailable()) {
		throw new Error(`Wisp relay offline for ${url}`);
	}
	const relayHeaders: Record<string, string> = {
		'Accept-Encoding': 'identity',
		...(init.headers ?? {}),
	};
	return stompFetch(url, { headers: relayHeaders, signal: init.signal });
}

// the VM asset scheduler fetches through the same Wisp relay fallback as the disk streams
setVmAssetFetch((url, init) => directFetchWithWispFallback(url, { signal: init.signal ?? undefined }));

async function fetchBytesWithProgress(
	url: string,
	label: string,
	signal: AbortSignal,
	onProgress?: (label: string, fraction: number) => void
): Promise<Uint8Array> {
	const response = await directFetchWithWispFallback(url, { signal });
	if (!response.ok) {
		throw new Error(
			`Failed to fetch ${label}: HTTP ${response.status} ${response.statusText}`.trim()
		);
	}
	const total = Number(response.headers.get('content-length')) || 0;
	if (!response.body) {
		const buf = await response.arrayBuffer();
		onProgress?.(label, 1);
		return new Uint8Array(buf);
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let loaded = 0;
	let lastReport = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (value) {
			chunks.push(value);
			loaded += value.byteLength;
			const now = performance.now();
			if (total > 0 && (now - lastReport >= 100 || loaded >= total)) {
				lastReport = now;
				onProgress?.(`Loading ${label}...`, Math.max(0, Math.min(1, loaded / total)));
			}
		}
	}
	const out = new Uint8Array(loaded);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	onProgress?.(`Loaded ${label}`, 1);
	return out;
}

function needsStompRelay(url: string): boolean {
	const origin = originOfUrl(url);
	return origin !== null && relayFallbackOrigins.has(origin);
}

function inferPartfileFormat(slot: VmStorageSlot): 'range' | 'start' {
	if (slot.partfileFormat) return slot.partfileFormat;
	if (slot.url && /pixelsuft\.github\.io\/SandboXP\//i.test(slot.url)) {
		return 'start';
	}
	return 'range';
}

function stripUrlQueryHash(url: string): string {
	return url.split(/[?#]/, 1)[0].toLowerCase();
}

function isVextUrl(url: string | undefined): boolean {
	if (!url) return false;
	const clean = stripUrlQueryHash(url);
	return clean.endsWith('.vext.br') || clean.endsWith('.vext');
}

function isStreamedRemoteSlot(slot: VmStorageSlot | undefined): boolean {
	return Boolean(
		slot &&
			slot.source === 'remote' &&
			slot.url &&
			(slot.useParts || slot.async || isVextUrl(slot.url))
	);
}

class RemoteDiskChunkStream {
	readonly url: string;
	readonly label: string;
	readonly chunkSize: number;
	readonly useParts: boolean;
	readonly isVext: boolean;
	readonly partfileFormat: 'range' | 'start';
	readonly useRelay: boolean;
	totalSize: number;

	private readonly cache = new Map<number, Uint8Array>();
	private readonly inFlight = new Map<number, Promise<Uint8Array>>();
	private vextDevice: CatalogExtentBlockDevice | null = null;
	private vextInitPromise: Promise<CatalogExtentBlockDevice> | null = null;
	private readonly vextPackInFlight = new Map<number, Promise<void>>();
	private readonly vextFailedPacks = new Set<number>();
	private vextPrefetchInFlight = 0;
	private vextMapVersion = '';
	private vextPackIndex: Map<string, number> | null = null;
	private vextReadAhead: PackReadAhead | null = null;
	private vextReadAheadEpoch = 0;
	private vextReadAheadAbort: AbortController | null = null;

	constructor(slot: VmStorageSlot) {
		if (!slot.url) {
			throw new Error(`Remote disk slot "${slot.label}" is missing a URL.`);
		}
		if (stripUrlQueryHash(slot.url).endsWith('.zst')) {
			throw new Error(
				`vibeDOS does not yet support zstd-compressed disk images ("${slot.label}"). Use an extent map (.vext.br) or uncompressed image.`
			);
		}
		this.url = slot.url;
		this.label = slot.label || slot.url;
		this.isVext = isVextUrl(slot.url);
		this.chunkSize =
			slot.fixedChunkSize && slot.fixedChunkSize >= 512
				? slot.fixedChunkSize
				: DEFAULT_REMOTE_CHUNK_SIZE;
		this.useParts = !this.isVext && Boolean(slot.useParts);
		this.partfileFormat = inferPartfileFormat(slot);
		this.useRelay = needsStompRelay(this.url);
		this.totalSize = slot.size && slot.size > 0 ? slot.size : 0;
	}

	private async ensureVextDevice(signal?: AbortSignal): Promise<CatalogExtentBlockDevice> {
		if (this.vextDevice) return this.vextDevice;
		if (this.vextInitPromise) return this.vextInitPromise;
		this.vextInitPromise = (async () => {
			// the asset scheduler shares this fetch with startVmAssetPrefetch, which asks for the
			// same map at the same moment, and keeps it in CacheStorage for the next boot
			let raw: Uint8Array;
			try {
				raw = await fetchPersistedSmallAsset(this.url, PRIORITY_BLOCKING, signal);
			} catch (err) {
				if (signal?.aborted) throw err;
				throw new Error(`Failed to fetch extent map ${this.label}: ${String((err as Error)?.message ?? err)}`);
			}
			const dev = CatalogExtentBlockDevice.fromExtentMapBytes(raw, { readOnly: true });
			this.vextMapVersion = extentMapVersion(raw);
			this.vextDevice = dev;
			this.totalSize = dev.sizeBytes;
			return dev;
		})().catch((err) => {
			this.vextInitPromise = null;
			throw err;
		});
		return this.vextInitPromise;
	}

	// Packs the guest is about to read when its chunk reads run in disk order, fetched under
	// the prefetch cap; scattered reads start none, so they cause no download and brotli decode
	// storm. A seek aborts what read-ahead still has in flight; a demand read waiting on an
	// aborted pack fetches it itself (loadVextPack). This replaced fetching pack ids id+1 and
	// id+2 after every demand load: ids do not follow the disk, and a simulated sequential read
	// of the first 256 MiB of the win98 map (100 MB/s link, 30 ms RTT, 2026-12-11) stalled the
	// guest 1,258 ms that way
	// against 353 ms reading ahead by LBA, with 8.9 MiB of unneeded packs against 3.2.
	private readAheadVextPacks(dev: CatalogExtentBlockDevice, startLba: number, sectorCount: number): void {
		this.vextReadAhead ??= new PackReadAhead(dev);
		const ahead = this.vextReadAhead.note(startLba, sectorCount);
		if (this.vextReadAhead.epoch !== this.vextReadAheadEpoch) {
			this.vextReadAheadEpoch = this.vextReadAhead.epoch;
			this.vextReadAheadAbort?.abort();
			this.vextReadAheadAbort = null;
		}
		for (const packId of ahead) {
			if (this.vextPrefetchInFlight >= MAX_VEXT_PREFETCH_IN_FLIGHT) break;
			if (dev.isPackLoaded(packId) || this.vextFailedPacks.has(packId) || this.vextPackInFlight.has(packId)) continue;
			this.vextReadAheadAbort ??= new AbortController();
			this.vextPrefetchInFlight++;
			void this.loadVextPack(dev, packId, this.vextReadAheadAbort.signal)
				.catch(() => {})
				.finally(() => {
					this.vextPrefetchInFlight = Math.max(0, this.vextPrefetchInFlight - 1);
				});
		}
	}

	prewarmVextPacks(
		packIds: readonly number[],
		signal?: AbortSignal,
		concurrency = MAX_VEXT_PREFETCH_IN_FLIGHT
	): void {
		if (!this.isVext || packIds.length === 0) return;
		void (async () => {
			let dev: CatalogExtentBlockDevice;
			try {
				dev = await this.ensureVextDevice(signal);
			} catch {
				return;
			}
			const queue: number[] = [];
			const seen = new Set<number>();
			for (const packId of packIds) {
				if (packId < 0 || packId >= dev.packUrls.length || seen.has(packId)) continue;
				seen.add(packId);
				if (dev.isPackLoaded(packId) || this.vextFailedPacks.has(packId) || this.vextPackInFlight.has(packId)) continue;
				queue.push(packId);
			}
			if (queue.length === 0) return;
			let cursor = 0;
			const workerCount = Math.max(1, Math.min(concurrency, queue.length));
			const runWorker = async (): Promise<void> => {
				while (cursor < queue.length) {
					if (signal?.aborted) return;
					const packId = queue[cursor++];
					if (dev.isPackLoaded(packId) || this.vextFailedPacks.has(packId) || this.vextPackInFlight.has(packId)) continue;
					this.vextPrefetchInFlight++;
					try {
						await this.loadVextPack(dev, packId, signal);
					} catch {
						// Ignore speculative pre-warm failures; demand reads will retry.
					} finally {
						this.vextPrefetchInFlight = Math.max(0, this.vextPrefetchInFlight - 1);
					}
				}
			};
			await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
		})();
	}

	private async loadVextPack(
		dev: CatalogExtentBlockDevice,
		packId: number,
		signal?: AbortSignal
	): Promise<void> {
		if (dev.isPackLoaded(packId)) return;
		if (this.vextFailedPacks.has(packId)) {
			const failUrl = new URL(dev.packUrls[packId], this.url).href;
			throw new Error(`VEXT pack ${packId} unavailable (${failUrl})`);
		}
		// a prefetch decode that failed leaves the pack unloaded: fetch it here instead
		for (let existing = this.vextPackInFlight.get(packId); existing; existing = this.vextPackInFlight.get(packId)) {
			await existing.catch(() => {});
			if (dev.isPackLoaded(packId)) return;
			if (this.vextFailedPacks.has(packId)) {
				const failUrl = new URL(dev.packUrls[packId], this.url).href;
				throw new Error(`VEXT pack ${packId} unavailable (${failUrl})`);
			}
			if (this.vextPackInFlight.get(packId) === existing) break;
		}
		const url = new URL(dev.packUrls[packId], this.url).href;
		const task = (async () => {
			// a pack the working-set prefetch already queued or started is promoted, not fetched
			// twice; the response lands in CacheStorage under the extent map's version
			const bytes = await vmAssetScheduler().request(url, {
				priority: PRIORITY_BLOCKING,
				signal,
				cacheKey: this.vextMapVersion ? packCacheKey(url, this.vextMapVersion) : undefined,
			});
			if (dev.isPackLoaded(packId)) return;
			const decoded = stripUrlQueryHash(url).endsWith('.br') ? await decodeBrotliOffThread(bytes) : bytes;
			if (!dev.isPackLoaded(packId)) dev.setPackData(packId, decoded, false);
		})()
			.catch((err) => {
				if (!signal?.aborted && !this.vextFailedPacks.has(packId)) {
					this.vextFailedPacks.add(packId);
					const msg = err instanceof Error ? err.message : String(err);
					console.warn(
						`[vext] ${this.label}: missing pack ${packId} (${this.vextFailedPacks.size}/${dev.packUrls.length} failed): ${url} (${msg})`
					);
				}
				throw err;
			})
			.finally(() => {
				this.vextPackInFlight.delete(packId);
			});
		this.vextPackInFlight.set(packId, task);
		return task;
	}

	get totalChunks(): number {
		return this.totalSize > 0 ? Math.max(1, Math.ceil(this.totalSize / this.chunkSize)) : 1;
	}

	get extentDevice(): CatalogExtentBlockDevice | null {
		return this.vextDevice;
	}

	// a pack the working-set prefetch fetched: decode it into the device before the guest asks.
	// Decoding on the guest's read cost 50 ms or more per 5 to 8 MB pack on the page thread, which
	// kept 13 of 42 NT 4.0 resume reads waiting with every pack already in CacheStorage
	// (tooling/probe-vm-boot-waterfall.mjs, 2026-12-11); the worker pool decodes them in parallel
	// while the guest runs, and a read that arrives first waits on the same task.
	adoptPrefetchedPack(url: string, bytes: Uint8Array): void {
		const dev = this.vextDevice;
		// a pack from CacheStorage can land before the stream has parsed the extent map
		if (!dev) return void this.vextInitPromise?.then(() => this.adoptPrefetchedPack(url, bytes)).catch(() => {});
		if (!this.vextPackIndex) {
			this.vextPackIndex = new Map();
			dev.packUrls.forEach((u, i) => this.vextPackIndex!.set(new URL(u, this.url).href, i));
		}
		const packId = this.vextPackIndex.get(url);
		if (packId === undefined || dev.isPackLoaded(packId) || this.vextPackInFlight.has(packId)) return;
		const task = (async () => {
			const decoded = stripUrlQueryHash(url).endsWith('.br') ? await decodeBrotliOffThread(bytes) : bytes;
			if (!dev.isPackLoaded(packId)) dev.setPackData(packId, decoded, false);
		})().finally(() => {
			this.vextPackInFlight.delete(packId);
		});
		this.vextPackInFlight.set(packId, task);
		task.catch(() => {});
	}

	describeChunk(chunkIndex: number): { packs: number[]; missing: number[] } | null {
		const dev = this.vextDevice;
		if (!dev) return null;
		const startByte = chunkIndex * this.chunkSize;
		if (startByte >= dev.sizeBytes) return { packs: [], missing: [] };
		const byteLen = Math.min(this.chunkSize, dev.sizeBytes - startByte);
		const startLba = Math.floor(startByte / dev.sectorSize);
		const count = Math.ceil(byteLen / dev.sectorSize);
		return {
			packs: dev.collectPackIdsForRange(startLba, count),
			missing: dev.collectMissingPackIdsForRange(startLba, count),
		};
	}

	getCached(chunkIndex: number): Uint8Array | undefined {
		const hit = this.cache.get(chunkIndex);
		if (hit) {
			this.cache.delete(chunkIndex);
			this.cache.set(chunkIndex, hit);
		}
		return hit;
	}

	private putCache(chunkIndex: number, data: Uint8Array): void {
		if (this.cache.has(chunkIndex)) {
			this.cache.delete(chunkIndex);
		}
		this.cache.set(chunkIndex, data);
		if (this.cache.size > REMOTE_MAIN_CACHE_MAX_CHUNKS) {
			for (const key of this.cache.keys()) {
				if (this.cache.size <= REMOTE_MAIN_CACHE_MAX_CHUNKS) break;
				if (key === 0) continue;
				this.cache.delete(key);
			}
		}
	}

	async fetchChunk(chunkIndex: number, signal?: AbortSignal): Promise<Uint8Array> {
		const cached = this.getCached(chunkIndex);
		if (cached) return cached;

		const existing = this.inFlight.get(chunkIndex);
		if (existing) return existing;

		const task = this.fetchChunkInternal(chunkIndex, signal).finally(() => {
			this.inFlight.delete(chunkIndex);
		});
		this.inFlight.set(chunkIndex, task);
		return task;
	}

	private async fetchChunkInternal(chunkIndex: number, signal?: AbortSignal): Promise<Uint8Array> {
		if (this.isVext) {
			const dev = await this.ensureVextDevice(signal);
			const startByte = chunkIndex * this.chunkSize;
			if (startByte >= dev.sizeBytes) {
				return new Uint8Array(0);
			}
			const byteLen = Math.min(this.chunkSize, dev.sizeBytes - startByte);
			const sectorSize = dev.sectorSize;
			const startLba = Math.floor(startByte / sectorSize);
			const sectorCount = Math.ceil(byteLen / sectorSize);
			const missingPacks = dev.collectMissingPackIdsForRange(startLba, sectorCount);
			// demand loads are requested before read-ahead so they queue first
			const demand = missingPacks.map((packId) => this.loadVextPack(dev, packId, signal));
			this.readAheadVextPacks(dev, startLba, sectorCount);
			if (demand.length > 0) await Promise.all(demand);
			const out = new Uint8Array(sectorCount * sectorSize);
			dev.readSectorsInto(startLba, sectorCount, out, 0);
			const chunk = byteLen === out.byteLength ? out : out.subarray(0, byteLen);
			this.putCache(chunkIndex, chunk);
			return chunk;
		}
		const headers: Record<string, string> = {};
		let requestUrl = this.url;
		const start = chunkIndex * this.chunkSize;

		if (this.useParts) {
			requestUrl = buildRemoteChunkUrl(this.url, chunkIndex, this.chunkSize, this.partfileFormat);
		} else {
			const end =
				this.totalSize > 0
					? Math.min(this.totalSize - 1, start + this.chunkSize - 1)
					: start + this.chunkSize - 1;
			headers.Range = `bytes=${start}-${end}`;
		}

		const response = await directFetchWithWispFallback(requestUrl, { headers, signal });

		if (!response.ok) {
			throw new Error(
				`Failed to stream chunk ${chunkIndex} of ${this.label}: HTTP ${response.status} ${response.statusText}`.trim()
			);
		}

		if (this.totalSize <= 0) {
			const contentRange = response.headers.get('content-range');
			const rangeMatch = contentRange?.match(/\/(\d+)$/);
			if (rangeMatch) {
				this.totalSize = Number(rangeMatch[1]) || 0;
			} else {
				const cl = Number(response.headers.get('content-length')) || 0;
				if (cl > 0) this.totalSize = cl;
			}
		}

		let raw = new Uint8Array(await response.arrayBuffer());
		if (this.totalSize <= 0) {
			this.totalSize = raw.byteLength;
		}
		// SandboXP and sparse partfile hosts strip trailing zeros from chunks;
		// pad short chunks back to Math.min(chunkSize, totalSize - start).
		if (this.useParts && this.totalSize > start) {
			const expectedLen = Math.min(this.chunkSize, this.totalSize - start);
			if (raw.byteLength < expectedLen) {
				const padded = new Uint8Array(expectedLen);
				padded.set(raw, 0);
				raw = padded;
			}
		}
		this.putCache(chunkIndex, raw);
		return raw;
	}
}

export async function loadDiskSlotBytes(
	slot: VmStorageSlot | undefined,
	signal: AbortSignal,
	onProgress?: (label: string, fraction: number) => void
): Promise<Uint8Array | null> {
	if (!slot || slot.source === 'none') return null;

	const builtinVirtual = trySynthesizeBuiltinVirtualDisk(slot.url);
	if (builtinVirtual) return builtinVirtual;

	if (slot.source === 'upload' && slot.uploadId) {
		const entry = vibeBoxStore.uploadedFiles.get(slot.uploadId);
		if (!entry) {
			throw new Error(`Uploaded disk image "${slot.label}" is no longer in memory`);
		}
		return new Uint8Array(entry.buffer.slice(0));
	}

	if (slot.source === 'preset') {
		const imageName = slot.image || slot.label;
		if (!imageName) return null;
		const url = slot.url ? assetUrl(slot.url) : assetUrl(`/scripts/v86/images/${imageName}`);
		return await fetchBytesWithProgress(url, imageName, signal, onProgress);
	}

	if (slot.source === 'remote' && slot.url) {
		if (stripUrlQueryHash(slot.url).endsWith('.zst')) {
			throw new Error(
				`vibeDOS does not yet support zstd-compressed disk images ("${slot.label}").`
			);
		}
		if (isVextUrl(slot.url)) {
			onProgress?.(`Loading ${slot.label || slot.url} extent map...`, 0.15);
			const vextResp = await directFetchWithWispFallback(slot.url, { signal });
			if (!vextResp.ok) {
				throw new Error(
					`Failed to fetch extent map ${slot.label || slot.url}: HTTP ${vextResp.status} ${vextResp.statusText}`.trim()
				);
			}
			const vextBytes = new Uint8Array(await vextResp.arrayBuffer());
			const dev = CatalogExtentBlockDevice.fromExtentMapBytes(vextBytes, { readOnly: true });
			onProgress?.(`Loading ${slot.label || slot.url} catalog packs...`, 0.45);
			await dev.preloadPacks(async (packUrl) => {
				const resp = await directFetchWithWispFallback(packUrl, { signal });
				if (!resp.ok) {
					throw new Error(`Failed to fetch catalog pack ${packUrl}: HTTP ${resp.status}`);
				}
				return new Uint8Array(await resp.arrayBuffer());
			});
			onProgress?.(`Assembling ${slot.label || slot.url}...`, 0.9);
			const out = dev.readSectors(0, dev.totalSectors);
			onProgress?.(`Loaded ${slot.label || slot.url}`, 1);
			return out;
		}
		return await fetchBytesWithProgress(
			slot.url,
			slot.label || slot.url,
			signal,
			onProgress
		);
	}

	return null;
}

export class VibeDosSession implements VmSession {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine = 'vibedos' as const;

	private screenContainer: HTMLElement | null = null;
	private callbacks: VibeDosSessionCallbacks = {};
	private iframe: HTMLIFrameElement | null = null;
	private port: MessagePort | null = null;
	private crossOrigin = false;

	private hdaStream: RemoteDiskChunkStream | null = null;
	private totalDiskBytes = 0;
	private bootTrace: VmBootTrace | null = null;
	private assetPrefetch: VmPrefetchHandle | null = null;

	private reqIdCounter = 1;
	private readonly pendingRegsRequests = new PendingBridgeRequests<VibeDosCpuRegs | null>();
	private readonly pendingSaveStateRequests = new PendingBridgeRequests<ArrayBuffer>();
	private readonly pendingRestoreStateRequests = new PendingBridgeRequests<void>();
	private readonly pendingDiskInfoRequests = new PendingBridgeRequests<LiveDiskInfo | null>();
	private readonly pendingDiskReadRequests = new PendingBridgeRequests<Uint8Array>();
	private readonly pendingDiskWriteRequests = new PendingBridgeRequests<void>();
	private lastPreviewDataUrl: string | null = null;
	private lastScreenshotDataUrl: string | null = null;

	private generation = 0;
	private destroyed = false;
	private running = false;
	private paused = false;
	private focused = true;
	private visible = true;
	private keyboardEnabled = true;
	private mouseEnabled = true;
	private mouseIntegration = true;
	private pointerLocked = false;
	private audioMuted = false;
	private readonly audioPlayer: VmAudioPlayer;
	private guestMicDemanded = false;
	private readonly micCapture: BrowserMicCapture;
	private cableConnected = false;
	private startedAt: number | null = null;
	private instructionCount = 0;
	private netStats: WispNetStats | null = null;
	private guestFrameSeq = 0;
	private diskReads = 0;
	private diskWrites = 0;
	private nativeWidth = 720;
	private nativeHeight = 400;
	private nativeMode = 0x03;
	private gpuInfo: VibeDosGpuInfo | null = null;
	private shaderMode: VibeDosShaderMode = 'nearest';
	private gpuInfoListeners = new Set<(info: VibeDosGpuInfo | null) => void>();
	private latestSeamlessFrame: { width: number; height: number; rgba: Uint8ClampedArray } | null = null;
	private seamlessFrameInFlight = false;
	private seamlessFrameRequestedAt = 0;
	private onSeamlessPointerNorm: ((normX: number, normY: number) => void) | null = null;
	private seamlessEnabled = false;
	private seamlessResizeCleanup: (() => void) | null = null;
	private seamlessResizeTimer = 0;
	private scaleMode: 'fit' | 'fill' | 'fixed' = 'fit';
	private fixedScale?: number;
	private pendingGuestResize: { width: number; height: number; immediate?: boolean } | null = null;
	private lastSentGuestResize: { width: number; height: number } | null = null;

	private loadAbort: AbortController | null = null;
	private parentKeyCleanup: (() => void) | null = null;
	private readonly parentKeyTracker = new VmKeyboardTracker();
	private pendingBareMeta: 'MetaLeft' | 'MetaRight' | null = null;
	private lastMouseX: number | null = null;
	private lastMouseY: number | null = null;
	private lastMouseButtons = 0;
	private pendingMouseMove: { x: number; y: number; buttons: number } | null = null;
	private pendingMouseHandle = 0;
	private pendingMouseTimerKind: 'raf' | 'timeout' | null = null;
	private hostPid: number | null = null;
	private cpuUserMicros = 0;
	private cpuSystemMicros = 0;
	private threadCount = 2;
	private readonly processMeta?: VmProcessMeta;
	private bootTelemetryEnabled = false;
	private bootProgressListener: ((progress: VibeDosBootProgress) => void) | null = null;
	private guestWindowsListener: ((era: GuestWindowEra | null, windows: GuestWindowInfo[]) => void) | null = null;
	private splashHoldKind: WindowsBootSplashKind | null = null;
	private allowSplashHoldForCurrentBoot = true;
	private splashReleaseListener: ((reason: VibeDosSplashReleaseReason) => void) | null = null;

	constructor(config: VmConfig, processMeta?: VmProcessMeta) {
		this.vmId = config.id;
		this.config = config;
		this.processMeta = processMeta;
		this.audioMuted = !config.audioEnabled;
		this.audioPlayer = new VmAudioPlayer();
		this.audioPlayer.setMuted(this.audioMuted);
		this.cableConnected = Boolean(config.adapters[0]?.enabled && config.adapters[0]?.cableConnected);
		this.micCapture = new BrowserMicCapture({
			onPcm: (samples, sampleRate) => {
				if (!this.port || this.paused || this.audioMuted || this.destroyed) return;
				this.postToRunner({ type: 'mic-pcm', samples, sampleRate }, [samples.buffer]);
			},
		});
	}

	private syncMicCaptureState(): void {
		const shouldRun =
			this.guestMicDemanded &&
			!this.paused &&
			!this.audioMuted &&
			!this.destroyed &&
			this.port !== null;
		if (shouldRun) {
			void this.micCapture.start();
		} else {
			this.micCapture.stop();
		}
	}

	getHostPid(): number | null {
		return this.hostPid;
	}

	getInstance(): HTMLIFrameElement | null {
		return this.iframe;
	}

	getInstructionCounter(): number {
		return this.instructionCount;
	}

	// guest NIC and Wisp relay counters (FPS / MIPS overlay), null before the guest has a network
	getNetCounters(): WispNetStats | null {
		return this.netStats;
	}

	// framebuffer updates the guest has published so far (FPS / MIPS overlay)
	getGuestFrameCounter(): number {
		return this.guestFrameSeq;
	}

	getGpuInfo(): VibeDosGpuInfo | null {
		return this.gpuInfo ? { ...this.gpuInfo } : null;
	}

	setShaderMode(mode: VibeDosShaderMode): void {
		const nextMode: VibeDosShaderMode =
			mode === 'linear' || mode === 'crt' ? mode : 'nearest';
		this.shaderMode = nextMode;
		if (this.gpuInfo) {
			this.gpuInfo = { ...this.gpuInfo, shaderMode: nextMode };
			this.emitGpuInfo();
		}
		this.postToRunner({ type: 'set-shader-mode', mode: nextMode });
	}

	onGpuInfoChange(listener: (info: VibeDosGpuInfo | null) => void): () => void {
		this.gpuInfoListeners.add(listener);
		return () => {
			this.gpuInfoListeners.delete(listener);
		};
	}

	setBootTelemetryEnabled(enabled: boolean): void {
		const next = Boolean(enabled);
		if (this.bootTelemetryEnabled === next) return;
		this.bootTelemetryEnabled = next;
		this.postToRunner({ type: 'set-boot-telemetry', enabled: next });
	}

	setBootProgressListener(listener: ((progress: VibeDosBootProgress) => void) | null): void {
		this.bootProgressListener = listener;
	}

	// KIND while the page's Windows boot splash covers the VM, null once it is gone: the
	// worker then skips frame conversion and publishing and reports the STOP screen or
	// desktop through the splash release listener
	setSplashHold(kind: WindowsBootSplashKind | null): void {
		const effective = kind !== null && !this.allowSplashHoldForCurrentBoot ? null : kind;
		if (this.splashHoldKind === effective) {
			if (kind !== null && effective === null) {
				this.splashReleaseListener?.('desktop');
			}
			return;
		}
		this.splashHoldKind = effective;
		this.postToRunner({ type: 'set-splash-hold', kind: effective });
		if (kind !== null && effective === null) {
			this.splashReleaseListener?.('desktop');
		}
	}

	setSplashReleaseListener(listener: ((reason: VibeDosSplashReleaseReason) => void) | null): void {
		this.splashReleaseListener = listener;
	}

	// LISTENER gets the guest's own window list (rectangles, z-order, style, title, class) read
	// from guest RAM whenever it changes, every intervalMs at most; null stops the polling
	watchGuestWindows(
		listener: ((era: GuestWindowEra | null, windows: GuestWindowInfo[]) => void) | null,
		options: { children?: boolean; hideCursor?: boolean; intervalMs?: number } = {},
	): void {
		this.guestWindowsListener = listener;
		this.postToRunner({ type: 'watch-guest-windows', enabled: listener !== null, ...options });
	}

	private emitGpuInfo(): void {
		const snapshot = this.gpuInfo ? { ...this.gpuInfo } : null;
		for (const listener of this.gpuInfoListeners) {
			listener(snapshot);
		}
	}

	async getRegs(): Promise<VibeDosCpuRegs | null> {
		if (!this.port || this.destroyed) return null;
		const requestId = this.reqIdCounter++;
		const promise = this.pendingRegsRequests.register(requestId, 2000, (entry) =>
			entry.resolve(null)
		);
		this.postToRunner({ type: 'get-regs', requestId });
		return await promise;
	}

	async getLiveDiskInfo(): Promise<LiveDiskInfo | null> {
		if (!this.port || this.destroyed) return null;
		const requestId = this.reqIdCounter++;
		const promise = this.pendingDiskInfoRequests.register(requestId, 3000, (entry) =>
			entry.resolve(null)
		);
		this.postToRunner({ type: 'vm-disk-info', requestId });
		return await promise;
	}

	async readLiveDisk(offset: number, length: number): Promise<Uint8Array> {
		if (!this.port || this.destroyed) {
			throw new Error('vibeDOS session is not running.');
		}
		const requestId = this.reqIdCounter++;
		const promise = this.pendingDiskReadRequests.register(requestId, 10000, (entry) =>
			entry.reject(new Error('Timed out reading live VM disk.'))
		);
		this.postToRunner({ type: 'vm-disk-read', requestId, offset, length });
		return await promise;
	}

	async writeLiveDisk(offset: number, data: Uint8Array): Promise<void> {
		if (!this.port || this.destroyed) {
			throw new Error('vibeDOS session is not running.');
		}
		const requestId = this.reqIdCounter++;
		const copy = new Uint8Array(data.byteLength);
		copy.set(data);
		const promise = this.pendingDiskWriteRequests.register(requestId, 10000, (entry) =>
			entry.reject(new Error('Timed out writing live VM disk.'))
		);
		this.postToRunner(
			{ type: 'vm-disk-write', requestId, offset, data: copy },
			copy.byteLength > 0 ? [copy.buffer] : undefined
		);
		return await promise;
	}

	isRunning(): boolean {
		return this.running;
	}

	isPaused(): boolean {
		return this.paused;
	}

	isAudioMuted(): boolean {
		return this.audioMuted;
	}

	isCableConnected(): boolean {
		return this.cableConnected;
	}

	isRemote(): boolean {
		return this.crossOrigin;
	}

	async start(
		screenContainer: HTMLElement,
		callbacks: VibeDosSessionCallbacks = {},
		options?: { cold?: boolean }
	): Promise<void> {
		this.callbacks = callbacks;
		this.screenContainer = screenContainer;
		this.destroyed = false;
		this.paused = false;
		void preloadEditionWasmModules(
			this.config.presetKey || this.config.id || this.config.osFamily,
			undefined,
			8,
			{ skipCoreShared: Boolean(this.config.stateImageUrl) }
		);
		const sequence = ++this.generation;

		this.teardownRunner();
		this.loadAbort?.abort();
		const abort = new AbortController();
		this.loadAbort = abort;

		activeVmSessions.set(this.vmId, this);
		vibeBoxStore.setState(this.vmId, 'running');
		this.registerProcess();
		const displayName = this.config.name.replace(/\s*\(vibeDOS\)\s*$/i, '').trim() || this.config.name;
		this.callbacks.onProgress?.(`Loading ${displayName}...`, 0.05);
		let dropEarlyRunner: () => void = () => {};

		try {
			const willRestoreState = shouldRestoreSavedState(
				this.config,
				options,
				vibeBoxStore.isSavedStateDiscarded(this.vmId)
			);
			this.allowSplashHoldForCurrentBoot = shouldHoldSplashForBoot(this.config, options);
			if (!this.allowSplashHoldForCurrentBoot && this.splashHoldKind !== null) {
				this.splashHoldKind = null;
				this.splashReleaseListener?.('desktop');
			}
			this.audioMuted = !this.config.audioEnabled;
			this.audioPlayer.setMuted(this.audioMuted);
			this.cableConnected = Boolean(
				this.config.adapters[0]?.enabled && this.config.adapters[0]?.cableConnected
			);
			const trace = createBootTrace(this.vmId, this.config.presetKey ?? null, willRestoreState ? 'resume' : 'cold');
			this.bootTrace = trace;
			trace.mark('start');
			// The host frame (its document, the CPU worker and its wasm) loads beside the
			// snapshot and the disk setup instead of after them: on a resume the frame took
			// about a third of the time to the first frame, all of it spent after the disks
			// were ready.
			const mountWithFallback = async (): Promise<{
				target: VibeDosOriginTarget;
				mounted: Awaited<ReturnType<VibeDosSession['mountRunner']>>;
			}> => {
				let target = selectVibeDosOrigin();
				let mounted = await this.mountRunner(screenContainer, target, sequence);
				const parentIsolated = Boolean(self.crossOriginIsolated);
				if (
					target.crossOrigin &&
					sequence === this.generation &&
					!this.destroyed &&
					(!mounted || (parentIsolated && !mounted.crossOriginIsolated))
				) {
					// Fall back cleanly to same-origin /vibedos-host if cross-origin handshake timed out
					// or if the browser (e.g. Firefox without cross-origin-isolated iframe delegation)
					// denied SharedArrayBuffer in the cross-origin iframe while same-origin is isolated.
					const fallbackTarget: VibeDosOriginTarget = {
						origin: location.origin,
						url: `${location.origin}/vibedos-host.html`,
						crossOrigin: false,
					};
					if (mounted) {
						mounted.port.close();
						this.unmountIframe(mounted.iframe, screenContainer);
						mounted = null;
					}
					target = fallbackTarget;
					mounted = await this.mountRunner(screenContainer, target, sequence);
				}
				if (!mounted && !target.crossOrigin && sequence === this.generation && !this.destroyed && !abort.signal.aborted) {
					const retryTarget: VibeDosOriginTarget = {
						origin: location.origin,
						url: `${location.origin}/vibedos-host.html?retry=1`,
						crossOrigin: false,
					};
					target = retryTarget;
					mounted = await this.mountRunner(screenContainer, target, sequence);
				}
				return { target, mounted };
			};
			const runnerPromise = mountWithFallback();
			let runnerSettled = false;
			// a disk error before the runner is taken over must not leave its frame behind
			dropEarlyRunner = (): void => {
				if (runnerSettled) return;
				runnerSettled = true;
				void runnerPromise
					.then(({ mounted }) => {
						if (!mounted) return;
						mounted.port.close();
						this.unmountIframe(mounted.iframe, screenContainer);
					})
					.catch(() => {});
			};
			abort.signal.addEventListener('abort', dropEarlyRunner, { once: true });
			let snapshotSettled = !willRestoreState || !this.config.stateImageUrl;
			const latestSnapshot: { progress: ShardedSnapshotProgress | null } = { progress: null };
			const emitSnapshotProgress = createThrottledSnapshotProgress(
				(label, frac) => {
					if (sequence === this.generation && !this.destroyed && !abort.signal.aborted && !snapshotSettled) {
						this.callbacks.onProgress?.(label, frac);
					}
				},
				0.05,
				0.83
			);
			const stateBytesPromise: Promise<ArrayBuffer | null> =
				willRestoreState && this.config.stateImageUrl
					? fetchCachedSnapshotBytes(this.config.stateImageUrl, abort.signal, (p) => {
							latestSnapshot.progress = p;
							emitSnapshotProgress(p);
						})
							.catch(() => null)
							.finally(() => {
								snapshotSettled = true;
							})
					: Promise.resolve(null);
			// server-side precompiled guest code ships beside the state as <state>.aot.br
			// (tooling/build-vm-aot.mjs). All current .aot.br blobs predate the rebaked .vds.br
			// states (Dec 11 vs Dec 16-18), so gate fetching behind opt-in until rebuilt.
			const legacyVmAotEnabled =
				(globalThis as { __vibeEnableLegacyVmAot?: boolean }).__vibeEnableLegacyVmAot === true ||
				(typeof location !== 'undefined' && new URLSearchParams(location.search).get('vmAot') === '1');
			const vmAotUrl =
				legacyVmAotEnabled && willRestoreState && this.config.stateImageUrl && /\.vds\.br$/i.test(this.config.stateImageUrl)
					? this.config.stateImageUrl.replace(/\.vds\.br$/i, '.aot.br')
					: null;
			const vmAotPromise: Promise<Uint8Array | null> = vmAotUrl
				? fetchCachedSnapshotBytes(vmAotUrl, abort.signal)
					.then((buf) => {
						if (!buf || buf.byteLength <= 12) return null;
						const b = new Uint8Array(buf);
						// a server that sent it with Content-Encoding: br hands over the decoded file
						return b[0] === 0x56 && b[1] === 0x41 && b[2] === 0x4f && b[3] === 0x54 ? b : decodeBrotliOffThread(b);
					})
					.catch(() => null)
				: Promise.resolve(null);

			const hdaIsStreamed = isStreamedRemoteSlot(this.config.storage.hda);
			const hdaStream: RemoteDiskChunkStream | null =
				hdaIsStreamed && this.config.storage.hda
					? new RemoteDiskChunkStream(this.config.storage.hda)
					: null;
			const hdaInitialChunks: Array<{ index: number; data: Uint8Array }> = [];

			const fdaPromise = loadDiskSlotBytes(this.config.storage.fda, abort.signal, (label, frac) => {
				if (sequence === this.generation && !this.destroyed) {
					this.callbacks.onProgress?.(label, frac * 0.8);
				}
			});

			const cdromOnly =
				(!this.config.storage.fda || this.config.storage.fda.source === 'none') &&
				(!this.config.storage.hda || this.config.storage.hda.source === 'none');
			let cdromLoadError: unknown = null;
			const hdbPromise: Promise<Uint8Array | null> =
				this.config.storage.cdrom && this.config.storage.cdrom.source !== 'none'
					? loadDiskSlotBytes(
							this.config.storage.cdrom,
							abort.signal,
							cdromOnly
								? (label, frac) => {
										if (sequence === this.generation && !this.destroyed) {
											this.callbacks.onProgress?.(label, frac * 0.8);
										}
									}
								: undefined
						).catch((err) => {
							cdromLoadError = err;
							// Secondary tools disk is optional; continue booting if another boot disk exists.
							return null;
						})
					: Promise.resolve(null);

			const hdaPromise: Promise<Uint8Array | null> = (async () => {
				if (hdaStream) {
					if (hdaStream.isVext) {
						trace.extentMapUrl = hdaStream.url;
						// the recorded disk working set (public/catalogs/vm-working-sets.json) starts now,
						// beside the snapshot and the extent map, instead of one guest read at a time
						const stream = hdaStream;
						this.assetPrefetch?.abort();
						this.assetPrefetch = startVmAssetPrefetch(this.config, {
							mode: willRestoreState ? 'resume' : 'cold',
							stage: 'boot',
							onPack: (url, bytes) => stream.adoptPrefetchedPack(url, bytes),
						});
					}
					if (!willRestoreState && hdaStream.isVext && /win2k/i.test(`${hdaStream.url} ${hdaStream.label}`)) {
						hdaStream.prewarmVextPacks(WIN2K_EARLY_BOOT_PACK_IDS, abort.signal);
					}
					const fetchInitialHdaChunks = shouldFetchInitialHdaChunks(
						willRestoreState,
						hdaStream.totalSize
					);
					if (fetchInitialHdaChunks) {
						this.callbacks.onProgress?.(`Streaming ${hdaStream.label} (boot sector)...`, 0.2);
						if (!willRestoreState && hdaStream.totalSize > hdaStream.chunkSize) {
							// Known multi-chunk cold boot: fetch boot sector and early warm chunks in one parallel burst.
							const indices = [0, 1, 2, 3, 4].filter((idx) => idx < hdaStream.totalChunks);
							const results = await Promise.allSettled(
								indices.map((idx) =>
									hdaStream.fetchChunk(idx, abort.signal).then((data) => ({ index: idx, data }))
								)
							);
							const chunk0Result = results[0];
							if (chunk0Result.status !== 'fulfilled') {
								throw chunk0Result.reason;
							}
							for (const res of results) {
								if (res.status === 'fulfilled') {
									hdaInitialChunks.push(res.value);
								}
							}
						} else {
							const chunk0 = await hdaStream.fetchChunk(0, abort.signal);
							hdaInitialChunks.push({ index: 0, data: chunk0 });
							if (!willRestoreState) {
								if (sequence === this.generation && !this.destroyed) {
									this.callbacks.onProgress?.(`Warming ${hdaStream.label} cache...`, 0.55);
								}
								const warmIndices = [1, 2, 3, 4].filter((idx) => idx < hdaStream.totalChunks);
								const warmResults = await Promise.allSettled(
									warmIndices.map((idx) =>
										hdaStream.fetchChunk(idx, abort.signal).then((data) => ({ index: idx, data }))
									)
								);
								for (const res of warmResults) {
									if (res.status === 'fulfilled') {
										hdaInitialChunks.push(res.value);
									}
								}
							}
						}
					} else {
						this.callbacks.onProgress?.(`Preparing ${hdaStream.label} (resume)...`, 0.2);
					}
					trace.packUrls = hdaStream.extentDevice?.packUrls ?? [];
					if (sequence === this.generation && !this.destroyed) {
						this.callbacks.onProgress?.(`Ready to stream ${hdaStream.label}`, 0.8);
					}
					return null;
				}
				return await loadDiskSlotBytes(this.config.storage.hda, abort.signal, (label, frac) => {
					if (sequence === this.generation && !this.destroyed) {
						this.callbacks.onProgress?.(label, frac * 0.8);
					}
				});
			})();

			const [fdaBytes, hdaBytes, hdbBytes] = await Promise.all([fdaPromise, hdaPromise, hdbPromise]);
			if (this.destroyed || sequence !== this.generation || abort.signal.aborted) {
				return;
			}

			this.hdaStream = hdaStream;
			this.totalDiskBytes =
				(fdaBytes?.byteLength ?? 0) +
				(hdaBytes?.byteLength ?? 0) +
				(hdbBytes?.byteLength ?? 0) +
				(hdaStream?.totalSize ?? 0);

			const hasHda = Boolean(hdaBytes || hdaStream);
			const hdaBootSector = hdaBytes ?? hdaInitialChunks[0]?.data ?? null;
			const bootDrive = selectBootDrive(this.config.bootOrder, {
				fdaBytes,
				hdaBootSector,
				hasHda,
				cdromBytes: hdbBytes,
			});
			if (bootDrive === null) {
				if (cdromLoadError) {
					throw cdromLoadError instanceof Error ? cdromLoadError : new Error(String(cdromLoadError));
				}
				throw new Error(
					'vibeDOS requires a bootable floppy (fda), hard disk (hda), or CD-ROM (cdrom) image. Attach an image or remote URL in Settings -> Storage.'
				);
			}

			const bootBytes =
				bootDrive === 0x00
					? fdaBytes
					: bootDrive === 0xe0
						? hdbBytes
						: hdaBootSector;
			const deferHdaBootValidation =
				willRestoreState && bootDrive === 0x80 && Boolean(hdaStream) && !hdaBootSector;
			if (!deferHdaBootValidation) {
				if (!bootBytes) {
					throw new Error('Selected boot disk is missing.');
				}
				if (bootDrive === 0xe0) {
					if (!isBootableCdromImage(bootBytes)) {
						throw new Error(
							'CD-ROM image does not contain a valid El Torito boot record or 0x55AA boot sector.'
						);
					}
				} else if (!hasValidMbrSignature(bootBytes)) {
					throw new Error('Disk image does not contain a valid 0x55AA boot sector.');
				}
			}

			trace.mark('disks-ready');
			if (!snapshotSettled && latestSnapshot.progress) {
				const { label, fraction } = formatSnapshotDownloadProgress(latestSnapshot.progress);
				this.callbacks.onProgress?.(label, Math.max(0.05, Math.min(0.88, 0.05 + fraction * 0.83)));
			} else {
				this.callbacks.onProgress?.(`Starting ${displayName}...`, 0.88);
			}
			let { target, mounted } = await runnerPromise;
			runnerSettled = true;

			if (this.destroyed || sequence !== this.generation || abort.signal.aborted) {
				if (mounted) {
					mounted.port.close();
					this.unmountIframe(mounted.iframe, screenContainer);
				}
				return;
			}
			if (!mounted) {
				throw new Error('vibeDOS host iframe failed to initialize');
			}

			trace.mark('runner-mounted');
			this.iframe = mounted.iframe;
			this.port = mounted.port;
			this.crossOrigin = target.crossOrigin;
			this.installParentKeyboardBridge();
			this.startedAt = Date.now();
			this.diskReads = 0;
			this.diskWrites = 0;
			this.instructionCount = 0;
			this.cpuUserMicros = 0;
			this.cpuSystemMicros = 0;
			this.lastPreviewDataUrl = null;
			this.lastScreenshotDataUrl = null;

			mounted.port.onmessage = (event: MessageEvent<RunnerToHostMsg>) => {
				if (this.destroyed || sequence !== this.generation || this.port !== mounted.port) return;
				this.handleRunnerMessage(event.data, sequence);
			};
			mounted.port.start();

			const transfer: Transferable[] = [];
			let fdaPayload: Uint8Array | null = null;
			if (fdaBytes) {
				fdaPayload = toTransferableUint8Array(fdaBytes);
				transfer.push(fdaPayload.buffer as ArrayBuffer);
				this.diskReads++;
				this.callbacks.onDiskActivity?.('fd', 'read');
			}

			let hdaPayload: Uint8Array | null = null;
			if (hdaBytes) {
				hdaPayload = toTransferableUint8Array(hdaBytes);
				transfer.push(hdaPayload.buffer as ArrayBuffer);
				this.diskReads++;
				this.callbacks.onDiskActivity?.('hd', 'read');
			}

			let hdbPayload: Uint8Array | null = null;
			if (hdbBytes) {
				hdbPayload = toTransferableUint8Array(hdbBytes);
				transfer.push(hdbPayload.buffer as ArrayBuffer);
				this.diskReads++;
				this.callbacks.onDiskActivity?.('cd', 'read');
			}

			let hdaRemote: VibeDosRemoteDiskMeta | null = null;
			if (hdaStream) {
				const initialCopies = hdaInitialChunks.map((entry) => {
					const copy = new Uint8Array(entry.data.byteLength);
					copy.set(entry.data);
					transfer.push(copy.buffer);
					return { index: entry.index, data: copy };
				});
				hdaRemote = {
					url: hdaStream.url,
					totalSize: hdaStream.totalSize,
					chunkSize: hdaStream.chunkSize,
					useParts: hdaStream.useParts,
					partfileFormat: hdaStream.partfileFormat,
					initialChunks: initialCopies,
				};
				if (initialCopies.length > 0) {
					this.diskReads++;
					this.callbacks.onDiskActivity?.('hd', 'read');
				}
			}

			const memoryMb = Math.max(
				16,
				Math.min(
					VIBEDOS_MAX_MEMORY_MB,
					this.config.memoryMb || (hdaBytes || hdaStream || hdbBytes ? 64 : 16)
				)
			);
			const cpuCount = resolveEffectiveCpuCount(this.config);
			const vramMb = Math.max(
				2,
				Math.min(128, Math.round(this.config.vramMb ?? this.config.vgaMemoryMb ?? 8))
			);
			const graphicsController =
				this.config.graphicsController ?? defaultGraphicsController(this.config);
			const enable3d =
				is3dCapableController(graphicsController) &&
				(typeof this.config.enable3d === 'boolean'
					? this.config.enable3d
					: defaultEnable3d(this.config));

			let stateBytes: ArrayBuffer | null = null;
			if (willRestoreState) {
				try {
					if (!snapshotSettled) {
						if (latestSnapshot.progress) {
							const { label, fraction } = formatSnapshotDownloadProgress(latestSnapshot.progress);
							this.callbacks.onProgress?.(label, Math.max(0.05, Math.min(0.88, 0.05 + fraction * 0.83)));
						} else {
							this.callbacks.onProgress?.(`Downloading snapshot for ${displayName}...`, 0.05);
						}
					}
					const buf = await stateBytesPromise;
					trace.mark('state-bytes');
					if (buf && buf.byteLength >= 4) {
						if (hasVds1Magic(buf)) {
							const meta = inspectVdsSnapshotHeader(buf);
							const compat = checkSnapshotCompatibility(meta, memoryMb, cpuCount);
							if (!compat.supported) {
								console.warn(
									`vibeDOS: ${compat.reason ?? 'Unsupported snapshot format; cold booting.'}`
								);
							} else if (!compat.compatible) {
								// the worker builds the snapshot's own machine, so a settings change
								// resumes instantly and applies on the next cold boot
								console.info(
									`vibeDOS: ${compat.reason} Resuming on the snapshot's hardware; the new settings apply on the next cold boot.`
								);
								stateBytes = buf;
								transfer.push(buf);
							} else {
								stateBytes = buf;
								transfer.push(buf);
							}
						} else {
							// Transfer compressed .vds.br directly to worker for off-thread Brotli decode and validation.
							stateBytes = buf;
							transfer.push(buf);
						}
					}
				} catch {
					// Fall back silently to cold boot if snapshot fetch fails.
				}
			}

			if (!stateBytes && deferHdaBootValidation && hdaStream) {
				// Snapshot was missing or invalid; fetch chunk 0 and validate MBR before cold booting.
				const chunk0 = await hdaStream.fetchChunk(0, abort.signal);
				if (!hasValidMbrSignature(chunk0)) {
					throw new Error('Disk image does not contain a valid 0x55AA boot sector.');
				}
				if (hdaRemote) {
					const copy = new Uint8Array(chunk0.byteLength);
					copy.set(chunk0);
					transfer.push(copy.buffer);
					hdaRemote.initialChunks = [{ index: 0, data: copy }];
				}
				this.diskReads++;
				this.callbacks.onDiskActivity?.('hd', 'read');
			}

			let vmAotBytes: ArrayBuffer | null = null;
			if (stateBytes) {
				// never hold the resume back for long: past 250 ms the guest starts on the plain JIT
				const aot = await Promise.race([vmAotPromise, new Promise<null>((r) => setTimeout(() => r(null), 250))]);
				if (aot && aot.byteLength > 12) {
					vmAotBytes = aot.byteOffset === 0 && aot.byteLength === aot.buffer.byteLength
						? (aot.buffer as ArrayBuffer)
						: (aot.slice().buffer as ArrayBuffer);
					transfer.push(vmAotBytes);
				}
			}

			if (this.destroyed || sequence !== this.generation || abort.signal.aborted) {
				return;
			}

			this.postToRunner({
				type: 'set-input',
				keyboard: this.keyboardEnabled,
				mouse: this.mouseEnabled,
				mouseIntegration: this.mouseIntegration,
				focused: this.focused,
				visible: this.visible,
			});
			this.postToRunner({ type: 'audio-muted', muted: this.audioMuted });

			if (this.shaderMode !== 'nearest') {
				this.postToRunner({ type: 'set-shader-mode', mode: this.shaderMode });
			}

			if (this.scaleMode !== 'fit' || this.fixedScale !== undefined) {
				this.postToRunner({ type: 'set-scale', mode: this.scaleMode, scale: this.fixedScale });
			}

			if (this.seamlessEnabled) {
				const hostSize = this.getHostSeamlessDesktopSize();
				this.postToRunner({
					type: 'set-seamless',
					enabled: true,
					hostWidth: hostSize.width,
					hostHeight: hostSize.height,
				});
			}

			this.lastSentGuestResize = null;
			this.postToRunner(
				{
					type: 'boot',
					bootDrive,
					memoryMb,
					cpuCount,
					vramMb,
					graphicsController,
					enable3d,
					fdaBytes: fdaPayload,
					hdaBytes: hdaPayload,
					hdbBytes: hdbPayload,
					hdaRemote,
					stateBytes,
					vmAotBytes,
					bootTelemetry: this.bootTelemetryEnabled,
					splashHold: this.allowSplashHoldForCurrentBoot ? this.splashHoldKind : null,
					guestKernelHle: guestKernelHleOf(this.config),
				},
				transfer
			);
			this.flushPendingGuestResize(true);
			trace.mark('boot-posted');

			this.running = true;
			this.paused = false;
			vibeBoxStore.setState(this.vmId, 'running');
			this.callbacks.onProgress?.(`Booting ${this.config.name}...`, 1);
		} catch (error) {
			dropEarlyRunner();
			if (sequence === this.generation && !this.destroyed) {
				this.running = false;
				vibeBoxStore.setState(this.vmId, 'aborted');
				if (activeVmSessions.get(this.vmId) === this) {
					activeVmSessions.delete(this.vmId);
				}
				this.unregisterProcess();
				const msg = error instanceof Error ? error.message : String(error);
				this.callbacks.onError?.(msg);
			}
		}
	}

	private postToRunner(msg: HostToRunnerMsg, transfer?: Transferable[]): void {
		if (!this.port) return;
		try {
			if (transfer && transfer.length > 0) {
				this.port.postMessage(msg, transfer);
			} else {
				this.port.postMessage(msg);
			}
		} catch {
			// Ignore MessagePort errors during teardown.
		}
	}

	private applyHostCursorToContainers(cursor: string): void {
		const anchor = this.iframe ?? this.screenContainer;
		if (!anchor) return;
		const targets: Array<HTMLElement | null> = [
			this.iframe,
			this.screenContainer,
			anchor.closest<HTMLElement>('.vibebox-screen'),
			anchor.closest<HTMLElement>('.vibebox-viewport'),
			anchor.closest<HTMLElement>('.vibebox-runtime-central'),
			anchor.closest<HTMLElement>('.vibebox-runtime'),
		];
		const seen = new Set<HTMLElement>();
		for (const el of targets) {
			if (!el || seen.has(el)) continue;
			seen.add(el);
			if (cursor) {
				el.style.setProperty('cursor', cursor, 'important');
			} else {
				el.style.removeProperty('cursor');
			}
		}
	}

	private unmountIframe(iframe: HTMLIFrameElement, container: HTMLElement | null): void {
		this.applyHostCursorToContainers('');
		if (iframe.parentNode) {
			iframe.parentNode.removeChild(iframe);
		}
		if (!container) return;
		for (const child of Array.from(container.children)) {
			if (child instanceof HTMLElement && child.dataset.vibedosHidden === 'true') {
				child.style.display = child.dataset.vibedosPrevDisplay ?? '';
				delete child.dataset.vibedosHidden;
				delete child.dataset.vibedosPrevDisplay;
			}
		}
	}

	private mountRunner(
		screenContainer: HTMLElement,
		target: VibeDosOriginTarget,
		sequence: number
	): Promise<{ iframe: HTMLIFrameElement; port: MessagePort; crossOriginIsolated: boolean } | null> {
		return new Promise((resolve) => {
			for (const child of Array.from(screenContainer.children)) {
				if (
					child instanceof HTMLElement &&
					!child.classList.contains('vibebox-runner-frame') &&
					!child.classList.contains('vibebox-seamless-canvas')
				) {
					if (child.dataset.vibedosHidden !== 'true') {
						child.dataset.vibedosPrevDisplay = child.style.display;
						child.dataset.vibedosHidden = 'true';
						child.style.display = 'none';
					}
				}
			}

			const iframe = document.createElement('iframe');
			iframe.className = 'vibebox-runner-frame';
			iframe.tabIndex = 0;
			// Set allow policy before src for fullscreen support without unsupported cross-origin-isolated feature tokens.
			iframe.setAttribute('allow', 'fullscreen');
			iframe.src = target.url;
			iframe.style.width = '100%';
			iframe.style.height = '100%';
			iframe.style.border = '0';
			iframe.style.display = 'block';
			iframe.style.background = '#000000';

			let settled = false;
			const finish = (port: MessagePort | null, crossOriginIsolated = false): void => {
				if (settled) return;
				settled = true;
				window.clearTimeout(timer);
				window.removeEventListener('message', onHello);
				if (!port || this.destroyed || sequence !== this.generation) {
					port?.close();
					this.unmountIframe(iframe, screenContainer);
					resolve(null);
					return;
				}
				resolve({ iframe, port, crossOriginIsolated });
			};

			const onHello = (event: MessageEvent): void => {
				if (event.origin !== target.origin || event.source !== iframe.contentWindow) return;
				if (!isHelloHandshakeMsg(event.data)) return;
				const data = event.data;

				const channel = new MessageChannel();
				const attachMsg: VibeDosHandshakeMsg = {
					type: 'attach',
					protocol: VIBEDOS_HOST_PROTOCOL,
				};
				try {
					iframe.contentWindow?.postMessage(attachMsg, target.origin, [channel.port2]);
				} catch {
					channel.port1.close();
					channel.port2.close();
					finish(null);
					return;
				}
				finish(channel.port1, Boolean(data.crossOriginIsolated));
			};

			const timer = window.setTimeout(() => {
				finish(null);
			}, RUNNER_HANDSHAKE_TIMEOUT_MS);

			iframe.addEventListener('error', () => finish(null), { once: true });
			window.addEventListener('message', onHello);
			screenContainer.style.width = '100%';
			screenContainer.style.height = '100%';
			screenContainer.style.transform = '';
			screenContainer.appendChild(iframe);
		});
	}

	private teardownRunner(): void {
		this.guestMicDemanded = false;
		this.micCapture.stop();
		this.audioPlayer.clearQueue();
		this.uninstallParentKeyboardBridge();
		this.cancelPendingMouseMove();
		this.lastMouseX = null;
		this.lastMouseY = null;
		this.lastMouseButtons = 0;
		this.uninstallSeamlessResizeListener();
		this.lastSentGuestResize = null;
		this.seamlessFrameInFlight = false;
		this.seamlessFrameRequestedAt = 0;
		this.pendingRegsRequests.resolveAll(null);
		this.pendingSaveStateRequests.rejectAll('vibeDOS session closed before saveState completed.');
		this.pendingRestoreStateRequests.rejectAll('vibeDOS session closed before restoreState completed.');
		this.pendingDiskInfoRequests.resolveAll(null);
		this.pendingDiskReadRequests.rejectAll('vibeDOS session closed before live disk read completed.');
		this.pendingDiskWriteRequests.rejectAll('vibeDOS session closed before live disk write completed.');

		if (this.port) {
			this.postToRunner({ type: 'stop' });
			this.port.onmessage = null;
			try {
				this.port.close();
			} catch {
				// Ignore close errors.
			}
			this.port = null;
		}
		if (this.iframe) {
			this.unmountIframe(this.iframe, this.screenContainer);
			this.iframe = null;
		}
		this.crossOrigin = false;
		if (this.pointerLocked) {
			this.pointerLocked = false;
			this.callbacks.onPointerLockChange?.(false);
		}
		if (this.gpuInfo !== null) {
			this.gpuInfo = null;
			this.emitGpuInfo();
		}
	}

	private releaseParentModifiers(): void {
		this.pendingBareMeta = null;
		const codes = this.parentKeyTracker.releaseAll();
		if (codes.length > 0 && this.port && !this.destroyed) {
			this.postToRunner({ type: 'scancodes', codes });
		}
	}

	private uninstallParentKeyboardBridge(): void {
		this.releaseParentModifiers();
		this.parentKeyCleanup?.();
		this.parentKeyCleanup = null;
	}

	private installParentKeyboardBridge(): void {
		this.uninstallParentKeyboardBridge();

		const shouldForwardParentKey = (event: KeyboardEvent): boolean => {
			if (this.destroyed || !this.port) return false;
			if (!this.focused || !this.keyboardEnabled || !this.running || this.paused) return false;
			// When the iframe itself has focus, vibeDosHost.ts handles keydown/keyup directly.
			if (this.iframe && document.activeElement === this.iframe) return false;
			if (isEditableOrMenuTarget(event.target) || isEditableOrMenuTarget(document.activeElement)) {
				return false;
			}
			return true;
		};

		const hostKey = this.config.hostKey || 'ControlRight';
		const onKeyDown = (event: KeyboardEvent): void => {
			if (!shouldForwardParentKey(event)) return;
			this.audioPlayer.unlock();
			if (isCtrlAltDelChord(event)) {
				this.pendingBareMeta = null;
				event.preventDefault();
				event.stopPropagation();
				if (!event.repeat) {
					void this.sendCtrlAltDel();
				}
				return;
			}
			if (event.code === 'MetaLeft' || event.code === 'MetaRight') {
				if (!event.ctrlKey && !event.altKey && !event.shiftKey) {
					if (!event.repeat) {
						this.pendingBareMeta = event.code;
					}
					event.preventDefault();
					event.stopPropagation();
					return;
				}
				this.pendingBareMeta = null;
			}
			const shortcutCodes = resolveGuestShortcutScancodes(event);
			if (shortcutCodes !== null) {
				this.pendingBareMeta = null;
				event.preventDefault();
				event.stopPropagation();
				if (!event.repeat) {
					const released = this.parentKeyTracker.releaseAll();
					const codes = released.length > 0 ? [...released, ...shortcutCodes] : shortcutCodes;
					this.postToRunner({ type: 'scancodes', codes });
				}
				return;
			}
			if (event.metaKey) {
				this.pendingBareMeta = null;
			}
			const res = this.parentKeyTracker.handleKeyDown(event, { hostKey });
			if (res.handled) {
				event.preventDefault();
				event.stopPropagation();
			}
			if (res.codes.length > 0) {
				this.postToRunner({ type: 'scancodes', codes: res.codes });
			}
		};

		const onKeyUp = (event: KeyboardEvent): void => {
			const active = shouldForwardParentKey(event);
			if (active && isCtrlAltDelChord(event)) {
				event.preventDefault();
				event.stopPropagation();
				return;
			}
			if (event.code === 'MetaLeft' || event.code === 'MetaRight') {
				const matchedBare = this.pendingBareMeta === event.code;
				this.pendingBareMeta = null;
				if (matchedBare && active) {
					event.preventDefault();
					event.stopPropagation();
					const codes = event.code === 'MetaLeft' ? [0xe0, 0x5b, 0xe0, 0xdb] : [0xe0, 0x5c, 0xe0, 0xdc];
					this.postToRunner({ type: 'scancodes', codes });
					return;
				}
			}
			if (active && resolveGuestShortcutScancodes(event) !== null) {
				event.preventDefault();
				event.stopPropagation();
				return;
			}
			const res = this.parentKeyTracker.handleKeyUp(event, active, { hostKey });
			if (res.handled) {
				event.preventDefault();
				event.stopPropagation();
			}
			if (res.codes.length > 0 && this.port && !this.destroyed && !this.paused) {
				this.postToRunner({ type: 'scancodes', codes: res.codes });
			}
		};

		const onWindowBlur = (): void => {
			this.releaseParentModifiers();
		};

		window.addEventListener('keydown', onKeyDown, true);
		window.addEventListener('keyup', onKeyUp, true);
		window.addEventListener('blur', onWindowBlur);

		this.parentKeyCleanup = () => {
			window.removeEventListener('keydown', onKeyDown, true);
			window.removeEventListener('keyup', onKeyUp, true);
			window.removeEventListener('blur', onWindowBlur);
		};
	}

	private async handleRunnerDiskReadChunk(
		chunkIndex: number,
		prefetch: number[],
		sequence: number
	): Promise<void> {
		const stream = this.hdaStream;
		if (!stream || !this.port) return;
		const trace = this.bootTrace;

		try {
			const signal = this.loadAbort?.signal;
			const traceRead = (index: number, ahead: boolean, read: Promise<Uint8Array>): void => {
				if (!trace) return;
				const start = trace.now();
				const before = stream.describeChunk(index);
				if (before) trace.touchPacks(before.packs, ahead);
				void read
					.then(() => {
						// a read that came before the extent map loaded found none of its packs in memory
						const after = before ?? stream.describeChunk(index);
						if (!before && after) trace.touchPacks(after.packs, ahead);
						const packs = after?.packs ?? [];
						trace.addDemand({ chunk: index, start, end: trace.now(), fetchedPacks: before?.missing ?? packs, packs, ahead });
					})
					.catch(() => {});
			};
			const primaryPromise = stream.fetchChunk(chunkIndex, signal);
			traceRead(chunkIndex, false, primaryPromise);
			// VEXT disks already perform LBA pack read-ahead inside fetchChunkInternal; fanning
			// out linear chunk prefetches at PRIORITY_BLOCKING saturates Brotli decode and aborts
			// pack read-ahead during random PE/NTFS reads.
			if (!stream.isVext) {
				for (const nextIdx of prefetch) {
					if (nextIdx < 0 || nextIdx >= stream.totalChunks) continue;
					const ahead = stream.fetchChunk(nextIdx, signal);
					traceRead(nextIdx, true, ahead);
					void ahead
						.then((prefetched) => {
							if (this.destroyed || sequence !== this.generation || !this.port) return;
							const prefetchCopy = new Uint8Array(prefetched.byteLength);
							prefetchCopy.set(prefetched);
							this.postToRunner(
								{ type: 'disk-chunk-prefetch', chunkIndex: nextIdx, data: prefetchCopy },
								[prefetchCopy.buffer]
							);
						})
						.catch(() => {
							// Ignore speculative prefetch failures.
						});
				}
			}

			const bytes = await primaryPromise;
			if (this.destroyed || sequence !== this.generation || !this.port) return;

			const copy = new Uint8Array(bytes.byteLength);
			copy.set(bytes);
			this.postToRunner(
				{ type: 'disk-chunk-response', chunkIndex, ok: true, data: copy },
				[copy.buffer]
			);

			this.diskReads++;
			this.callbacks.onDiskActivity?.('hd', 'read');
		} catch {
			if (!this.destroyed && sequence === this.generation && this.port) {
				this.postToRunner({ type: 'disk-chunk-response', chunkIndex, ok: false });
			}
		}
	}

	private readonly runnerMessageHandlers: RunnerMessageHandlerMap = {
		ready: (msg, sequence) => {
			this.bootTrace?.mark('ready');
			this.assetPrefetch?.firstFrame();
			this.running = true;
			this.paused = false;
			this.seamlessFrameInFlight = false;
			this.seamlessFrameRequestedAt = 0;
			if (msg.gpuInfo) {
				this.gpuInfo = { ...msg.gpuInfo };
				this.shaderMode = msg.gpuInfo.shaderMode;
				this.emitGpuInfo();
			}
			if (typeof msg.mode === 'number') {
				this.nativeMode = msg.mode;
			}
			if (msg.width > 0 && msg.height > 0) {
				this.nativeWidth = msg.width;
				this.nativeHeight = msg.height;
				this.callbacks.onScreenSize?.(msg.width, msg.height, this.isNativeGraphical());
			}
			if (this.seamlessEnabled) {
				const hostSize = this.getHostSeamlessDesktopSize();
				this.postToRunner({
					type: 'set-seamless',
					enabled: true,
					hostWidth: hostSize.width,
					hostHeight: hostSize.height,
				});
			}
			this.flushPendingGuestResize(true);
			vibeBoxStore.setState(this.vmId, 'running');
			this.callbacks.onReady?.();
			if (!this.allowSplashHoldForCurrentBoot) {
				this.splashHoldKind = null;
				this.splashReleaseListener?.('desktop');
			}
			if (this.focused && this.iframe && !isEditableOrMenuTarget(document.activeElement)) {
				this.iframe.focus({ preventScroll: true });
				this.postToRunner({ type: 'focus' });
			}
			window.setTimeout(() => {
				if (sequence === this.generation && !this.destroyed && this.port) {
					this.capturePreview();
				}
			}, 1200);
		},

		'gpu-info': (msg) => {
			this.gpuInfo = { ...msg.gpuInfo };
			this.shaderMode = msg.gpuInfo.shaderMode;
			this.emitGpuInfo();
		},

		'screen-size': (msg) => {
			if (msg.width > 0 && msg.height > 0) {
				const explicitMode =
					'mode' in msg && typeof (msg as Record<string, unknown>).mode === 'number'
						? ((msg as Record<string, unknown>).mode as number)
						: undefined;
				const prevWasText =
					this.nativeMode === 0x03 || this.nativeMode === 0x02 || this.nativeMode === 0x07;
				this.nativeWidth = msg.width;
				this.nativeHeight = msg.height;
				if (typeof explicitMode === 'number') {
					this.nativeMode = explicitMode;
				} else if (msg.width === 720 && msg.height === 400) {
					this.nativeMode = 0x03;
				} else if (!msg.isGraphical) {
					this.nativeMode = 0x03;
				} else if (!(prevWasText && msg.width === 640 && msg.height === 400)) {
					this.nativeMode = 0x13;
				}
				this.callbacks.onScreenSize?.(msg.width, msg.height, this.isNativeGraphical());
			}
		},

		telemetry: (msg) => {
			this.instructionCount = msg.instructionCount;
			this.cpuUserMicros = msg.userMicros;
			this.cpuSystemMicros = msg.sysMicros;
			if (typeof msg.threadCount === 'number' && msg.threadCount > 0) {
				this.threadCount = msg.threadCount;
			}
			if (typeof msg.frameSeq === 'number') this.guestFrameSeq = msg.frameSeq;
			if (msg.net) this.netStats = msg.net;
		},

		'boot-progress': (msg) => {
			if (this.bootTelemetryEnabled) {
				this.bootProgressListener?.({
					stage: msg.stage,
					moduleName: msg.moduleName,
					percent: msg.percent,
				});
			}
		},

		'splash-release': (msg) => {
			this.splashHoldKind = null;
			this.splashReleaseListener?.(msg.reason);
		},

		'disk-read-chunk': (msg, sequence) => {
			void this.handleRunnerDiskReadChunk(msg.chunkIndex, msg.prefetch ?? [], sequence);
		},

		'http-proxy-request': (msg, sequence) => {
			void this.handleRunnerHttpProxyRequest(msg, sequence);
		},

		regs: (msg) => {
			this.pendingRegsRequests.resolve(msg.requestId, msg.regs);
		},

		'capture-result': (msg) => {
			if (msg.dataUrl) {
				if (msg.kind === 'preview') {
					this.lastPreviewDataUrl = msg.dataUrl;
					vibeBoxStore.setPreview(this.vmId, msg.dataUrl);
				} else {
					this.lastScreenshotDataUrl = msg.dataUrl;
				}
			}
		},

		'save-state-result': (msg) => {
			if (msg.ok && msg.stateBytes) {
				this.pendingSaveStateRequests.resolve(msg.requestId, msg.stateBytes);
			} else {
				this.pendingSaveStateRequests.reject(
					msg.requestId,
					new Error(msg.error || 'Failed to save vibeDOS snapshot.')
				);
			}
		},

		'restore-state-result': (msg) => {
			if (msg.ok && msg.width && msg.height && msg.width > 0 && msg.height > 0) {
				this.nativeWidth = msg.width;
				this.nativeHeight = msg.height;
				this.nativeMode = msg.width === 720 && msg.height === 400 ? 0x03 : 0x13;
				this.callbacks.onScreenSize?.(msg.width, msg.height, this.isNativeGraphical());
				if (
					this.pendingGuestResize &&
					this.pendingGuestResize.width === msg.width &&
					this.pendingGuestResize.height === msg.height
				) {
					this.pendingGuestResize = null;
				}
			}
			if (msg.ok) {
				this.seamlessFrameInFlight = false;
				this.seamlessFrameRequestedAt = 0;
				this.lastSentGuestResize = null;
				this.flushPendingGuestResize(false);
			}
			if (msg.ok) {
				this.pendingRestoreStateRequests.resolve(msg.requestId, undefined);
			} else {
				this.pendingRestoreStateRequests.reject(
					msg.requestId,
					new Error(msg.error || 'Failed to restore vibeDOS snapshot.')
				);
			}
		},

		'vm-disk-info-result': (msg) => {
			if (msg.ok && typeof msg.size === 'number') {
				this.pendingDiskInfoRequests.resolve(msg.requestId, {
					size: msg.size,
					sectorSize: msg.sectorSize ?? 512,
					drive: msg.drive ?? 0x80,
					readOnly: Boolean(msg.readOnly),
				});
			} else {
				this.pendingDiskInfoRequests.resolve(msg.requestId, null);
			}
		},

		'vm-disk-read-result': (msg) => {
			if (msg.ok && msg.data) {
				this.pendingDiskReadRequests.resolve(msg.requestId, msg.data);
			} else {
				this.pendingDiskReadRequests.reject(
					msg.requestId,
					new Error(msg.error || 'Failed to read live VM disk.')
				);
			}
		},

		'vm-disk-write-result': (msg) => {
			if (msg.ok) {
				this.pendingDiskWriteRequests.resolve(msg.requestId, undefined);
			} else {
				this.pendingDiskWriteRequests.reject(
					msg.requestId,
					new Error(msg.error || 'Failed to write live VM disk.')
				);
			}
		},

		'pointer-lock': (msg) => {
			this.pointerLocked = msg.locked;
			this.callbacks.onPointerLockChange?.(msg.locked);
		},

		'mic-demand': (msg) => {
			this.guestMicDemanded = msg.active;
			this.syncMicCaptureState();
		},

		'audio-pcm': (msg) => {
			if (!this.audioMuted && !this.paused && !this.destroyed) {
				this.audioPlayer.enqueueBuffer(msg.pcm, msg.sampleRate, 'f32');
			}
		},

		'focus-request': () => {
			this.focused = true;
			this.keyboardEnabled = true;
			this.audioPlayer.unlock();
			this.postToRunner({ type: 'set-input', focused: true, keyboard: true });
			if (this.iframe && document.activeElement !== this.iframe && !isEditableOrMenuTarget(document.activeElement)) {
				this.iframe.focus({ preventScroll: true });
			}
			this.callbacks.onFocusRequest?.();
		},

		'guest-windows': (msg) => {
			this.guestWindowsListener?.(msg.era, msg.windows);
		},

		'host-launch-app': (_msg) => {
			// Guest-to-host app bouncing is disabled; guest executables run inside the VM.
		},

		'hwnd-sync': (msg) => {
			const ev = msg.event;
			if (ev && typeof ev.hwnd === 'number' && (ev.opcode === 1 || ev.opcode === 2)) {
				this.callbacks.onHwndSync?.(ev);
			}
		},

		'mouse-status': (msg) => {
			if (msg.absolute) {
				this.callbacks.onMouseIntegration?.(true);
			}
		},

		'mouse-cursor': () => {
			// Guest hardware cursor sprites are rendered directly inside vibedos-host.
		},

		'host-cursor': (msg) => {
			this.applyHostCursorToContainers(msg.cursor);
		},

		'seamless-frame': (msg) => {
			this.seamlessFrameInFlight = false;
			this.seamlessFrameRequestedAt = 0;
			if (msg.width > 0 && msg.height > 0 && msg.rgbaBuffer.byteLength >= msg.width * msg.height * 4) {
				this.latestSeamlessFrame = {
					width: msg.width,
					height: msg.height,
					rgba: new Uint8ClampedArray(msg.rgbaBuffer),
				};
			}
		},

		'seamless-pointer': (msg) => {
			this.onSeamlessPointerNorm?.(msg.normX, msg.normY);
		},

		state: (msg) => {
			if (typeof msg.instructionCount === 'number') {
				this.instructionCount = msg.instructionCount;
			}
			if (msg.state === 'terminated') {
				this.running = false;
				this.paused = false;
				vibeBoxStore.setState(this.vmId, 'powered-off');
				this.callbacks.onStopped?.();
			} else if (msg.state === 'paused') {
				this.running = false;
				this.paused = true;
				vibeBoxStore.setState(this.vmId, 'paused');
			} else if (msg.state === 'running') {
				this.running = true;
				this.paused = false;
				vibeBoxStore.setState(this.vmId, 'running');
			} else if (msg.state === 'stopped') {
				this.running = false;
				this.paused = false;
				vibeBoxStore.setState(this.vmId, 'powered-off');
			}
		},

		error: (msg) => {
			this.callbacks.onError?.(msg.message);
		},
	};

	private handleRunnerMessage(msg: RunnerToHostMsg, sequence: number): void {
		if (!msg || typeof msg !== 'object') return;
		const handler = this.runnerMessageHandlers[msg.type as RunnerMessageType] as
			| ((message: RunnerToHostMsg, seq: number) => void)
			| undefined;
		handler?.(msg, sequence);
	}

	async stop(): Promise<void> {
		this.teardownRunner();
		this.running = false;
		this.paused = false;
		vibeBoxStore.setState(this.vmId, 'powered-off');
	}

	async pause(): Promise<void> {
		if (!this.port || this.paused) return;
		this.paused = true;
		this.running = false;
		this.audioPlayer.clearQueue();
		this.syncMicCaptureState();
		this.postToRunner({ type: 'pause' });
		vibeBoxStore.setState(this.vmId, 'paused');
	}

	resume(): void {
		if (!this.port || this.destroyed) return;
		this.paused = false;
		this.running = true;
		this.audioPlayer.unlock();
		this.syncMicCaptureState();
		this.postToRunner({ type: 'resume' });
		vibeBoxStore.setState(this.vmId, 'running');
	}

	reset(): void {
		if (this.destroyed || !this.port) return;
		this.guestMicDemanded = false;
		this.audioPlayer.clearQueue();
		this.syncMicCaptureState();
		this.cancelPendingMouseMove();
		this.lastMouseX = null;
		this.lastMouseY = null;
		this.lastMouseButtons = 0;
		this.instructionCount = 0;
		this.paused = false;
		this.running = true;
		this.nativeWidth = 720;
		this.nativeHeight = 400;
		this.nativeMode = 0x03;
		this.latestSeamlessFrame = null;
		this.seamlessFrameInFlight = false;
		this.seamlessFrameRequestedAt = 0;
		this.lastSentGuestResize = null;
		this.postToRunner({ type: 'reset' });
		this.flushPendingGuestResize(true);
		vibeBoxStore.setState(this.vmId, 'running');
	}

	restart(): void {
		this.reset();
	}

	acpiShutdown(): void {
		this.teardownRunner();
		this.running = false;
		this.paused = false;
		vibeBoxStore.setState(this.vmId, 'powered-off');
		this.callbacks.onStopped?.();
	}

	focus(): void {
		this.keyboardEnabled = true;
		if (this.iframe) {
			this.focused = true;
			this.postToRunner({ type: 'set-input', focused: true, keyboard: true });
			this.iframe.focus({ preventScroll: true });
			this.postToRunner({ type: 'focus' });
			return;
		}
		this.screenContainer?.focus({ preventScroll: true });
	}

	async sendCtrlAltDel(): Promise<void> {
		if (!this.port || this.destroyed) return;
		this.flushPendingMouseMove();
		this.releaseParentModifiers();
		// Send real PS/2 Set 1 Ctrl+Alt+Del (with 0xE0 extended Delete) spaced across make/hold/break
		// so Windows NT/2000/XP/7+ registers the Secure Attention Sequence (SAS) and releases modifiers cleanly.
		await sendSpacedCtrlAltDel(async (codes) => {
			if (!this.port || this.destroyed) return;
			await this.sendScancodes(codes);
		});
		if (!this.destroyed && this.port) {
			const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
			const inModalDialog =
				typeof HTMLElement !== 'undefined' &&
				activeEl instanceof HTMLElement &&
				(Boolean(activeEl.closest('.vibebox-dialog')) ||
					Boolean(activeEl.closest('[role="dialog"]:not(.vo-window)')));
			if (!inModalDialog) {
				this.focus();
			}
		}
	}

	async sendCtrlAltBackspace(): Promise<void> {
		await this.sendScancodes([0x1d, 0x38, 0x0e, 0x8e, 0xb8, 0x9d]);
	}

	async sendScancodes(codes: number[]): Promise<void> {
		if (!this.port || codes.length === 0) return;
		this.flushPendingMouseMove();
		this.postToRunner({ type: 'send-scancodes', codes });
	}

	async sendText(text: string): Promise<void> {
		if (!this.port || !text) return;
		this.flushPendingMouseMove();
		this.postToRunner({ type: 'send-text', text });
	}

	private cancelPendingMouseMove(): void {
		if (this.pendingMouseHandle !== 0) {
			if (
				this.pendingMouseTimerKind === 'raf' &&
				typeof window !== 'undefined' &&
				typeof window.cancelAnimationFrame === 'function'
			) {
				window.cancelAnimationFrame(this.pendingMouseHandle);
			} else if (this.pendingMouseTimerKind === 'timeout') {
				clearTimeout(this.pendingMouseHandle);
			}
			this.pendingMouseHandle = 0;
			this.pendingMouseTimerKind = null;
		}
		this.pendingMouseMove = null;
	}

	private flushPendingMouseMove(): void {
		if (this.pendingMouseHandle !== 0) {
			if (
				this.pendingMouseTimerKind === 'raf' &&
				typeof window !== 'undefined' &&
				typeof window.cancelAnimationFrame === 'function'
			) {
				window.cancelAnimationFrame(this.pendingMouseHandle);
			} else if (this.pendingMouseTimerKind === 'timeout') {
				clearTimeout(this.pendingMouseHandle);
			}
			this.pendingMouseHandle = 0;
			this.pendingMouseTimerKind = null;
		}
		const pending = this.pendingMouseMove;
		this.pendingMouseMove = null;
		if (!pending || !this.port || this.destroyed) return;
		const changed =
			this.lastMouseX === null ||
			this.lastMouseY === null ||
			pending.x !== this.lastMouseX ||
			pending.y !== this.lastMouseY ||
			pending.buttons !== this.lastMouseButtons;
		if (!changed) return;
		this.postToRunner({
			type: 'send-mouse',
			x: pending.x,
			y: pending.y,
			buttons: pending.buttons,
		});
		this.lastMouseX = pending.x;
		this.lastMouseY = pending.y;
		this.lastMouseButtons = pending.buttons;
	}

	sendMouse(x: number, y: number, buttons: number): void {
		if (!this.port) return;
		const btn = buttons & 0x07;
		const btnChanged = btn !== this.lastMouseButtons;
		if (btnChanged) {
			// Drop any stale queued move so button-down/up edges apply immediately at (x, y).
			this.cancelPendingMouseMove();
			const moved =
				this.lastMouseX === null ||
				this.lastMouseY === null ||
				x !== this.lastMouseX ||
				y !== this.lastMouseY;
			if (moved) {
				// Move the guest cursor to (x, y) before asserting or releasing buttons so a direct click never drags.
				this.postToRunner({ type: 'send-mouse', x, y, buttons: this.lastMouseButtons });
				this.postToRunner({ type: 'send-mouse', x, y, buttons: btn });
			} else {
				this.postToRunner({ type: 'send-mouse', x, y, buttons: btn });
			}
			this.lastMouseX = x;
			this.lastMouseY = y;
			this.lastMouseButtons = btn;
			return;
		}
		const refX = this.pendingMouseMove ? this.pendingMouseMove.x : this.lastMouseX;
		const refY = this.pendingMouseMove ? this.pendingMouseMove.y : this.lastMouseY;
		if (refX === x && refY === y) return;
		// Coalesce high-frequency move-only events to max 1 per animation frame.
		this.pendingMouseMove = { x, y, buttons: btn };
		if (this.pendingMouseHandle === 0) {
			if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
				this.pendingMouseTimerKind = 'raf';
				this.pendingMouseHandle = window.requestAnimationFrame(() => {
					this.pendingMouseHandle = 0;
					this.pendingMouseTimerKind = null;
					this.flushPendingMouseMove();
				});
			} else {
				this.pendingMouseTimerKind = 'timeout';
				this.pendingMouseHandle = setTimeout(() => {
					this.pendingMouseHandle = 0;
					this.pendingMouseTimerKind = null;
					this.flushPendingMouseMove();
				}, 16) as unknown as number;
			}
		}
	}

	private isIframeFocusedInActiveWindow(): boolean {
		if (!this.iframe || document.activeElement !== this.iframe) return false;
		return typeof document.hasFocus !== 'function' || document.hasFocus();
	}

	setKeyboardEnabled(enabled: boolean): void {
		// Moving focus from the parent screen container into the vibedos-host iframe fires blur
		// on the container; keep guest keyboard active when the iframe itself holds focus.
		if (!enabled && this.isIframeFocusedInActiveWindow()) {
			return;
		}
		this.keyboardEnabled = enabled;
		if (!enabled) {
			this.releaseParentModifiers();
		}
		this.postToRunner({ type: 'set-input', keyboard: enabled });
	}

	setMouseEnabled(enabled: boolean): void {
		this.mouseEnabled = enabled;
		this.postToRunner({ type: 'set-input', mouse: enabled });
	}

	setMouseIntegration(enabled: boolean): void {
		this.mouseIntegration = enabled;
		this.postToRunner({ type: 'set-input', mouseIntegration: enabled });
		if (enabled && this.pointerLocked) {
			this.unlockMouse();
		}
	}

	lockMouse(): void {
		this.postToRunner({ type: 'lock-mouse' });
	}

	unlockMouse(): void {
		this.postToRunner({ type: 'unlock-mouse' });
	}

	isPointerLocked(): boolean {
		return this.pointerLocked;
	}

	setAudioMuted(muted: boolean): void {
		this.audioMuted = muted;
		this.audioPlayer.setMuted(muted);
		if (!muted) {
			this.audioPlayer.unlock();
		}
		if (this.port && !this.destroyed) {
			this.postToRunner({ type: 'audio-muted', muted });
		}
		this.syncMicCaptureState();
	}

	setCableConnected(connected: boolean): void {
		this.cableConnected = connected;
	}

	setFocused(focused: boolean): void {
		if (!focused && this.isIframeFocusedInActiveWindow()) {
			this.focused = true;
			return;
		}
		this.focused = focused;
		if (!focused) {
			this.releaseParentModifiers();
		}
		this.postToRunner({ type: 'set-input', focused });
		if (focused && this.iframe && !isEditableOrMenuTarget(document.activeElement)) {
			this.iframe.focus({ preventScroll: true });
			this.postToRunner({ type: 'focus' });
		}
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.postToRunner({ type: 'set-input', visible });
	}

	setScale(mode: 'fit' | 'fill' | 'fixed', scale?: number): void {
		this.scaleMode = mode;
		this.fixedScale = scale;
		this.postToRunner({ type: 'set-scale', mode, scale });
	}

	private getHostSeamlessDesktopSize(): { width: number; height: number } {
		const w = typeof window !== 'undefined' ? window.innerWidth : this.nativeWidth;
		const h = typeof window !== 'undefined' ? Math.max(200, window.innerHeight - 26) : this.nativeHeight;
		return {
			width: Math.max(320, Math.floor(w)),
			height: Math.max(200, Math.floor(h)),
		};
	}

	private flushPendingGuestResize(force = false, immediate = false): void {
		if (!this.pendingGuestResize || !this.port || this.destroyed) return;
		const isImmediate = immediate || Boolean(this.pendingGuestResize.immediate);
		if (
			!force &&
			!isImmediate &&
			this.lastSentGuestResize &&
			this.lastSentGuestResize.width === this.pendingGuestResize.width &&
			this.lastSentGuestResize.height === this.pendingGuestResize.height &&
			// a request the guest never reached (dropped while a previous mode-set was in
			// flight or before the driver was ready) must be sendable again
			this.nativeWidth === this.pendingGuestResize.width &&
			this.nativeHeight === this.pendingGuestResize.height
		) {
			return;
		}
		this.lastSentGuestResize = {
			width: this.pendingGuestResize.width,
			height: this.pendingGuestResize.height,
		};
		this.postToRunner({
			type: 'request-guest-resize',
			width: this.pendingGuestResize.width,
			height: this.pendingGuestResize.height,
			...(isImmediate ? { immediate: true } : {}),
		});
	}

	private uninstallSeamlessResizeListener(): void {
		if (this.seamlessResizeTimer) {
			window.cancelAnimationFrame(this.seamlessResizeTimer);
			this.seamlessResizeTimer = 0;
		}
		this.seamlessResizeCleanup?.();
		this.seamlessResizeCleanup = null;
	}

	private installSeamlessResizeListener(): void {
		this.uninstallSeamlessResizeListener();
		if (typeof window === 'undefined') return;
		const onResize = (): void => {
			if (!this.seamlessEnabled || this.destroyed) return;
			// one request per animation frame: the guest sees the new desktop size on the
			// next frame instead of after a 100 ms quiet period
			if (this.seamlessResizeTimer) return;
			this.seamlessResizeTimer = window.requestAnimationFrame(() => {
				this.seamlessResizeTimer = 0;
				if (!this.seamlessEnabled || this.destroyed) return;
				const hostSize = this.getHostSeamlessDesktopSize();
				this.postToRunner({
					type: 'set-seamless',
					enabled: true,
					hostWidth: hostSize.width,
					hostHeight: hostSize.height,
				});
				this.requestGuestResize(hostSize.width, hostSize.height);
			});
		};
		window.addEventListener('resize', onResize, { passive: true });
		this.seamlessResizeCleanup = () => {
			window.removeEventListener('resize', onResize);
		};
	}

	requestGuestResize(width: number, height: number, immediate?: boolean): void {
		const aligned = alignGuestDisplaySize(width, height);
		if (!aligned) return;
		this.pendingGuestResize = immediate ? { ...aligned, immediate: true } : aligned;
		this.flushPendingGuestResize(false, Boolean(immediate));
	}

	setSeamlessMode(enabled: boolean, onPointerNorm?: (normX: number, normY: number) => void): void {
		this.seamlessEnabled = Boolean(enabled);
		this.onSeamlessPointerNorm = enabled ? (onPointerNorm ?? null) : null;
		this.seamlessFrameInFlight = false;
		this.seamlessFrameRequestedAt = 0;
		if (!enabled) {
			this.latestSeamlessFrame = null;
			this.uninstallSeamlessResizeListener();
		}
		if (this.iframe) {
			this.iframe.style.background = enabled ? 'transparent' : '#000000';
			if (!enabled) {
				this.iframe.style.opacity = '';
			}
		}
		if (enabled) {
			const hostSize = this.getHostSeamlessDesktopSize();
			this.postToRunner({
				type: 'set-seamless',
				enabled: true,
				hostWidth: hostSize.width,
				hostHeight: hostSize.height,
			});
			this.requestGuestResize(hostSize.width, hostSize.height);
			this.installSeamlessResizeListener();
		} else {
			this.postToRunner({ type: 'set-seamless', enabled: false });
		}
	}

	getSeamlessDisplayGeometry(hostWidth?: number, hostHeight?: number): SeamlessDisplayGeometry {
		const fallback = this.getHostSeamlessDesktopSize();
		return computeSeamlessDisplayGeometry(
			hostWidth ?? fallback.width,
			hostHeight ?? fallback.height,
			this.nativeWidth,
			this.nativeHeight
		);
	}

	requestSeamlessFrame(): { width: number; height: number; rgba: Uint8ClampedArray } | null {
		if (this.seamlessFrameInFlight && performance.now() - this.seamlessFrameRequestedAt > 1000) {
			// Recover cleanly if a previous frame request was dropped during a worker reset or resize.
			this.seamlessFrameInFlight = false;
		}
		if (!this.seamlessFrameInFlight && this.port && !this.destroyed) {
			this.seamlessFrameInFlight = true;
			this.seamlessFrameRequestedAt = performance.now();
			this.postToRunner({ type: 'request-seamless-frame' });
		}
		return this.latestSeamlessFrame;
	}

	private isNativeGraphical(): boolean {
		return (
			this.nativeMode !== 0x03 &&
			this.nativeMode !== 0x02 &&
			this.nativeMode !== 0x07 &&
			!(this.nativeWidth === 720 && this.nativeHeight === 400)
		);
	}

	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		return {
			width: this.nativeWidth,
			height: this.nativeHeight,
			isGraphical: this.isNativeGraphical(),
		};
	}

	capturePreview(): string | null {
		if (this.port) {
			const requestId = this.reqIdCounter++;
			this.postToRunner({ type: 'capture', requestId, kind: 'preview' });
		}
		return this.lastPreviewDataUrl;
	}

	captureScreenshot(): string | null {
		if (this.port) {
			const requestId = this.reqIdCounter++;
			this.postToRunner({ type: 'capture', requestId, kind: 'screenshot' });
		}
		return this.lastScreenshotDataUrl ?? this.lastPreviewDataUrl;
	}

	saveState(): Promise<ArrayBuffer> {
		if (!this.port || this.destroyed) {
			return Promise.reject(new Error('vibeDOS session is not running.'));
		}
		const requestId = this.reqIdCounter++;
		const promise = this.pendingSaveStateRequests.register(requestId, 30_000, (entry) =>
			entry.reject(new Error('Timed out waiting for vibeDOS snapshot save.'))
		);
		this.postToRunner({ type: 'save-state', requestId });
		return promise;
	}

	async restoreState(buf: ArrayBuffer): Promise<void> {
		if (!this.port || this.destroyed) {
			throw new Error('vibeDOS session is not running.');
		}
		if (hasVds1Magic(buf)) {
			const meta = inspectVdsSnapshotHeader(buf);
			const vmRamMb = Math.max(16, Math.min(VIBEDOS_MAX_MEMORY_MB, this.config.memoryMb || 64));
			const vmCpuCount = Math.max(1, Math.min(32, Math.floor(this.config.cpuCount ?? 1)));
			const compat = checkSnapshotCompatibility(meta, vmRamMb, vmCpuCount);
			if (!compat.supported || !compat.compatible) {
				throw new Error(compat.reason ?? 'Snapshot is incompatible with current VM settings.');
			}
		}
		if (!this.port || this.destroyed) {
			throw new Error('vibeDOS session is not running.');
		}
		const requestId = this.reqIdCounter++;
		const promise = this.pendingRestoreStateRequests.register(requestId, 30_000, (entry) =>
			entry.reject(new Error('Timed out waiting for vibeDOS snapshot restore.'))
		);
		this.postToRunner({ type: 'restore-state', requestId, stateBytes: buf }, [buf]);
		await promise;
	}

	async attachSecondaryDisk(slot: VmStorageSlot | null): Promise<void> {
		if (!slot || slot.source === 'none') {
			delete this.config.storage.cdrom;
			this.postToRunner({ type: 'attach-hdb', hdbBytes: null });
			return;
		}
		this.config.storage.cdrom = { ...slot };
		const bytes = await loadDiskSlotBytes(slot, new AbortController().signal);
		if (!bytes || this.destroyed) return;
		const payload = toTransferableUint8Array(bytes);
		this.diskReads++;
		this.callbacks.onDiskActivity?.('cd', 'read');
		this.postToRunner({ type: 'attach-hdb', hdbBytes: payload }, [payload.buffer as ArrayBuffer]);
	}

	private async handleRunnerHttpProxyRequest(
		msg: Extract<RunnerToHostMsg, { type: 'http-proxy-request' }>,
		sequence: number
	): Promise<void> {
		try {
			const cleanHeaders: Record<string, string> = {};
			for (const [k, v] of Object.entries(msg.headers)) {
				const lower = k.toLowerCase();
				if (
					lower === 'host' ||
					lower === 'proxy-connection' ||
					lower === 'connection' ||
					lower === 'accept-encoding' ||
					lower === 'content-length'
				) {
					continue;
				}
				cleanHeaders[k] = v;
			}
			const bodyPayload: BodyInit | undefined =
				msg.body && msg.body.byteLength > 0 && msg.method !== 'GET' && msg.method !== 'HEAD'
					? (toTransferableUint8Array(msg.body) as unknown as BodyInit)
					: undefined;
			let resp: Response;
			if (isRelayAvailable()) {
				try {
					resp = await stompFetch(msg.url, {
						method: msg.method,
						headers: cleanHeaders,
						...(bodyPayload ? { body: bodyPayload } : {}),
					});
				} catch {
					resp = await fetch(msg.url, {
						method: msg.method,
						headers: cleanHeaders,
						redirect: 'follow',
						...(bodyPayload ? { body: bodyPayload } : {}),
					});
				}
			} else {
				resp = await fetch(msg.url, {
					method: msg.method,
					headers: cleanHeaders,
					redirect: 'follow',
					...(bodyPayload ? { body: bodyPayload } : {}),
				});
			}
			const respHeaders: Record<string, string> = {};
			resp.headers.forEach((value, key) => {
				respHeaders[key.toLowerCase()] = value;
			});
			const body =
				msg.method === 'HEAD'
					? new Uint8Array(0)
					: new Uint8Array(await resp.arrayBuffer());
			if (this.destroyed || sequence !== this.generation) return;
			this.callbacks.onNetActivity?.('rx');
			const transfer: Transferable[] = body.byteLength > 0 ? [body.buffer] : [];
			this.postToRunner(
				{
					type: 'http-proxy-response',
					requestId: msg.requestId,
					ok: true,
					status: resp.status,
					statusText: resp.statusText || 'OK',
					headers: respHeaders,
					body,
					...(resp.url ? { url: resp.url } : {}),
				},
				transfer
			);
		} catch (err) {
			if (this.destroyed || sequence !== this.generation) return;
			this.postToRunner({
				type: 'http-proxy-response',
				requestId: msg.requestId,
				ok: false,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	getStats(): VmSessionStats {
		return {
			running: this.running,
			paused: this.paused,
			startedAt: this.startedAt,
			uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
			memoryMb: this.config.memoryMb,
			cpuCount: Math.max(1, Math.min(32, Math.floor(this.config.cpuCount ?? 1))),
			engine: this.engine,
			net: { txPackets: 0, rxPackets: 0, txBytes: 0, rxBytes: 0 },
			diskReads: this.diskReads,
			diskWrites: this.diskWrites,
		};
	}

	private registerProcess(): void {
		this.unregisterProcess();
		this.cpuUserMicros = 0;
		this.cpuSystemMicros = 0;
		this.hostPid = registerHostProcess({
			comm: 'vibedos',
			cmdline: this.processMeta?.cmdline?.length
				? [...this.processMeta.cmdline]
				: ['vibedos', '--vm', this.config.name],
			execPath: this.processMeta?.execPath ?? '/bin/vibedos',
			cwd: this.processMeta?.cwd,
			runtime: 'js',
			startTime: this.startedAt ?? Date.now(),
			getTelemetry: () => this.sampleProcessTelemetry(),
			onSignal: (signal) => this.handleHostSignal(signal),
		});
	}

	private unregisterProcess(): void {
		if (this.hostPid !== null) {
			unregisterHostProcess(this.hostPid);
			this.hostPid = null;
		}
	}

	private sampleProcessTelemetry(): HostProcessTelemetry {
		const conventionalBytes = 1088 * 1024;
		const framebufferBytes = this.nativeWidth * this.nativeHeight * 4;
		const rssBytes = conventionalBytes + framebufferBytes + this.totalDiskBytes;
		const active = !this.destroyed && this.running && !this.paused;

		return {
			state: active ? 'R' : this.paused ? 'T' : 'S',
			rssBytes,
			vsizeBytes: rssBytes + 4 * 1024 * 1024,
			userMicros: this.cpuUserMicros,
			systemMicros: this.cpuSystemMicros,
			threadCount: this.port ? this.threadCount : 1,
		};
	}

	private handleHostSignal(signal: string): boolean {
		if (
			signal === 'SIGTERM' ||
			signal === 'SIGKILL' ||
			signal === 'SIGINT' ||
			signal === 'SIGHUP'
		) {
			this.callbacks.onKilled?.();
			void this.destroy();
			return true;
		}
		if (signal === 'SIGSTOP') {
			void this.pause();
			return true;
		}
		if (signal === 'SIGCONT') {
			this.resume();
			return true;
		}
		return false;
	}

	async destroy(): Promise<void> {
		if (this.destroyed) return;
		this.destroyed = true;
		this.generation++;
		this.running = false;
		this.paused = false;
		this.loadAbort?.abort();
		this.loadAbort = null;
		this.assetPrefetch?.abort();
		this.assetPrefetch = null;
		this.teardownRunner();
		this.audioPlayer.dispose();
		this.hdaStream = null;
		this.gpuInfoListeners.clear();
		this.unregisterProcess();
		const wasActive = activeVmSessions.get(this.vmId) === this;
		if (wasActive) {
			activeVmSessions.delete(this.vmId);
			vibeBoxStore.setState(this.vmId, 'powered-off');
		}
	}
}
