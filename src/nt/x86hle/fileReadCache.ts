// Read cache for guest file handles (kernel32 ReadFile, _lread, _hread).
//
// NtKernel.NtReadFile and the _lread handler fetched the whole file from the VFS
// (exists() plus readFileBytes(), a full copy) on every call. Apps that read a
// file in small pieces paid that per call: the 2026-12-11 catalog profile
// (tooling/bench-hle-startup.mjs) measured 8.1 s of ReadFile in Inferno before
// its first window and 3.7 s of _lread/_hread in Pinball. This keeps one copy of
// each file's bytes and serves reads from it, synchronously when the copy is
// current, so the runner's sync HLE fast path can take ReadFile without a
// Promise per call.
//
// Freshness: every write through an fs object (writeFile, writeFileBytes, rm,
// rename, unlink) bumps a generation counter kept for that object, and a cached
// copy is used only while the generation it was read at is current. All HLE file
// writes go through kernel.fs, so a process always sees its own writes.

import type { NtFsLike } from '../types';

interface FsWriteState {
	gen: number;
}

const fsWriteStates = new WeakMap<object, FsWriteState>();

const WRITE_METHODS = ['writeFile', 'writeFileBytes', 'rm', 'rename', 'unlink'] as const;

// Returns the write generation tracker for an fs object, wrapping its mutating
// methods the first time so every write bumps the counter.
export function fsWriteState(fs: NtFsLike): FsWriteState {
	const existing = fsWriteStates.get(fs);
	if (existing) return existing;
	const state: FsWriteState = { gen: 0 };
	fsWriteStates.set(fs, state);
	const target = fs as unknown as Record<string, unknown>;
	for (const name of WRITE_METHODS) {
		const orig = target[name];
		if (typeof orig !== 'function') continue;
		try {
			target[name] = async (...args: unknown[]): Promise<unknown> => {
				state.gen++;
				try {
					return await (orig as (...a: unknown[]) => Promise<unknown>).apply(fs, args);
				} finally {
					state.gen++;
				}
			};
		} catch {
			// a frozen fs object cannot be wrapped; mark it so the cache never serves stale bytes
			state.gen = Number.NaN;
		}
	}
	return state;
}

interface CachedFile {
	bytes: Uint8Array;
	gen: number;
}

export interface CachedReadResult {
	data: Uint8Array;
	bytesRead: number;
}

// Total bytes kept across files; older entries are dropped first.
const MAX_CACHED_BYTES = 96 * 1024 * 1024;

export class GuestFileReadCache {
	private readonly files = new Map<string, CachedFile>();
	private totalBytes = 0;
	private readonly state: FsWriteState;
	private readonly fs: NtFsLike;

	constructor(fs: NtFsLike) {
		this.fs = fs;
		this.state = fsWriteState(fs);
	}

	private fresh(posixPath: string): CachedFile | null {
		const hit = this.files.get(posixPath);
		if (!hit) return null;
		if (hit.gen !== this.state.gen) {
			this.drop(posixPath);
			return null;
		}
		return hit;
	}

	private drop(posixPath: string): void {
		const hit = this.files.get(posixPath);
		if (!hit) return;
		this.totalBytes -= hit.bytes.byteLength;
		this.files.delete(posixPath);
	}

	private store(posixPath: string, bytes: Uint8Array, gen: number): void {
		if (Number.isNaN(gen) || bytes.byteLength > MAX_CACHED_BYTES) return;
		this.drop(posixPath);
		while (this.totalBytes + bytes.byteLength > MAX_CACHED_BYTES && this.files.size > 0) {
			const oldest = this.files.keys().next().value as string;
			this.drop(oldest);
		}
		this.files.set(posixPath, { bytes, gen });
		this.totalBytes += bytes.byteLength;
	}

	private slice(bytes: Uint8Array, position: number, length: number): CachedReadResult {
		const pos = Math.max(0, position);
		if (pos >= bytes.byteLength || length <= 0) return { data: new Uint8Array(0), bytesRead: 0 };
		const end = Math.min(bytes.byteLength, pos + length);
		const data = bytes.subarray(pos, end);
		return { data, bytesRead: data.byteLength };
	}

	// Synchronous read when a current copy is cached; null means the caller must
	// take the async path.
	tryReadSync(posixPath: string, position: number, length: number): CachedReadResult | null {
		const hit = this.fresh(posixPath);
		if (!hit) return null;
		return this.slice(hit.bytes, position, length);
	}

	// Read through the cache; null when the file does not exist or cannot be read.
	async read(posixPath: string, position: number, length: number): Promise<CachedReadResult | null> {
		const hit = this.fresh(posixPath);
		if (hit) return this.slice(hit.bytes, position, length);
		const gen = this.state.gen;
		let bytes: Uint8Array;
		try {
			bytes = await this.fs.readFileBytes(posixPath);
		} catch {
			return null;
		}
		// a write that landed while the read was in flight makes this copy suspect
		if (gen === this.state.gen) this.store(posixPath, bytes, gen);
		return this.slice(bytes, position, length);
	}

	invalidate(posixPath?: string): void {
		if (posixPath === undefined) {
			this.files.clear();
			this.totalBytes = 0;
			return;
		}
		this.drop(posixPath);
	}
}
