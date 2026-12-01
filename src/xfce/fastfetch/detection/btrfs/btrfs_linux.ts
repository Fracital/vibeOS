// fastfetch 2.71.0 src/detection/btrfs/btrfs.h and btrfs_linux.c. The Guest
// has no openat: each openat (dfd, NAME, O_DIRECTORY) is the directory's full
// path, checked with stat (O_DIRECTORY fails unless it is a directory) or read
// with readDir where the C code goes on to fdopendir; the relative reads and
// faccessat are full-path reads and access.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendS, ffStrbufToUInt, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffAppendFileBuffer, ffOpenDir, ffReadFileBuffer, F_OK, S_ISDIR } from '../../common/impl/io_unix';

export interface FFBtrfsDiskUsage { total: bigint; used: bigint; type: string | null; profile: string | null; copies: number }
export interface FFBtrfsResult {
	name: FFstrbuf; uuid: FFstrbuf; devices: FFstrbuf; features: FFstrbuf;
	generation: number; nodeSize: number; sectorSize: number;
	totalSize: bigint; globalReservationUsed: bigint; globalReservationTotal: bigint;
	allocation: [FFBtrfsDiskUsage, FFBtrfsDiskUsage, FFBtrfsDiskUsage];
}

const uuidLen = '00000000-0000-0000-0000-000000000000'.length;

async function isDir(ff: FF, path: string): Promise<boolean> {
	const st = await ff.guest.stat(path);
	return st !== null && S_ISDIR(st.mode);
}

async function enumerateDevices(ff: FF, item: FFBtrfsResult, dir: string, buffer: FFstrbuf): Promise<string | null> {
	const entries = await ffOpenDir(ff, dir + '/devices');
	if (entries === null) return 'openat("/sys/fs/btrfs/UUID/devices") == -1';
	for (const entry of entries) {
		if (entry.name[0] === '.') continue;
		if (item.devices.length) ffStrbufAppendC(item.devices, ',');
		ffStrbufAppendS(item.devices, entry.name);
		if (await ffReadFileBuffer(ff, dir + '/devices/' + entry.name + '/size', buffer)) {
			item.totalSize = BigInt.asUintN(64, item.totalSize + BigInt.asUintN(64, ffStrbufToUInt(buffer, 0) * 512n));
		}
	}
	return null;
}

async function enumerateFeatures(ff: FF, item: FFBtrfsResult, dir: string): Promise<string | null> {
	const entries = await ffOpenDir(ff, dir + '/features');
	if (entries === null) return 'openat("/sys/fs/btrfs/UUID/features") == -1';
	for (const entry of entries) {
		if (entry.name[0] === '.') continue;
		if (item.features.length) ffStrbufAppendC(item.features, ',');
		ffStrbufAppendS(item.features, entry.name);
	}
	return null;
}

const PROFILES: readonly [string, number][] = [
	['single', 1], ['dup', 2], ['raid0', 1], ['raid1', 2], ['raid10', 2], ['raid1c3', 3], ['raid1c4', 4],
	['raid5', 1], // (n-1)/n
	['raid6', 1], // (n-2)/n
];

async function detectAllocation(ff: FF, item: FFBtrfsResult, dir: string, buffer: FFstrbuf): Promise<string | null> {
	const sub = dir + '/allocation';
	if (!(await isDir(ff, sub))) return 'openat("/sys/fs/btrfs/UUID/allocation") == -1';

	if (await ffReadFileBuffer(ff, sub + '/global_rsv_size', buffer)) item.globalReservationTotal = ffStrbufToUInt(buffer, 0);
	else return 'ffReadFileBuffer("/sys/fs/btrfs/UUID/allocation/global_rsv_size") == nullptr';

	// global_rsv_reserved is already the used part of the reservation, global_rsv_size its total
	if (await ffReadFileBuffer(ff, sub + '/global_rsv_reserved', buffer)) item.globalReservationUsed = ffStrbufToUInt(buffer, 0);

	const types = ['data', 'metadata', 'system'];
	for (let index = 0; index < 3; index++) {
		const type = types[index];
		const a = item.allocation[index];
		a.type = type;
		if (await ffReadFileBuffer(ff, sub + '/' + type + '/total_bytes', buffer)) a.total = ffStrbufToUInt(buffer, 0);
		if (await ffReadFileBuffer(ff, sub + '/' + type + '/bytes_used', buffer)) a.used = ffStrbufToUInt(buffer, 0);
		let found = false;
		for (const [profile, copies] of PROFILES) {
			if (await ff.guest.access(sub + '/' + type + '/' + profile + '/', F_OK)) { a.profile = profile; a.copies = copies; found = true; break; }
		}
		if (!found) { a.profile = 'unknown'; a.copies = 1; }
	}
	return null;
}

export async function ffDetectBtrfs(ff: FF, result: FFBtrfsResult[]): Promise<string | null> {
	const entries = await ffOpenDir(ff, '/sys/fs/btrfs/');
	if (entries === null) return 'opendir("/sys/fs/btrfs") == nullptr';
	const buffer = new FFstrbuf();
	for (const entry of entries) {
		if (entry.name[0] === '.') continue;
		if (entry.name.length !== uuidLen) continue;
		const empty = (): FFBtrfsDiskUsage => ({ total: 0n, used: 0n, type: null, profile: null, copies: 0 });
		const item: FFBtrfsResult = {
			uuid: new FFstrbuf(entry.name.slice(0, uuidLen)), name: new FFstrbuf(), devices: new FFstrbuf(), features: new FFstrbuf(),
			generation: 0, nodeSize: 0, sectorSize: 0, totalSize: 0n, globalReservationUsed: 0n, globalReservationTotal: 0n,
			allocation: [empty(), empty(), empty()],
		};
		result.push(item);

		const dir = '/sys/fs/btrfs/' + entry.name;
		if (!(await isDir(ff, dir))) continue;

		if (await ffAppendFileBuffer(ff, dir + '/label', item.name)) ffStrbufTrimRightSpace(item.name);
		await enumerateDevices(ff, item, dir, buffer);
		await enumerateFeatures(ff, item, dir);
		if (await ffReadFileBuffer(ff, dir + '/generation', buffer)) item.generation = Number(BigInt.asUintN(32, ffStrbufToUInt(buffer, 0)));
		if (await ffReadFileBuffer(ff, dir + '/nodesize', buffer)) item.nodeSize = Number(BigInt.asUintN(32, ffStrbufToUInt(buffer, 0)));
		if (await ffReadFileBuffer(ff, dir + '/sectorsize', buffer)) item.sectorSize = Number(BigInt.asUintN(32, ffStrbufToUInt(buffer, 0)));
		await detectAllocation(ff, item, dir, buffer);
	}
	return null;
}
