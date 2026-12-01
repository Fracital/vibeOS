// fastfetch 2.71.0 src/detection/memory/memory.h and memory_linux.c.
// uint64_t arithmetic is BigInt, wrapped to 64 bits where C wraps.
import type { FF } from '../../common/ff';
import { ffReadFileData } from '../../common/impl/io_unix';
import { strtoull } from '../../common/libc';

export interface FFMemoryResult { bytesUsed: bigint; bytesTotal: bigint }

export const PROC_FILE_BUFFSIZ = 32 * 1024;
const u64 = (v: bigint): bigint => BigInt.asUintN(64, v);

export async function ffDetectMemory(ff: FF, ram: FFMemoryResult): Promise<string | null> {
	let buf = await ffReadFileData(ff, '/proc/meminfo', PROC_FILE_BUFFSIZ - 1);
	if (buf === null) return 'ffReadFileData("/proc/meminfo", ARRAY_SIZE(buf)-1, buf)';

	let memTotal = 0n, memAvailable = 0n, shmem = 0n, memFree = 0n, buffers = 0n, cached = 0n, sReclaimable = 0n;
	// memmem over the bytes read, then strtoull from the end of the label
	const field = (label: string): bigint | null => {
		const token = buf!.indexOf(label);
		return token < 0 ? null : strtoull(buf!, token + label.length, 10)[0];
	};
	let v: bigint | null;
	if ((v = field('MemTotal:')) !== null) memTotal = v;
	else return 'MemTotal not found in /proc/meminfo';
	if ((v = field('MemAvailable:')) !== null) memAvailable = v;

	if (memAvailable === 0n || memAvailable >= memTotal) {
		if ((v = field('MemFree:')) !== null) memFree = v;
		if ((v = field('Buffers:')) !== null) buffers = v;
		if ((v = field('Cached:')) !== null) cached = v;
		if ((v = field('Shmem:')) !== null) shmem = v;
		if ((v = field('SReclaimable:')) !== null) sReclaimable = v;
		memAvailable = u64(memFree + buffers + cached + sReclaimable - shmem);
	}

	ram.bytesTotal = u64(memTotal * 1024n);
	ram.bytesUsed = u64((memTotal - memAvailable) * 1024n);

	let arcSize = 0n;
	buf = await ffReadFileData(ff, '/proc/spl/kstat/zfs/arcstats', PROC_FILE_BUFFSIZ - 1);
	if (buf !== null && buf.length > 0) {
		const nl = buf.indexOf('\n');
		if (nl >= 0) {
			const p = nl + 1;
			const pData = buf.indexOf('data\n', p);
			if (pData >= 0) {
				const dataOffset = pData - p;
				const q = p + dataOffset + 'data\n'.length;
				let token = buf.indexOf('\nsize ', q);
				if (token >= 0) {
					// the value column starts DATAOFFSET bytes into the line, as the header's "data" does
					arcSize = strtoull(buf, token + 1 + dataOffset, 10)[0];
					if (arcSize > 0n) {
						let arcMin = 0n;
						token = buf.indexOf('\nc_min ', q);
						if (token >= 0) {
							arcMin = strtoull(buf, token + 1 + dataOffset, 10)[0];
							if (arcSize > arcMin) {
								arcSize -= arcMin;
								if (ram.bytesUsed > arcSize) ram.bytesUsed -= arcSize;
							}
						}
					}
				}
			}
		}
	}
	return null;
}
