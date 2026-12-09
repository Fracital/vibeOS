// Session /proc adapter for the procps-ng 4.0.4 top port.
// Item meanings follow library/include/pids.h. This is not a Linux host FS
// fallback: callers supply the session kernel's reader and real metadata.

import type { PidsStack, PidsValue } from './top.ts';

export interface ProcPrefetchRequest {
	op: 'available' | 'read' | 'list' | 'readlink';
	path: string;
	field?: string | null;
}

export interface ProcReader {
	read(path: string): Promise<Uint8Array>;
	list(path: string): Promise<string[]>;
	readlink(path: string): Promise<string>;
	// The provider must confirm that counters are real, not placeholder zeros.
	available(path: string, field: string): boolean | Promise<boolean>;
	prefetch?(requests: readonly ProcPrefetchRequest[]): Promise<void> | void;
	hertz: bigint;
	pageBytes: bigint;
	userName(uid: bigint): Promise<string>;
	groupName(gid: bigint): Promise<string>;
	ttyName(device: bigint, pid: number): Promise<string>;
	processorNode(cpu: bigint): Promise<bigint>;
}

export class ProcUnavailable extends Error {
	readonly path: string;
	readonly field: string;
	constructor(path: string, field: string) {
		super('Unavailable session proc data: ' + path + ': ' + field);
		this.path = path;
		this.field = field;
	}
}

const decoder = new TextDecoder();
const integer = (s: string | undefined, path: string, field: string): bigint => {
	if(s === undefined || !/^-?\d+$/.test(s)) throw new ProcUnavailable(path, field);
	return BigInt(s);
};

export function parse_stat(text: string, path: string): {pid: bigint; comm: string; state: string; field: (index: number) => bigint} {
	const first = text.indexOf(' (');
	const last = text.lastIndexOf(') ');
	if(first < 1 || last <= first) throw new ProcUnavailable(path, 'stat');
	const pid = integer(text.slice(0, first), path, 'pid');
	const comm = text.slice(first + 2, last);
	const rest = text.slice(last + 2).trim().split(/\s+/);
	if(!/^[A-Za-z]$/.test(rest[0] ?? '')) throw new ProcUnavailable(path, 'state');
	return {pid, comm, state: rest[0], field: index => integer(rest[index - 3], path, String(index))};
}

export function parse_key_values(text: string): Map<string, string> {
	const result = new Map<string, string>();
	for(const line of text.split('\n')) {
		const sep = line.indexOf(':');
		if(sep >= 0) result.set(line.slice(0, sep), line.slice(sep + 1).trim());
	}
	return result;
}

export function parse_meminfo(text: string): Map<string, bigint> {
	const values = parse_key_values(text);
	const result = new Map<string, bigint>();
	for(const [key, val] of values) {
		const m = /^(\d+)\s+kB$/.exec(val);
		if(m) result.set(key, BigInt(m[1]));
	}
	return result;
}

export function parse_loadavg(text: string): {avg: number[]; running: bigint; total: bigint; lastPid: bigint} {
	const m = /^(\d+\.\d+)\s+(\d+\.\d+)\s+(\d+\.\d+)\s+(\d+)\/(\d+)\s+(\d+)\s*$/.exec(text);
	if(!m) throw new ProcUnavailable('/proc/loadavg', 'loadavg');
	return {avg: m.slice(1, 4).map(Number), running: BigInt(m[4]), total: BigInt(m[5]), lastPid: BigInt(m[6])};
}

export function parse_cpu_stat(text: string): Map<string, bigint[]> {
	const cpus = new Map<string, bigint[]>();
	for(const line of text.split('\n')) {
		const m = /^(cpu\d*)\s+(.+)$/.exec(line);
		if(!m) continue;
		const vals = m[2].trim().split(/\s+/);
		if(vals.length < 8) throw new ProcUnavailable('/proc/stat', m[1]);
		cpus.set(m[1], vals.map((v, i) => integer(v, '/proc/stat', m[1] + ':' + i)));
	}
	if(!cpus.has('cpu')) throw new ProcUnavailable('/proc/stat', 'cpu');
	return cpus;
}

