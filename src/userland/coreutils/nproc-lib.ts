// GNU coreutils 9.7, lib/nproc.c (LGPL-2.1-or-later).
// Copyright (C) 2009-2025 Free Software Foundation, Inc.
// Written by Glen Lenker and Bruno Haible.
// Linux affinity and sysconf branches are supplied by the guest kernel.
// Non-Linux platform branches and native allocation are not applicable.

export const NPROC_ALL = 0;
export const NPROC_CURRENT = 1;
export const NPROC_CURRENT_OVERRIDABLE = 2;
export const ULONG_MAX = (1n << 64n) - 1n;
export interface ProcessorCounts {
	affinity(): Promise<number>;
	online(): Promise<number>;
	configured(): Promise<number>;
}

async function num_processors_via_affinity_mask(counts: ProcessorCounts): Promise<bigint> {
	return BigInt(await counts.affinity());
}

async function num_processors_ignoring_omp(query: number, counts: ProcessorCounts): Promise<bigint> {
	if (query === NPROC_CURRENT) {
		const nprocs = await num_processors_via_affinity_mask(counts);
		if (nprocs > 0n) return nprocs;
		const online = BigInt(await counts.online());
		if (online > 0n) return online;
	} else {
		let nprocs = BigInt(await counts.configured());
		if (nprocs === 1n || nprocs === 2n) {
			const nprocs_current = await num_processors_via_affinity_mask(counts);
			if (nprocs_current > nprocs) nprocs = nprocs_current;
		}
		if (nprocs > 0n) return nprocs;
	}
	return 1n;
}

function parse_omp_threads(threads: string | undefined): bigint {
	if (threads === undefined) return 0n;
	const match = /^[\t\n\v\f\r ]*(\d+)[\t\n\v\f\r ]*(?:,.*)?$/s.exec(threads);
	if (!match) return 0n;
	const value = BigInt(match[1]);
	return value > ULONG_MAX ? ULONG_MAX : value;
}

export async function num_processors(query: number, counts: ProcessorCounts, env: Record<string, string>): Promise<bigint> {
	let omp_env_limit = ULONG_MAX;
	const min = (a: bigint, b: bigint) => a < b ? a : b;
	if (query === NPROC_CURRENT_OVERRIDABLE) {
		const omp_env_threads = parse_omp_threads(env.OMP_NUM_THREADS);
		omp_env_limit = parse_omp_threads(env.OMP_THREAD_LIMIT) || ULONG_MAX;
		if (omp_env_threads) return min(omp_env_threads, omp_env_limit);
		query = NPROC_CURRENT;
	}
	if (omp_env_limit === 1n) return 1n;
	const nprocs = await num_processors_ignoring_omp(query, counts);
	return min(nprocs, omp_env_limit);
}
