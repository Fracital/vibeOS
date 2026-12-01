// fastfetch 2.71.0 src/detection/diskio/diskio.h, diskio.c and diskio_linux.c.
// The two counter snapshots (ioCounters1, time1) are process statics. openat
// (dfd, "device", O_PATH | O_DIRECTORY) is a stat of the full path; the
// relative reads and faccessat are full-path reads and access.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendF, ffStrbufEqual, ffStrbufInitMove, ffStrbufSetS, ffStrbufStartsWith, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffAppendFileBuffer, ffOpenDir, ffReadFileData, F_OK, S_ISDIR } from '../../common/impl/io_unix';
import { ffTimeGetTick, ffTimeSleep } from '../../common/impl/time';
import { ffStrStartsWith } from '../../common/strutil';
import { cstr, isdigit, isspace, sprintf } from '../../common/libc';
import type { FFDiskIOOptions } from '../../modules/diskio/option';

export interface FFDiskIOResult { name: FFstrbuf; devPath: FFstrbuf; bytesRead: bigint; readCount: bigint; bytesWritten: bigint; writeCount: bigint }

const PROC_FILE_BUFFSIZ = 32 * 1024;

// one musl scanf %d / %u / %llu at S[I]: [value, next] or null without digits
export function scanDecimal(s: string, i: number): [bigint, number] | null {
	while (i < s.length && isspace(s[i])) i++;
	let neg = false;
	if (s[i] === '+' || s[i] === '-') { neg = s[i] === '-'; i++; }
	const start = i;
	let v = 0n;
	while (i < s.length && isdigit(s[i])) { v = v * 10n + BigInt(s.charCodeAt(i) - 48); i++; }
	if (i === start) return null;
	return [neg ? -v : v, i];
}

async function parseDiskIOCounters(ff: FF, dir: string, devName: string, result: FFDiskIOResult[], options: FFDiskIOOptions): Promise<string | null> {
	const devDir = dir + '/device';
	const st = await ff.guest.stat(devDir);
	if (st === null || !S_ISDIR(st.mode)) return 'virtual device';

	const name = new FFstrbuf();
	if (await ffAppendFileBuffer(ff, devDir + '/vendor', name)) {
		ffStrbufTrimRightSpace(name);
		if (name.length > 0) ffStrbufAppendC(name, ' ');
	}
	await ffAppendFileBuffer(ff, devDir + '/model', name);
	ffStrbufTrimRightSpace(name);
	if (name.length === 0) ffStrbufSetS(name, devName);
	else if (ffStrStartsWith(devName, 'nvme')) {
		// sscanf (devName, "nvme%dn%d")
		const a = devName.startsWith('nvme') ? scanDecimal(devName, 4) : null;
		const b = a && devName[a[1]] === 'n' ? scanDecimal(devName, a[1] + 1) : null;
		if (a && b) {
			const devid = Number(BigInt.asIntN(32, a[0])), nsid = Number(BigInt.asIntN(32, b[0]));
			let multiNs = nsid > 1;
			if (!multiNs) multiNs = await ff.guest.access(devDir + '/' + sprintf('nvme%dn2', devid).slice(0, 15), F_OK);
			// In Asahi Linux, there are multiple namespaces for the same NVMe drive.
			if (multiNs) ffStrbufAppendF(name, ' - %d', nsid);
		}
	}
	if (options.namePrefix.length && !ffStrbufStartsWith(name, options.namePrefix)) return 'ignored';

	// I/Os merges sectors ticks ...
	const data = await ffReadFileData(ff, dir + '/stat', PROC_FILE_BUFFSIZ - 1);
	if (data === null || data.length <= 0) return 'failed to read stat file';
	// sscanf (stat, "%llu%*u%llu%*u%llu%*u%llu%*u"): only the assigned fields count
	const sysBlockStat = cstr(data);
	const values: bigint[] = [];
	let pos = 0;
	for (let k = 0; k < 8; k++) {
		const r = scanDecimal(sysBlockStat, pos);
		if (!r) break;
		pos = r[1];
		if (k % 2 === 0) values.push(BigInt.asUintN(64, r[0]));
	}
	if (values.length <= 0) return 'invalid stat file format';
	// fields sscanf left unassigned keep the stack's indeterminate value; zero here
	const [nRead = 0n, sectorRead = 0n, nWritten = 0n, sectorWritten = 0n] = values;

	const device: FFDiskIOResult = { name: new FFstrbuf(), devPath: new FFstrbuf(), bytesRead: 0n, readCount: 0n, bytesWritten: 0n, writeCount: 0n };
	result.push(device);
	ffStrbufInitMove(device.name, name);
	device.devPath.chars = sprintf('/dev/%s', devName);
	device.bytesRead = BigInt.asUintN(64, sectorRead * 512n);
	device.bytesWritten = BigInt.asUintN(64, sectorWritten * 512n);
	device.readCount = nRead;
	device.writeCount = nWritten;
	return null;
}

