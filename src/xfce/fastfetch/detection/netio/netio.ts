// fastfetch 2.71.0 src/detection/netio/netio.h, netio.c and netio_linux.c. The
// two counter snapshots (ioCounters1, time1) are process statics. openat
// (basefd, ifName, O_DIRECTORY) is a stat of the full path; the relative reads
// are full-path reads.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufEqual, ffStrbufToUInt } from '../../common/FFstrbuf';
import { ffOpenDir, ffReadFileBuffer, ffReadFileData, S_ISDIR } from '../../common/impl/io_unix';
import { ffTimeGetTick, ffTimeSleep } from '../../common/impl/time';
import { ffStrEquals } from '../../common/strutil';
import { strncmp } from '../../common/libc';
import type { FFNetIOOptions } from '../../modules/netio/option';

export interface FFNetIOResult {
	name: FFstrbuf; defaultRoute: boolean;
	txBytes: bigint; rxBytes: bigint; txPackets: bigint; rxPackets: bigint; rxErrors: bigint; txErrors: bigint; rxDrops: bigint; txDrops: bigint;
}

// common/impl/netif.c ffNetifGetDefaultRouteV4 over netif_linux.c: a
// NETLINK_ROUTE socket dump. The cached result keeps its zeroed ifName ("")
// when the netlink socket () fails, as it does in the session; the dump
// itself (bind, getsockname, sendto, recvfrom) has no Guest call.
function ffNetifGetDefaultRouteV4(ff: FF): { ifName: string } {
	if (!ff.guest.netlinkSocket()) return { ifName: '' };
	throw Error('PENDING Guest gap: socket (AF_NETLINK, NETLINK_ROUTE) in ffNetifGetDefaultRouteImplV4');
}

async function getData(ff: FF, buffer: FFstrbuf, ifName: string, isDefaultRoute: boolean, base: string, result: FFNetIOResult[]): Promise<void> {
	// openat (basefd, "", O_DIRECTORY) fails with ENOENT: no default route
	if (ifName.length === 0) return;
	const dir = base + '/' + ifName;
	const st = await ff.guest.stat(dir);
	if (st === null || !S_ISDIR(st.mode)) return;
	const operstate = await ffReadFileData(ff, dir + '/operstate', 1);
	// a failed open returns -1, which passes the `!` test and leaves operstate
	// unset; the C code then compares an indeterminate byte, taken as not 'u'
	if (operstate === null || operstate.length === 0 || operstate !== 'u') return; // up or unknown

	const counters: FFNetIOResult = { name: new FFstrbuf(ifName), defaultRoute: isDefaultRoute, txBytes: 0n, rxBytes: 0n, txPackets: 0n, rxPackets: 0n, rxErrors: 0n, txErrors: 0n, rxDrops: 0n, txDrops: 0n };
	result.push(counters);
	if (await ffReadFileBuffer(ff, dir + '/statistics/rx_bytes', buffer)) counters.rxBytes = ffStrbufToUInt(buffer, 0);
	if (await ffReadFileBuffer(ff, dir + '/statistics/tx_bytes', buffer)) counters.txBytes = ffStrbufToUInt(buffer, 0);
	if (await ffReadFileBuffer(ff, dir + '/statistics/rx_packets', buffer)) counters.rxPackets = ffStrbufToUInt(buffer, 0);
	if (await ffReadFileBuffer(ff, dir + '/statistics/tx_packets', buffer)) counters.txPackets = ffStrbufToUInt(buffer, 0);
	if (await ffReadFileBuffer(ff, dir + '/statistics/rx_errors', buffer)) counters.rxErrors = ffStrbufToUInt(buffer, 0);
	if (await ffReadFileBuffer(ff, dir + '/statistics/tx_errors', buffer)) counters.txErrors = ffStrbufToUInt(buffer, 0);
	if (await ffReadFileBuffer(ff, dir + '/statistics/rx_dropped', buffer)) counters.rxDrops = ffStrbufToUInt(buffer, 0);
	if (await ffReadFileBuffer(ff, dir + '/statistics/tx_dropped', buffer)) counters.txDrops = ffStrbufToUInt(buffer, 0);
}

export async function ffNetIOGetIoCounters(ff: FF, result: FFNetIOResult[], options: FFNetIOOptions): Promise<string | null> {
	const base = '/sys/class/net';
	const entries = await ffOpenDir(ff, base);
	if (!entries) return 'opendir("/sys/class/net") == nullptr';
	const buffer = new FFstrbuf();
	const defaultRouteIfName = ffNetifGetDefaultRouteV4(ff).ifName;
	if (options.defaultRouteOnly) {
		if (options.namePrefix.length && strncmp(defaultRouteIfName, options.namePrefix.chars, options.namePrefix.length) !== 0) return null;
		await getData(ff, buffer, defaultRouteIfName, true, base, result);
	} else {
		for (const entry of entries) {
			const ifName = entry.name;
			if (ifName[0] === '.') continue;
			if (options.namePrefix.length && strncmp(ifName, options.namePrefix.chars, options.namePrefix.length) !== 0) continue;
			await getData(ff, buffer, ifName, ffStrEquals(ifName, defaultRouteIfName), base, result);
		}
	}
	return null;
}

interface NetIOState { ioCounters1: FFNetIOResult[]; time1: number }
const state = (ff: FF): NetIOState => ff.once('netio.state', (): NetIOState => ({ ioCounters1: [], time1: 0 }));

export async function ffPrepareNetIO(ff: FF, options: FFNetIOOptions): Promise<void> {
	if (options.detectTotal) return;
	const s = state(ff);
	if (s.time1 !== 0) return; // Already prepared
	s.ioCounters1 = [];
	await ffNetIOGetIoCounters(ff, s.ioCounters1, options);
	s.time1 = ffTimeGetTick(ff);
}

export async function ffDetectNetIO(ff: FF, result: FFNetIOResult[], options: FFNetIOOptions): Promise<string | null> {
	let error: string | null = null;
	if (options.detectTotal) {
		error = await ffNetIOGetIoCounters(ff, result, options);
		if (error) return error;
		return null;
	}
	const s = state(ff);
	if (s.time1 === 0) await ffPrepareNetIO(ff, options);
	if (s.ioCounters1.length === 0) return 'No network interfaces found';

	let time2 = ffTimeGetTick(ff);
	while (time2 - s.time1 < options.waitTime) {
		await ffTimeSleep(ff, (options.waitTime - (time2 - s.time1)) >>> 0);
		time2 = ffTimeGetTick(ff);
	}
	error = await ffNetIOGetIoCounters(ff, result, options);
	if (error) return error;
	if (result.length !== s.ioCounters1.length) return 'Different number of network interfaces. Network change?';

	const keys = ['txBytes', 'rxBytes', 'txPackets', 'rxPackets', 'rxErrors', 'txErrors', 'rxDrops', 'txDrops'] as const;
	for (let i = 0; i < result.length; ++i) {
		const icPrev = s.ioCounters1[i], icCurr = result[i];
		if (!ffStrbufEqual(icPrev.name, icCurr.name)) return 'Network interface name changed';
		for (const k of keys) {
			const temp = icCurr[k];
			// (uint64_t) ((double) (curr - prev) * 1000.0 / (time2 - time1)): per second
			const perSec = Number(BigInt.asUintN(64, icCurr[k] - icPrev[k])) * 1000.0 / (time2 - s.time1);
			icCurr[k] = perSec >= 18446744073709551616 || !(perSec >= 0) ? 0n : BigInt(Math.trunc(perSec));
			icPrev[k] = temp;
		}
	}
	s.time1 = time2;
	return null;
}
