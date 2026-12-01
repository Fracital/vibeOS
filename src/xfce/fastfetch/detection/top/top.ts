// fastfetch 2.71.0 src/detection/top/top.h, top.c and top_linux.c. The
// baseline snapshot (first, startTick, preparedTypes) is a process static.
// openat (procfd, PID, O_DIRECTORY) is a stat of /proc/PID; the relative
// reads are full-path reads.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufInitMove, ffStrbufSetNS } from '../../common/FFstrbuf';
import { ffOpenDir, ffReadFileData, S_ISDIR } from '../../common/impl/io_unix';
import { ffTimeGetTick, ffTimeSleep } from '../../common/impl/time';
import { ffCharIsDigit } from '../../common/strutil';
import { cstr, isspace, isdigit, strtoul, strtoull } from '../../common/libc';
import { FF_TOP_TYPE_CPU, FF_TOP_TYPE_DISK, FF_TOP_TYPE_DISK_READ, FF_TOP_TYPE_DISK_WRITE, FF_TOP_TYPE_MEMORY, FF_TOP_TYPE_START_TIME, FF_TOP_TYPE_THREADS, type FFTopOptions } from '../../modules/top/option';

export interface FFTopProcessResult { name: FFstrbuf; cpuPercent: number; memBytes: bigint; bytesRead: bigint; bytesWritten: bigint; startTime: bigint; threads: number; pid: number }
interface FFTopProcessSnapshot { name: FFstrbuf; cpuTime: bigint; memBytes: bigint; bytesRead: bigint; bytesWritten: bigint; startTime: bigint; threads: number; pid: number }

const PF_KTHREAD = 0x00200000; // defined in kernel include/linux/sched.h

// sysconf (_SC_CLK_TCK): musl's sysconf table answers 100 (src/conf/sysconf.c)
function sysconfClkTck(): bigint {
	return 100n;
}

// sscanf for formats of whitespace, literal bytes, %*u and %llu: the
// assigned values, in order, as far as the input matched
function sscanfU(s: string, fmt: string): bigint[] {
	const out: bigint[] = [];
	let i = 0, f = 0;
	while (f < fmt.length) {
		const fc = fmt[f];
		if (isspace(fc)) { while (f < fmt.length && isspace(fmt[f])) f++; while (i < s.length && isspace(s[i])) i++; continue; }
		if (fc === '%') {
			let suppress = false;
			f++;
			if (fmt[f] === '*') { suppress = true; f++; }
			while (fmt[f] === 'l') f++;
			f++; // 'u'
			while (i < s.length && isspace(s[i])) i++;
			let neg = false;
			if (s[i] === '+' || s[i] === '-') { neg = s[i] === '-'; i++; }
			const start = i;
			let v = 0n;
			while (i < s.length && isdigit(s[i])) { v = v * 10n + BigInt(s.charCodeAt(i) - 48); i++; }
			if (i === start) return out;
			if (!suppress) out.push(BigInt.asUintN(64, neg ? -v : v));
			continue;
		}
		if (s[i] !== fc) return out;
		i++; f++;
	}
	return out;
}

function parseStat(buffer: string, length: number, result: FFTopProcessSnapshot): boolean {
	const open = cstr(buffer).indexOf('(');
	const close = buffer.lastIndexOf(')', length - 1);
	if (open < 0 || close < 0 || close <= open || close + 2 >= length) return false;
	ffStrbufSetNS(result.name, close - open - 1, buffer.slice(open + 1));
	let cursor = close + 2; // skip ") "
	if (cursor >= length) return false;
	const at = (k: number): string => (k < length ? buffer[k] : '\0');
	for (let field = 3; field <= 22 /*start time*/; ++field) {
		switch (field) {
			case 9: { // flags
				const [v, p] = strtoul(buffer, cursor, 10);
				if (v & PF_KTHREAD) return false;
				cursor = p;
				break;
			}
			case 14: // user
			case 15: { // system
				const [v, p] = strtoull(buffer, cursor, 10);
				result.cpuTime = BigInt.asUintN(64, result.cpuTime + v);
				cursor = p;
				break;
			}
			case 20: { // number of threads
				const [v, p] = strtoul(buffer, cursor, 10);
				result.threads = v >>> 0;
				cursor = p;
				break;
			}
			case 22: { // start time
				const [v, p] = strtoull(buffer, cursor, 10);
				result.startTime = v;
				cursor = p;
				break;
			}
			default:
				while (at(cursor) !== ' ' && at(cursor) !== '\0') ++cursor;
				break;
		}
		++cursor;
		if (cursor >= length) return false;
	}
	return true;
}