export async function ffDiskIOGetIoCounters(ff: FF, result: FFDiskIOResult[], options: FFDiskIOOptions): Promise<string | null> {
	const entries = await ffOpenDir(ff, '/sys/block/');
	if (entries === null) return 'opendir("/sys/block/") == nullptr';
	for (const entry of entries) {
		const devName = entry.name;
		if (devName[0] === '.') continue;
		const dir = '/sys/block/' + devName;
		const st = await ff.guest.stat(dir);
		if (st !== null && S_ISDIR(st.mode)) await parseDiskIOCounters(ff, dir, devName, result, options);
	}
	return null;
}

interface DiskIOState { ioCounters1: FFDiskIOResult[]; time1: number }
const state = (ff: FF): DiskIOState => ff.once('diskio.state', (): DiskIOState => ({ ioCounters1: [], time1: 0 }));

export async function ffPrepareDiskIO(ff: FF, options: FFDiskIOOptions): Promise<void> {
	if (options.detectTotal) return;
	const s = state(ff);
	if (s.time1 !== 0) return; // Already prepared
	s.ioCounters1 = [];
	await ffDiskIOGetIoCounters(ff, s.ioCounters1, options);
	s.time1 = ffTimeGetTick(ff);
}

export async function ffDetectDiskIO(ff: FF, result: FFDiskIOResult[], options: FFDiskIOOptions): Promise<string | null> {
	let error: string | null = null;
	if (options.detectTotal) {
		error = await ffDiskIOGetIoCounters(ff, result, options);
		if (error) return error;
		return null;
	}
	const s = state(ff);
	if (s.time1 === 0) await ffPrepareDiskIO(ff, options);
	if (s.ioCounters1.length === 0) return 'No physical disk found';

	let time2 = ffTimeGetTick(ff);
	while (time2 - s.time1 < options.waitTime) {
		await ffTimeSleep(ff, (options.waitTime - (time2 - s.time1)) >>> 0);
		time2 = ffTimeGetTick(ff);
	}
	error = await ffDiskIOGetIoCounters(ff, result, options);
	if (error) return error;
	if (result.length !== s.ioCounters1.length) return 'Different number of physical disks. Hardware change?';

	const keys = ['bytesRead', 'readCount', 'bytesWritten', 'writeCount'] as const;
	for (let i = 0; i < result.length; ++i) {
		const icPrev = s.ioCounters1[i], icCurr = result[i];
		if (!ffStrbufEqual(icPrev.devPath, icCurr.devPath)) return 'Physical disk device path changed';
		for (const k of keys) {
			const temp = icCurr[k];
			// (uint64_t) ((double) (curr - prev) * 1000.0 / (time2 - time1)): per second
			const perSec = Number(BigInt.asUintN(64, icCurr[k] - icPrev[k])) * 1000.0 / (time2 - s.time1);
			icCurr[k] = perSec >= 18446744073709551616 || !(perSec >= 0) ? 0n : BigInt(Math.trunc(perSec));
			// For next function call
			icPrev[k] = temp;
		}
	}
	// For next function call
	s.time1 = time2;
	return null;
}