export async function read_task(reader: ProcReader, pid: number, tid: number | null, items: readonly string[],
	previous: PidsStack | null, uptimeSeconds: number, tolerateUnavailable = false): Promise<PidsStack> {
	const base = '/proc/' + pid + (tid === null ? '' : '/task/' + tid);
	const files = new Map<string, Promise<string>>();
	const avail = new Map<string, Promise<boolean>>();
	let parsedStat: ReturnType<typeof parse_stat> | undefined;
	const parsedKv = new Map<string, Map<string, string>>();
	const isAvailable = (path: string, field: string): Promise<boolean> => {
		const key = path + '\0' + field;
		let hit = avail.get(key);
		if(!hit) {
			hit = Promise.resolve(reader.available(path, field));
			avail.set(key, hit);
		}
		return hit;
	};
	const assert = async (path: string, field: string) => {
		if(!await isAvailable(path, field)) throw new ProcUnavailable(path, field);
	};
	const read = async (name: string, field: string): Promise<string> => {
		const path = base + '/' + name;
		await assert(path, field);
		let val = files.get(path);
		if(!val) {
			val = reader.read(path).then(bytes => decoder.decode(bytes));
			files.set(path, val);
		}
		return val;
	};
	const statParsed = async (field: string) => {
		const raw = await read('stat', field);
		return parsedStat ??= parse_stat(raw, base + '/stat');
	};
	const stat = async (index: number) => (await statParsed(String(index))).field(index);
	const kvMap = async (file: string, key: string) => {
		const raw = await read(file, key);
		let map = parsedKv.get(file);
		if(!map) { map = parse_key_values(raw); parsedKv.set(file, map); }
		return map;
	};
	const status = async (key: string) => {
		const val = (await kvMap('status', key)).get(key);
		if(val === undefined) throw new ProcUnavailable(base + '/status', key);
		return val;
	};
	const status_int = async (key: string, col = 0) => integer((await status(key)).split(/\s+/)[col], base + '/status', key);
	const kv_int = async (file: string, key: string) => integer((await kvMap(file, key)).get(key)?.split(/\s+/)[0], base + '/' + file, key);
	const statm = async (index: number) => {
		// libproc2's memory totals normally come from statm. The guest
		// kernel publishes the equivalent vsize bytes and rss pages in
		// stat, but not the unmeasured shared/code/data components.
		if(await isAvailable(base + '/statm', String(index)))
			return integer((await read('statm', String(index))).trim().split(/\s+/)[index], base + '/statm', String(index)) * reader.pageBytes / 1024n;
		if(index === 0) return await stat(23) / 1024n;
		if(index === 1) return await stat(24) * reader.pageBytes / 1024n;
		throw new ProcUnavailable(base + '/statm', String(index));
	};
	const scalar = async (file: string) => integer((await read(file, file)).trim(), base + '/' + file, file);
	const link = async (name: string) => {
		const path = base + '/' + name;
		await assert(path, 'readlink');
		return reader.readlink(path);
	};
	const result: Record<string, PidsValue> = {};
	const statItems: Record<string, number> = {
		PIDS_ID_PPID: 4, PIDS_ID_PGRP: 5, PIDS_ID_SESSION: 6, PIDS_ID_TPGID: 8,
		PIDS_FLAGS: 9, PIDS_FLT_MIN: 10, PIDS_FLT_MAJ: 12, PIDS_PRIORITY: 18, PIDS_NICE: 19,
		PIDS_NLWP: 20, PIDS_TICS_BEGAN: 22, PIDS_PROCESSOR: 39,
	};
	const memItems: Record<string, number> = {
		PIDS_MEM_VIRT: 0, PIDS_MEM_RES: 1, PIDS_MEM_SHR: 2, PIDS_MEM_CODE: 3, PIDS_MEM_DATA: 5,
	};
	const vmItems: Record<string, string> = {
		PIDS_VM_SWAP:'VmSwap', PIDS_VM_RSS_ANON:'RssAnon', PIDS_VM_RSS_FILE:'RssFile',
		PIDS_VM_RSS_LOCKED:'VmLck', PIDS_VM_RSS_SHARED:'RssShmem',
	};
	const smapItems: Record<string, string> = {
		PIDS_SMAP_RSS:'Rss', PIDS_SMAP_PSS:'Pss', PIDS_SMAP_PSS_ANON:'Pss_Anon',
		PIDS_SMAP_PSS_FILE:'Pss_File', PIDS_SMAP_PSS_SHMEM:'Pss_Shmem',
	};
	const ioItems: Record<string, string> = {
		PIDS_IO_READ_BYTES:'read_bytes', PIDS_IO_READ_OPS:'syscr', PIDS_IO_WRITE_BYTES:'write_bytes', PIDS_IO_WRITE_OPS:'syscw',
	};
	const ticks = async (cumulative: boolean) => {
		let t = await stat(14) + await stat(15);
		if(cumulative) t += await stat(16) + await stat(17);
		return t;
	};
	const elapsed = async () => uptimeSeconds - Number(await stat(22)) / Number(reader.hertz);
	const delta = async (key: string, current: bigint) => {
		const start = await stat(22);
		// Different start time means a recycled PID, not a counter rollover.
		if(!previous || previous.PIDS_TICS_BEGAN !== start) return key === 'PIDS_TICS_ALL' ? current : 0n;
		const old = previous[key];
		if(typeof old !== 'bigint' || current < old) throw new ProcUnavailable(base + '/stat', key + ' history');
		return current - old;
	};
	const nul = (value: string) => value.replace(/\0+$/, '').replace(/\0/g, ' ');
	for(const item of new Set(items)) {
		try {
		if(item === 'PIDS_noop' || item === 'PIDS_extra') continue;
		if(Object.hasOwn(statItems,item)) { result[item] = await stat(statItems[item]); continue; }
		if(Object.hasOwn(memItems,item)) { result[item] = await statm(memItems[item]); continue; }
		if(Object.hasOwn(vmItems,item)) { result[item] = await status_int(vmItems[item]); continue; }
		if(Object.hasOwn(smapItems,item)) { result[item] = await kv_int('smaps_rollup',smapItems[item]); continue; }
		if(Object.hasOwn(ioItems,item)) { result[item] = await kv_int('io',ioItems[item]); continue; }
		if(item.startsWith('PIDS_NS_')) {
			const ns = item.slice(8).toLowerCase();
			const value = await link('ns/' + ns);
			const m = /^\w+:\[(\d+)\]$/.exec(value);
			result[item] = integer(m?.[1], base + '/ns/' + ns, item);
			continue;
		}
		switch(item) {
			case 'PIDS_ID_PID': result[item] = BigInt(tid ?? pid); break;
			case 'PIDS_ID_TGID': result[item] = await status_int('Tgid'); break;
			case 'PIDS_ID_EUID': result[item] = await status_int('Uid',1); break;
			case 'PIDS_ID_RUID': result[item] = await status_int('Uid',0); break;
			case 'PIDS_ID_SUID': result[item] = await status_int('Uid',2); break;
			case 'PIDS_ID_FUID': result[item] = await status_int('Uid',3); break;
			case 'PIDS_ID_EGID': result[item] = await status_int('Gid',1); break;
			case 'PIDS_ID_EUSER': result[item] = await reader.userName(await status_int('Uid',1)); break;
			case 'PIDS_ID_RUSER': result[item] = await reader.userName(await status_int('Uid',0)); break;
			case 'PIDS_ID_SUSER': result[item] = await reader.userName(await status_int('Uid',2)); break;
			case 'PIDS_ID_EGROUP': result[item] = await reader.groupName(await status_int('Gid',1)); break;
			case 'PIDS_ID_LOGIN': result[item] = BigInt.asIntN(32, await scalar('loginuid')); break;
			case 'PIDS_STATE': result[item] = (await statParsed('3')).state; break;
			case 'PIDS_CMD': result[item] = (await statParsed('2')).comm; break;
			case 'PIDS_CMDLINE': {
				const cmdline = nul(await read('cmdline','cmdline'));
				result[item] = cmdline || '[' + (await statParsed('2')).comm + ']';
				break;
			}
			case 'PIDS_CMDLINE_V': result[item] = await read('cmdline','cmdline'); break;
			case 'PIDS_ENVIRON_V': result[item] = await read('environ','environ'); break;
			case 'PIDS_ENVIRON': result[item] = nul(await read('environ','environ')) || '-'; break;
			case 'PIDS_EXE': result[item] = await link('exe'); break;
			case 'PIDS_TTY_NAME': result[item] = await reader.ttyName(await stat(7), tid ?? pid); break;
			case 'PIDS_PROCESSOR_NODE': result[item] = await reader.processorNode(await stat(39)); break;
			case 'PIDS_WCHAN_NAME': result[item] = (await read('wchan','wchan')).trim(); break;
			case 'PIDS_OOM_ADJ': result[item] = await scalar('oom_score_adj'); break;
			case 'PIDS_OOM_SCORE': result[item] = await scalar('oom_score'); break;
			case 'PIDS_TICS_ALL': result[item] = await ticks(false); break;
			case 'PIDS_TICS_ALL_C': result[item] = await ticks(true); break;
			case 'PIDS_TICS_ALL_DELTA': {
				const current = await ticks(false);
				result.PIDS_TICS_ALL = current;
				result.PIDS_TICS_BEGAN = await stat(22);
				result[item] = await delta('PIDS_TICS_ALL', current);
				break;
			}
			case 'PIDS_FLT_MAJ_DELTA':
			case 'PIDS_FLT_MIN_DELTA': {
				const key = item.slice(0,-6), val = await stat(statItems[key]);
				result[key] = val;
				result.PIDS_TICS_BEGAN = await stat(22);
				result[item] = await delta(key,val);
				break;
			}
			case 'PIDS_TIME_ELAPSED': result[item] = await elapsed(); break;
			case 'PIDS_UTILIZATION':
			case 'PIDS_UTILIZATION_C': {
				const e = await elapsed();
				if(e <= 0) throw new ProcUnavailable(base+'/stat','elapsed');
				result[item] = Number(await ticks(item.endsWith('_C'))) / Number(reader.hertz) / e * 100;
				break;
			}
			case 'PIDS_VM_USED': result[item] = await status_int('VmRSS') + await status_int('VmSwap'); break;
			case 'PIDS_SMAP_PRV_TOTAL': result[item] = await kv_int('smaps_rollup','Private_Clean') + await kv_int('smaps_rollup','Private_Dirty'); break;
			case 'PIDS_SUPGIDS':
			case 'PIDS_SUPGROUPS': {
				const raw = (await status('Groups')).trim();
				const gids = raw ? raw.split(/\s+/).map(v => integer(v,base+'/status','Groups')) : [];
				result[item] = item === 'PIDS_SUPGIDS' ? gids.join(',') : (await Promise.all(gids.map(g => reader.groupName(g)))).join(',');
				break;
			}
			case 'PIDS_CGROUP':
			case 'PIDS_CGNAME': {
				const raw = await read('cgroup','cgroup');
				const groups = raw.split('\n').filter(line => line && !line.endsWith('/')).join(',') || '-';
				const at = groups.indexOf(':name=');
				result[item] = item === 'PIDS_CGNAME' && at >= 0 && groups[at+6] ? groups.slice(at+6) : groups;
				break;
			}
			case 'PIDS_LXCNAME': {
				const raw = await read('cgroup','cgroup');
				let name = '-';
				for(const delimiter of ['lxc.payload.', 'lxc.payload/', 'lxc/']) {
					const first = raw.indexOf(delimiter);
					if(first < 0) continue;
					const line = raw.slice(first).split('\n')[0];
					name = line.slice(line.lastIndexOf(delimiter) + delimiter.length).split('/')[0];
					break;
				}
				result[item] = name;
				break;
			}
			case 'PIDS_AUTOGRP_ID':
			case 'PIDS_AUTOGRP_NICE': {
				const m = /\/autogroup-(\d+) nice (-?\d+)/.exec(await read('autogroup','autogroup'));
				result[item] = integer(m?.[item.endsWith('_ID') ? 1 : 2],base+'/autogroup',item);
				break;
			}
			default: throw new ProcUnavailable(base,item);
		}
		} catch(error) {
			if(!tolerateUnavailable || !(error instanceof ProcUnavailable)) throw error;
			delete result[item];
		}
	}
	return result;
}
