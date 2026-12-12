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
// rename, unlink, mkdir) bumps a generation counter kept for that object and
// records the paths it named in a short write log. A cached copy stays in use
// while no logged write since its generation names its path, its parents or its
// children; a write the log cannot place (a Windows spelling, a trimmed log)
// invalidates everything, as the bare counter did. Before the log, one log line
// written by an app dropped every cached file and listing, so an app reading a
// 16 MiB file in 64 KiB pieces while logging reloaded the whole file per read
// (4 GiB copied). All HLE file writes go through kernel.fs, so a process always
// sees its own writes.

import type { NtFsLike } from '../types';

// One mutation in the write log. `paths` holds lowercased, normalized posix paths, or null when
// a path could not be normalized (a Windows spelling, '..'), which then matches every path.
// `end` is the generation after the mutation finished, Infinity while it is in flight.
interface WriteLogEntry {
	end: number;
	paths: string[] | null;
	// rm and rename can change every path under the named one
	recursive: boolean;
}

export interface FsWriteState {
	gen: number;
	// recent mutations, oldest first; lets a cache keep entries an unrelated write did not touch
	log: WriteLogEntry[];
	// a reader that saw a generation below this one may have missed a trimmed entry
	floor: number;
}

const fsWriteStates = new WeakMap<object, FsWriteState>();

// mkdir is a mutation too: a cached listing or miss for the new directory goes stale without it
const WRITE_METHODS = ['writeFile', 'writeFileBytes', 'rm', 'rename', 'unlink', 'mkdir'] as const;
const RECURSIVE_METHODS = new Set<string>(['rm', 'rename']);
const MAX_LOG_ENTRIES = 128;

// lowercased posix path with no trailing slash, or null when the spelling is not a plain
// absolute posix path; case folds so a write under any spelling invalidates every spelling
export function normalizeLogPath(path: unknown): string | null {
	if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\\')) return null;
	const lower = path.toLowerCase();
	if (lower.includes('//') || lower.includes('/./') || lower.includes('/../') || lower.endsWith('/.') || lower.endsWith('/..')) return null;
	return lower.length > 1 && lower.endsWith('/') ? lower.slice(0, -1) : lower;
}

// a mutation of `written` can change what `cached` returns: the same path, a path under it (its
// entries), or a path above it (a listing that holds it, a parent the write created)
export function pathsRelated(cached: string, written: string): boolean {
	if (cached === written || cached === '/' || written === '/') return true;
	return cached.startsWith(written + '/') || written.startsWith(cached + '/');
}

function trimLog(state: FsWriteState): void {
	while (state.log.length > MAX_LOG_ENTRIES) {
		const head = state.log[0];
		// an unfinished mutation stays; dropping it would lose its end generation
		if (head.end === Infinity) return;
		state.log.shift();
		if (head.end > state.floor) state.floor = head.end;
	}
}

// the mutations that finished after generation `sinceGen` or are still in flight, or null when
// the log cannot answer (trimmed past `sinceGen`, or an fs that could not be wrapped)
export function writesSince(state: FsWriteState, sinceGen: number): WriteLogEntry[] | null {
	if (Number.isNaN(state.gen) || Number.isNaN(sinceGen) || sinceGen < state.floor) return null;
	if (sinceGen === state.gen) return [];
	const out: WriteLogEntry[] = [];
	for (const e of state.log) if (e.end > sinceGen) out.push(e);
	return out;
}

// true when a mutation that may touch `posixPath` happened after generation `sinceGen`
export function changedSince(state: FsWriteState, sinceGen: number, posixPath: string): boolean {
	if (sinceGen === state.gen) return false;
	const entries = writesSince(state, sinceGen);
	if (entries === null) return true;
	const key = normalizeLogPath(posixPath);
	if (key === null) return entries.length > 0;
	for (const e of entries) {
		if (e.paths === null) return true;
		for (const p of e.paths) if (pathsRelated(key, p)) return true;
	}
	return false;
}

// Returns the write generation tracker for an fs object, wrapping its mutating
// methods the first time so every write bumps the counter and lands in the log.
export function fsWriteState(fs: NtFsLike): FsWriteState {
	const existing = fsWriteStates.get(fs);
	if (existing) return existing;
	const state: FsWriteState = { gen: 0, log: [], floor: 0 };
	fsWriteStates.set(fs, state);
	const target = fs as unknown as Record<string, unknown>;
	for (const name of WRITE_METHODS) {
		const orig = target[name];
		if (typeof orig !== 'function') continue;
		const pathArgs = name === 'rename' ? 2 : 1;
		try {
			target[name] = async (...args: unknown[]): Promise<unknown> => {
				const paths: string[] = [];
				let known = true;
				for (let i = 0; i < pathArgs; i++) {
					const p = normalizeLogPath(args[i]);
					if (p === null) known = false;
					else paths.push(p);
				}
				const entry: WriteLogEntry = { end: Infinity, paths: known ? paths : null, recursive: RECURSIVE_METHODS.has(name) };
				state.log.push(entry);
				state.gen++;
				try {
					return await (orig as (...a: unknown[]) => Promise<unknown>).apply(fs, args);
				} finally {
					state.gen++;
					entry.end = state.gen;
					trimLog(state);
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
			// a write to some other file leaves this copy current
			if (changedSince(this.state, hit.gen, posixPath)) {
				this.drop(posixPath);
				return null;
			}
			hit.gen = this.state.gen;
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
		// a write to this path that landed while the read was in flight makes this copy suspect
		if (!changedSince(this.state, gen, posixPath)) this.store(posixPath, bytes, this.state.gen);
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
