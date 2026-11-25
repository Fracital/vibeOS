// fastfetch 2.71.0 src/detection/memory/memory_linux.c
// ffDetectMemory. ZFS ARC path is not shipped by vibeOS; retained when present.
import type { Detection, Guest } from '../../guest';
export interface Memory { bytesTotal: number; bytesUsed: number }
export async function ffDetectMemory(guest: Guest): Promise<Detection<Memory>> {
	const buf = await guest.readText('/proc/meminfo');
	if (buf === undefined) return { error: 'ffReadFileData("/proc/meminfo", ARRAY_SIZE(buf)-1, buf)' };
	const value = (key: string) => {
		const offset = buf.indexOf(key + ':');
		return offset === -1 ? undefined : Number.parseInt(buf.slice(offset + key.length + 1), 10) || 0;
	};
	const memTotal = value('MemTotal');
	if (memTotal === undefined) return { error: 'MemTotal not found in /proc/meminfo' };
	let memAvailable = value('MemAvailable') ?? 0;
	if (memAvailable === 0 || memAvailable >= memTotal) {
		const memFree = value('MemFree') ?? 0, buffers = value('Buffers') ?? 0, cached = value('Cached') ?? 0;
		const shmem = value('Shmem') ?? 0, sReclaimable = value('SReclaimable') ?? 0;
		memAvailable = memFree + buffers + cached + sReclaimable - shmem;
	}
	const ram = { bytesTotal: memTotal * 1024, bytesUsed: (memTotal - memAvailable) * 1024 };
	const arc = await guest.readText('/proc/spl/kstat/zfs/arcstats');
	if (arc) {
		const lines = arc.split('\n').slice(2);
		const read = (name: string) => Number(lines.find(line => line.startsWith(name + ' '))?.trim().split(/\s+/)[2] ?? 0);
		const arcSize = read('size'), arcMin = read('c_min');
		if (arcSize > arcMin && ram.bytesUsed > arcSize - arcMin) ram.bytesUsed -= arcSize - arcMin;
	}
	return ram;
}