export async function ffTopGetProcessSnapshot(ff: FF, snapshots: FFTopProcessSnapshot[], showTypes: number): Promise<string | null> {
	const pageSizeShift = ff.instance.state.platform.sysinfo.pageSizeShift;
	const entries = await ffOpenDir(ff, '/proc');
	if (!entries) return 'opendir("/proc") failed';
	for (const entry of entries) {
		if (!entry.name[0] || !ffCharIsDigit(entry.name[0])) continue;
		const pid = strtoul(entry.name, 0, 10)[0];
		if (pid === 0 || pid > 0xffffffff) continue;
		const dir = '/proc/' + entry.name;
		const st = await ff.guest.stat(dir);
		if (st === null || !S_ISDIR(st.mode)) continue;

		const stat = await ffReadFileData(ff, dir + '/stat', 1024 - 1);
		if (stat === null) continue;
		let statm = '';
		if (showTypes & FF_TOP_TYPE_MEMORY) {
			const d = await ffReadFileData(ff, dir + '/statm', 256 - 1);
			statm = d === null ? '' : d;
		}
		let io = '';
		if (showTypes & FF_TOP_TYPE_DISK) {
			const d = await ffReadFileData(ff, dir + '/io', 512 - 1);
			io = d === null ? '' : d;
		}

		const snapshot: FFTopProcessSnapshot = { name: new FFstrbuf(), cpuTime: 0n, memBytes: 0n, bytesRead: 0n, bytesWritten: 0n, startTime: 0n, threads: 0, pid: 0 };
		if (!parseStat(stat, stat.length, snapshot)) continue;

		let rssPages = 0n;
		if (showTypes & FF_TOP_TYPE_MEMORY) {
			const v = sscanfU(cstr(statm), '%*u %llu');
			if (v.length !== 1) continue;
			rssPages = v[0];
		}
		snapshot.pid = pid >>> 0;
		snapshot.memBytes = BigInt.asUintN(64, rssPages << BigInt(pageSizeShift));
		snapshot.bytesRead = 0n;
		snapshot.bytesWritten = 0n;
		if (io.length > 0) {
			const v = sscanfU(cstr(io), 'rchar: %*u\nwchar: %*u\nsyscr: %*u\nsyscw: %*u\nread_bytes: %llu\nwrite_bytes: %llu');
			if (v.length > 0) snapshot.bytesRead = v[0];
			if (v.length > 1) snapshot.bytesWritten = v[1];
		}
		snapshot.cpuTime = BigInt.asUintN(64, snapshot.cpuTime * 1000n) / sysconfClkTck();
		snapshots.push(snapshot);
	}
	return null;
}

interface TopState { first: FFTopProcessSnapshot[]; startTick: number; preparedTypes: number }
const state = (ff: FF): TopState => ff.once('top.state', (): TopState => ({ first: [], startTick: 0, preparedTypes: 0 }));

export async function ffPrepareTopProcesses(ff: FF, showTypes: number): Promise<void> {
	const s = state(ff);
	if (s.startTick !== 0) return; // Already prepared
	if ((showTypes & (FF_TOP_TYPE_CPU | FF_TOP_TYPE_DISK)) === 0) return; // Memory usage is instantaneous; no baseline snapshot is needed
	s.preparedTypes = showTypes;
	s.first = [];
	s.startTick = ffTimeGetTick(ff);
	await ffTopGetProcessSnapshot(ff, s.first, showTypes);
}

type Cmp = (a: FFTopProcessResult, b: FFTopProcessResult) => number;
// (int) (a->pid - b->pid) on uint32_t
const pidOrder = (a: FFTopProcessResult, b: FFTopProcessResult): number => ((a.pid - b.pid) >>> 0) | 0;
const byNum = (get: (r: FFTopProcessResult) => number | bigint): Cmp => (a, b) => (get(a) < get(b) ? 1 : get(a) > get(b) ? -1 : pidOrder(a, b));

