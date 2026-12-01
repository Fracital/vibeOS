// fastfetch 2.71.0 src/detection/cpuusage/cpuusage.h, cpuusage.c and
// cpuusage_linux.c. The file statics cpuTimes1 and startTime live in ff.statics.
import type { FF } from '../../common/ff';
import { ffReadFileData } from '../../common/impl/io_unix';
import { ffTimeGetNow, ffTimeSleep } from '../../common/impl/time';
import { cstr, isspace, strtoll, strtoull } from '../../common/libc';
import type { FFCPUUsageOptions } from '../../modules/cpuusage/cpuusage';

export interface FFCpuUsageInfo { inUseAll: bigint; totalAll: bigint }
interface CpuUsageState { cpuTimes1: FFCpuUsageInfo[]; startTime: number }
const state = (ff: FF): CpuUsageState => ff.once('cpuusage', () => ({ cpuTimes1: [], startTime: 0 }));
const PROC_FILE_BUFFSIZ = 32 * 1024;
const u64 = (v: bigint): bigint => BigInt.asUintN(64, v);

// sscanf (start, "cpu%*d" + "%" PRIu64 x 7 + "%*[^\n]\n", ...): the values, or null when fewer than 7 were assigned
function scanCpuLine(s: string, i: number): bigint[] | null {
	if (!s.startsWith('cpu', i)) return null;
	i += 3;
	const int = (signed: boolean): bigint | null => {
		while (isspace(s[i])) i++;
		let j = i;
		if (s[j] === '+' || s[j] === '-') j++;
		if (!(s[j] >= '0' && s[j] <= '9')) return null;
		const [v, end] = signed ? strtoll(s, i, 10) : strtoull(s, i, 10);
		i = end;
		return v;
	};
	if (int(true) === null) return null;
	const values: bigint[] = [];
	for (let k = 0; k < 7; k++) {
		const v = int(false);
		if (v === null) return null;
		values.push(v);
	}
	return values;
}

export async function ffGetCpuUsageInfo(ff: FF, cpuTimes: FFCpuUsageInfo[]): Promise<string | null> {
	const data = await ffReadFileData(ff, '/proc/stat', PROC_FILE_BUFFSIZ - 1);
	if (data === null) return 'ffReadFileData("/proc/stat", ARRAY_SIZE(buf) - 1, buf) failed';
	const buf = cstr(data);
	let start = buf.indexOf('\n');
	if (start < 0) return 'skip first line failed';
	++start;
	let token: number;
	while ((token = buf.indexOf('\n', start)) >= 0) {
		const v = scanCpuLine(buf, start);
		if (v === null) break;
		const [user, nice, system, idle, iowait, irq, softirq] = v;
		const inUse = u64(user + nice + system + irq + softirq);
		const total = u64(inUse + idle + iowait);
		cpuTimes.push({ inUseAll: inUse, totalAll: total });
		start = token + 1;
	}
	return null;
}

export async function ffPrepareCPUUsage(ff: FF): Promise<void> {
	const s = state(ff);
	if (s.startTime !== 0) return;
	s.cpuTimes1 = [];
	await ffGetCpuUsageInfo(ff, s.cpuTimes1);
	s.startTime = ffTimeGetNow(ff);
}

export async function ffGetCpuUsageResult(ff: FF, options: FFCPUUsageOptions, result: number[]): Promise<string | null> {
	const s = state(ff);
	let error: string | null = null;
	if (s.startTime === 0) {
		s.cpuTimes1 = [];
		error = await ffGetCpuUsageInfo(ff, s.cpuTimes1);
		if (error) return error;
		await ffTimeSleep(ff, options.waitTime);
	} else {
		const elapsedTime = u64(BigInt(ffTimeGetNow(ff)) - BigInt(s.startTime));
		if (elapsedTime < BigInt(options.waitTime)) await ffTimeSleep(ff, (options.waitTime - Number(BigInt.asUintN(32, elapsedTime))) >>> 0);
	}
	const cpuTimes1 = s.cpuTimes1;
	if (cpuTimes1.length === 0) return 'No CPU cores found';
	let cpuTimes2: FFCpuUsageInfo[] = [];
	let retryCount = 0;
	retry: for (;;) {
		error = await ffGetCpuUsageInfo(ff, cpuTimes2);
		if (error) return error;
		if (cpuTimes1.length !== cpuTimes2.length) return 'Unexpected CPU usage result';
		for (let i = 0; i < cpuTimes1.length; ++i) {
			if (cpuTimes2[i].totalAll <= cpuTimes1[i].totalAll) {
				if (++retryCount <= 3) {
					cpuTimes2 = [];
					await ffTimeSleep(ff, options.waitTime);
					continue retry;
				}
				return 'CPU time did not increase. Try increasing wait time.';
			}
		}
		break;
	}
	for (let i = 0; i < cpuTimes1.length; ++i) {
		const cpuTime1 = cpuTimes1[i], cpuTime2 = cpuTimes2[i];
		result.push(Number(u64(cpuTime2.inUseAll - cpuTime1.inUseAll)) / Number(u64(cpuTime2.totalAll - cpuTime1.totalAll)) * 100);
		cpuTime1.inUseAll = cpuTime2.inUseAll;
		cpuTime1.totalAll = cpuTime2.totalAll;
	}
	s.startTime = ffTimeGetNow(ff);
	return null;
}
