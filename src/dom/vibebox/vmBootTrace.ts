// Boot and resume timeline for one vibeDOS session: phase marks, every guest
// disk read that reached the parent page, and the extent packs those reads
// touched. tooling/probe-vm-boot-waterfall.mjs reads it through
// window.__vibeboxBootTraces to report first frame and time to interactive,
// the pack prefetch hit rate, and to write the per-OS disk working-set manifests.
import { onVmAssetFetch } from './vmBootPrefetch';

export interface VmDiskDemand {
	chunk: number;
	// ms since the trace started
	start: number;
	end: number;
	// packs that had to come over the network (or from CacheStorage) for this read
	fetchedPacks: number[];
	// every pack the read touched; the ones not in fetchedPacks were already decoded in memory
	packs?: number[];
	// read-ahead hint from the worker rather than a read the guest waits on
	ahead: boolean;
}

export interface VmBootTraceJson {
	vmId: string;
	presetKey: string | null;
	mode: 'resume' | 'cold';
	timeOrigin: number;
	t0: number;
	marks: Record<string, number>;
	demands: VmDiskDemand[];
	packs: Array<{ id: number; first: number; ahead: boolean }>;
	extentMapUrl: string | null;
	packUrls: string[];
	fetches: VmTraceFetch[];
}

export interface VmTraceFetch {
	url: string;
	priority: number;
	start: number;
	end: number;
	bytes: number;
	source: 'network' | 'cache';
}

// a guest read slower than this waited on a download or a decode
export const BLOCKING_READ_MS = 50;

export class VmBootTrace {
	readonly vmId: string;
	readonly presetKey: string | null;
	readonly mode: 'resume' | 'cold';
	readonly t0 = performance.now();
	readonly marks: Record<string, number> = {};
	readonly demands: VmDiskDemand[] = [];
	extentMapUrl: string | null = null;
	packUrls: readonly string[] = [];
	readonly fetches: VmTraceFetch[] = [];
	private readonly packFirst = new Map<number, { first: number; ahead: boolean }>();

	constructor(vmId: string, presetKey: string | null, mode: 'resume' | 'cold') {
		this.vmId = vmId;
		this.presetKey = presetKey;
		this.mode = mode;
	}

	now(): number {
		return Math.round((performance.now() - this.t0) * 10) / 10;
	}

	mark(name: string): void {
		if (this.marks[name] === undefined) this.marks[name] = this.now();
	}

	// records the packs a read touched, in first-use order; a later demand read
	// upgrades a pack first seen through read-ahead
	touchPacks(packIds: readonly number[], ahead: boolean): void {
		const t = this.now();
		for (const id of packIds) {
			const seen = this.packFirst.get(id);
			if (!seen) this.packFirst.set(id, { first: t, ahead });
			else if (seen.ahead && !ahead) this.packFirst.set(id, { first: t, ahead: false });
		}
	}

	// a scheduler fetch, with times converted from performance.now() to trace time
	addFetch(f: { url: string; priority: number; start: number; end: number; bytes: number; source: 'network' | 'cache' }): void {
		const r = (t: number): number => Math.round((t - this.t0) * 10) / 10;
		this.fetches.push({ ...f, start: r(f.start), end: r(f.end) });
	}

	addDemand(demand: VmDiskDemand): void {
		this.demands.push(demand);
	}

	// end of the last guest read that blocked on the network: from then on the
	// guest runs from local data
	lastBlockingReadEnd(): number | null {
		let last: number | null = null;
		for (const d of this.demands) {
			if (d.ahead || d.end - d.start < BLOCKING_READ_MS) continue;
			if (last === null || d.end > last) last = d.end;
		}
		return last;
	}

	toJSON(): VmBootTraceJson {
		return {
			vmId: this.vmId,
			presetKey: this.presetKey,
			mode: this.mode,
			timeOrigin: performance.timeOrigin,
			t0: this.t0,
			marks: { ...this.marks },
			demands: this.demands.slice(),
			packs: [...this.packFirst.entries()]
				.map(([id, v]) => ({ id, first: v.first, ahead: v.ahead }))
				.sort((a, b) => a.first - b.first),
			extentMapUrl: this.extentMapUrl,
			packUrls: this.packUrls.slice(),
			fetches: this.fetches.slice(),
		};
	}
}

const MAX_KEPT_TRACES = 8;
let fetchHookInstalled = false;

export function createBootTrace(
	vmId: string,
	presetKey: string | null,
	mode: 'resume' | 'cold'
): VmBootTrace {
	const trace = new VmBootTrace(vmId, presetKey, mode);
	const host = globalThis as { __vibeboxBootTraces?: VmBootTrace[] };
	const list = (host.__vibeboxBootTraces ??= []);
	list.push(trace);
	// scheduler fetches go to the newest trace (one VM boots at a time); the probe reads their
	// start times to tell a guest read that found its pack already in flight from one that missed
	if (!fetchHookInstalled) {
		fetchHookInstalled = true;
		onVmAssetFetch((record) => list[list.length - 1]?.addFetch(record));
	}
	if (list.length > MAX_KEPT_TRACES) list.splice(0, list.length - MAX_KEPT_TRACES);
	return trace;
}