export async function ffDetectTopProcesses(ff: FF, options: FFTopOptions, result: FFTopProcessResult[]): Promise<string | null> {
	result.length = 0;
	if (options.nProcesses === 0) return null;
	const s = state(ff);
	// a baseline collected for other counters is reported here, where the
	// module that caused the mismatch can show it
	if (options.showTypes !== s.preparedTypes && (options.showTypes & (FF_TOP_TYPE_CPU | FF_TOP_TYPE_DISK)) !== 0) return '`top` modules with different `showTypes` cannot share a run';

	// without CPU time or disk counters one snapshot suffices
	const sampleOnce = (options.showTypes & (FF_TOP_TYPE_CPU | FF_TOP_TYPE_DISK)) === 0;
	if (sampleOnce) {
		const snapshots: FFTopProcessSnapshot[] = [];
		const error = await ffTopGetProcessSnapshot(ff, snapshots, options.showTypes);
		if (error) return error;
		if (snapshots.length === 0) return 'No processes found';
		for (const snap of snapshots) {
			const item: FFTopProcessResult = { name: new FFstrbuf(), pid: snap.pid, memBytes: snap.memBytes, bytesRead: 0n, bytesWritten: 0n, cpuPercent: 0, startTime: snap.startTime, threads: snap.threads };
			ffStrbufInitMove(item.name, snap.name);
			result.push(item);
		}
	} else {
		if (s.startTick === 0) await ffPrepareTopProcesses(ff, options.showTypes);
		const elapsedTime = ffTimeGetTick(ff) - s.startTick;
		if (elapsedTime < options.waitTime) await ffTimeSleep(ff, (options.waitTime - (elapsedTime >>> 0)) >>> 0);
		if (s.first.length === 0) return 'No processes found';

		const second: FFTopProcessSnapshot[] = [];
		const error = await ffTopGetProcessSnapshot(ff, second, options.showTypes);
		const elapsed = ffTimeGetTick(ff) - s.startTick;
		if (error || elapsed <= 0) return error ?? 'Invalid process sampling interval';

		// (uint64_t) elapsed
		const elapsedU = BigInt(Math.trunc(elapsed));
		for (const oldItem of s.first) {
			const newItem = second.find(item => item.pid === oldItem.pid) ?? null;
			if (!newItem || newItem.startTime !== oldItem.startTime || newItem.cpuTime < oldItem.cpuTime || newItem.bytesRead < oldItem.bytesRead || newItem.bytesWritten < oldItem.bytesWritten) continue;
			const item: FFTopProcessResult = {
				name: new FFstrbuf(), pid: newItem.pid, memBytes: newItem.memBytes,
				bytesRead: elapsedU === 0n ? 0n : BigInt.asUintN(64, (newItem.bytesRead - oldItem.bytesRead) * 1000n) / elapsedU,
				bytesWritten: elapsedU === 0n ? 0n : BigInt.asUintN(64, (newItem.bytesWritten - oldItem.bytesWritten) * 1000n) / elapsedU,
				cpuPercent: Number(newItem.cpuTime - oldItem.cpuTime) / elapsed * 100.0,
				startTime: newItem.startTime, threads: newItem.threads,
			};
			ffStrbufInitMove(item.name, oldItem.name);
			result.push(item);
		}
		// Reuse `second` as the baseline of the next call
		s.first = second;
		s.startTick = ffTimeGetTick(ff);
	}

	const compare: Cmp = options.sort === FF_TOP_TYPE_DISK_WRITE ? byNum(r => r.bytesWritten)
		: options.sort === FF_TOP_TYPE_DISK_READ ? byNum(r => r.bytesRead)
		: options.sort === FF_TOP_TYPE_MEMORY ? byNum(r => r.memBytes)
		: options.sort === FF_TOP_TYPE_START_TIME ? byNum(r => r.startTime)
		: options.sort === FF_TOP_TYPE_THREADS ? byNum(r => r.threads)
		: byNum(r => r.cpuPercent);
	result.sort(compare);
	if (result.length > options.nProcesses) result.length = options.nProcesses;
	return null;
}
