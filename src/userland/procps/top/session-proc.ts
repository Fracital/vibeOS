// Bridge the published session /proc ABI to the procps-ng 4.0.4 adapter.
// Never read the host /proc or accept compatibility-only fields.
import { ProcUnavailable, read_task, type ProcReader } from './procfs.ts';
import type { PidsStack } from './top.ts';

export interface SessionProcApi {
	procAvailable(path: string, field: string | null, caller: number): boolean | Promise<boolean>;
	readProc(op: string, path: string, caller: number): unknown;
}
export interface GuestIdentity {
	userName(uid: bigint): Promise<string>;
	groupName(gid: bigint): Promise<string>;
}

export function session_proc_reader(api: SessionProcApi, caller: number, identity: GuestIdentity): ProcReader {
	const call = async (op: string, path: string) => await api.readProc(op,path,caller);
	return {
		available: (path,field) => api.procAvailable(path,field,caller),
		async read(path) {
			const value = await call('read',path);
			if(!(value instanceof Uint8Array) && !ArrayBuffer.isView(value)) throw new ProcUnavailable(path,'read');
			return new Uint8Array((value as Uint8Array).buffer,(value as Uint8Array).byteOffset,(value as Uint8Array).byteLength);
		},
		async list(path) {
			const value = await call('list',path);
			if(!Array.isArray(value)||!value.every(v=>typeof v==='string')) throw new ProcUnavailable(path,'list');
			return value;
		},
		async readlink(path) {
			const value = await call('readlink',path);
			if(typeof value!=='string') throw new ProcUnavailable(path,'readlink');
			return value;
		},
		hertz:100n, pageBytes:65536n, // Published native WASM ABI, not Linux host metadata.
		userName: identity.userName, groupName: identity.groupName,
		async ttyName(_device,pid) { throw new ProcUnavailable('/proc/'+pid+'/stat','tty_name'); },
		async processorNode(cpu) { throw new ProcUnavailable('/sys/devices/system/cpu/cpu'+cpu,'numa_node'); },
	};
}

export async function session_tasks(reader: ProcReader, items: readonly string[],
	previous: ReadonlyMap<number,PidsStack>, pids: readonly number[] = [], threads = false) {
	const uptimePath='/proc/uptime';
	if(!await reader.available(uptimePath,'uptime')) throw new ProcUnavailable(uptimePath,'uptime');
	const uptime=Number(new TextDecoder().decode(await reader.read(uptimePath)).split(/\s+/)[0]);
	if(!Number.isFinite(uptime)) throw new ProcUnavailable(uptimePath,'uptime');
	const all=(await reader.list('/proc')).filter(x=>/^\d+$/.test(x)).map(Number);
	const rows=new Map<number,PidsStack>();
	for(const pid of all) {
		if(pids.length&&!pids.includes(pid)) continue;
		const taskPath='/proc/'+pid+'/task';
		if(threads&&!await reader.available(taskPath,'')) throw new ProcUnavailable(taskPath,'threads');
		const tids=threads?(await reader.list(taskPath)).filter(x=>/^\d+$/.test(x)).map(Number):[null];
		for(const tid of tids) {
			const key=tid??pid;
			try {
				const p=await read_task(reader,pid,tid,items,previous.get(key)??null,uptime,true);
				if(await reader.available('/proc/'+pid,'')) rows.set(key,p);
			} catch(error) {
				// A process may disappear between listing and reading; propagate other errors.
				if(!await reader.available('/proc/'+pid,'')) continue;
				throw error;
			}
		}
	}
	return {rows,uptime};
}

// libproc2 system data: read only after explicit availability for every field.
// Grouped summaries stay unknown until all operands of the calculation exist.
import {parse_cpu_stat,parse_loadavg,parse_meminfo} from './procfs.ts';
import type {CpuTicks,CpuSample,MemSample,SummarySample} from './top.ts';
const decode=new TextDecoder();
export interface SessionSummaryHistory {cpu: Map<string,bigint[]>}
export async function session_summary(reader: ProcReader, rows: ReadonlyMap<number,PidsStack>, uptime: number,
	clock: readonly [number,number,number], history: SessionSummaryHistory): Promise<SummarySample> {
	const fields=async(path:string,keys:readonly string[])=>{
		for(const key of keys) if(!await reader.available(path,key)) return false;
		return true;
	};
	let load:SummarySample['load']=null;
	if(await fields('/proc/loadavg',['loadavg'])) {
		const values=parse_loadavg(decode.decode(await reader.read('/proc/loadavg'))).avg;
		load=[values[0],values[1],values[2]];
	}
	let mem:MemSample|null=null;
	// The totals must be measured. The page cache rows are optional:
	// library/meminfo.c zeroes its struct, so a field the kernel does not
	// report reads 0, and the guest kernel has no page cache (it writes
	// Buffers and Cached as 0 rows and reports them unavailable).
	const keys=['MemTotal','MemFree','MemAvailable','SwapTotal','SwapFree'];
	if(await fields('/proc/meminfo',keys)) {
		const m=parse_meminfo(decode.decode(await reader.read('/proc/meminfo')));
		const get=(key:string)=>{const v=m.get(key);if(v===undefined)throw new ProcUnavailable('/proc/meminfo',key);return v;};
		const optional=async(key:string)=>await reader.available('/proc/meminfo',key)?m.get(key)??0n:0n;
		mem={total:get('MemTotal'),free:get('MemFree'),available:get('MemAvailable'),cached:await optional('Cached')+await optional('SReclaimable'),buffers:await optional('Buffers'),swapTotal:get('SwapTotal'),swapFree:get('SwapFree')};
	}
	let cpu:CpuSample|null=null;
	const cpus:CpuSample[]=[];
	if(await fields('/proc/stat',['user','nice','system','idle','iowait','irq','softirq','steal','guest','guest_nice'])) {
		const current=parse_cpu_stat(decode.decode(await reader.read('/proc/stat')));
		const previous=history.cpu.get('cpu'),now=current.get('cpu');
		if(previous?.length===10&&now?.length===10&&now.every((v,i)=>v>=previous[i])) {
			cpu={id:-1,coreType:0,tics:now.map((v,i)=>v-previous[i]) as unknown as CpuTicks};
		}
		// Per-core availability is separate from aggregate counters.
		for(const [key,values] of current) {
			if(key==='cpu'||!await fields('/proc/stat',[key+':user',key+':nice',key+':system',key+':idle',key+':iowait',key+':irq',key+':softirq',key+':steal',key+':guest',key+':guest_nice']))continue;
			// No topology/core-type claim without provider support.
			const old=history.cpu.get(key);
			if(old?.length===10&&values.length===10&&values.every((v,i)=>v>=old[i]))cpus.push({id:Number(key.slice(3)),coreType:0,tics:values.map((v,i)=>v-old[i]) as unknown as CpuTicks});
		}
		history.cpu=current;
	}
	const tasks={total:rows.size,running:0,sleeping:0,other:0,stopped:0,zombied:0};
	let statesKnown=true;
	for(const p of rows.values()) {
		switch(p.PIDS_STATE) {
			case undefined: statesKnown=false;break;
			case 'R':tasks.running++;break;
			case 'S':case 'D':tasks.sleeping++;break;
			case 'T':case 't':tasks.stopped++;break;
			case 'Z':tasks.zombied++;break;
			default:tasks.other++;
		}
	}
	return {clock,uptime,users:null,load,cpu,cpus,mem,tasks:statesKnown?tasks:{total:rows.size,running:null,sleeping:null,other:null,stopped:null,zombied:null}};
}
