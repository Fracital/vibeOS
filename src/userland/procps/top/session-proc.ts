// Bridge the published session /proc ABI to the procps-ng 4.0.4 adapter.
// Never read the host /proc or accept compatibility-only fields.
import { ProcUnavailable, read_task, type ProcPrefetchRequest, type ProcReader } from './procfs.ts';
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

const STAT_PREFETCH_FIELDS: Record<string, readonly string[]> = {
	PIDS_ID_PPID:['4'], PIDS_ID_PGRP:['5'], PIDS_ID_SESSION:['6'], PIDS_ID_TPGID:['8'],
	PIDS_FLAGS:['9'], PIDS_FLT_MIN:['10'], PIDS_FLT_MAJ:['12'], PIDS_PRIORITY:['18'], PIDS_NICE:['19'],
	PIDS_NLWP:['20'], PIDS_TICS_BEGAN:['22'], PIDS_PROCESSOR:['39'], PIDS_STATE:['3'], PIDS_CMD:['2'],
	PIDS_CMDLINE:['2'], PIDS_TTY_NAME:['7'], PIDS_PROCESSOR_NODE:['39'],
	PIDS_TICS_ALL:['14','15'], PIDS_TICS_ALL_C:['14','15','16','17'],
	PIDS_TICS_ALL_DELTA:['14','15','22'], PIDS_FLT_MAJ_DELTA:['12','22'], PIDS_FLT_MIN_DELTA:['10','22'],
	PIDS_TIME_ELAPSED:['22'], PIDS_UTILIZATION:['14','15','22'], PIDS_UTILIZATION_C:['14','15','16','17','22'],
	PIDS_MEM_VIRT:['23'], PIDS_MEM_RES:['24'],
};
const STATM_PREFETCH_FIELDS: Record<string, string> = {
	PIDS_MEM_VIRT:'0', PIDS_MEM_RES:'1', PIDS_MEM_SHR:'2', PIDS_MEM_CODE:'3', PIDS_MEM_DATA:'5',
};
const STATUS_PREFETCH_FIELDS: Record<string, string> = {
	PIDS_ID_TGID:'Tgid', PIDS_ID_EUID:'Uid', PIDS_ID_RUID:'Uid', PIDS_ID_SUID:'Uid', PIDS_ID_FUID:'Uid',
	PIDS_ID_EGID:'Gid', PIDS_ID_EUSER:'Uid', PIDS_ID_RUSER:'Uid', PIDS_ID_SUSER:'Uid', PIDS_ID_EGROUP:'Gid',
	PIDS_VM_SWAP:'VmSwap', PIDS_VM_RSS_ANON:'RssAnon', PIDS_VM_RSS_FILE:'RssFile',
	PIDS_VM_RSS_LOCKED:'VmLck', PIDS_VM_RSS_SHARED:'RssShmem', PIDS_SUPGIDS:'Groups', PIDS_SUPGROUPS:'Groups',
};

export async function session_tasks(reader: ProcReader, items: readonly string[],
	previous: ReadonlyMap<number,PidsStack>, pids: readonly number[] = [], threads = false) {
	const uptimePath='/proc/uptime';
	if(!await reader.available(uptimePath,'uptime')) throw new ProcUnavailable(uptimePath,'uptime');
	const uptime=Number(new TextDecoder().decode(await reader.read(uptimePath)).split(/\s+/)[0]);
	if(!Number.isFinite(uptime)) throw new ProcUnavailable(uptimePath,'uptime');
	const all=(await reader.list('/proc')).filter(x=>/^\d+$/.test(x)).map(Number);
	const targetPids=pids.length?all.filter(pid=>pids.includes(pid)):all;
	if(reader.prefetch&&!threads&&targetPids.length>0){
		const uniqueItems=new Set(items);
		const statFields=new Set<string>(),statmFields=new Set<string>(),statusFields=new Set<string>();
		let needCmdline=false;
		for(const item of uniqueItems){
			const sf=STAT_PREFETCH_FIELDS[item]; if(sf)for(const f of sf)statFields.add(f);
			if(Object.hasOwn(STATM_PREFETCH_FIELDS,item))statmFields.add(STATM_PREFETCH_FIELDS[item]);
			if(Object.hasOwn(STATUS_PREFETCH_FIELDS,item))statusFields.add(STATUS_PREFETCH_FIELDS[item]);
			if(item==='PIDS_VM_USED'){statusFields.add('VmRSS');statusFields.add('VmSwap');}
			if(item==='PIDS_CMDLINE'||item==='PIDS_CMDLINE_V')needCmdline=true;
		}
		const batch:ProcPrefetchRequest[]=[];
		for(const pid of targetPids){
			const base='/proc/'+pid;
			batch.push({op:'available',path:base,field:''});
			if(statFields.size){
				for(const f of statFields)batch.push({op:'available',path:base+'/stat',field:f});
				batch.push({op:'read',path:base+'/stat'});
			}
			if(statmFields.size){
				for(const f of statmFields)batch.push({op:'available',path:base+'/statm',field:f});
				batch.push({op:'read',path:base+'/statm'});
			}
			if(statusFields.size){
				for(const f of statusFields)batch.push({op:'available',path:base+'/status',field:f});
				batch.push({op:'read',path:base+'/status'});
			}
			if(needCmdline){
				batch.push({op:'available',path:base+'/cmdline',field:'cmdline'});
				batch.push({op:'read',path:base+'/cmdline'});
			}
		}
		await reader.prefetch(batch);
	}
	const rows=new Map<number,PidsStack>();
	for(const pid of targetPids) {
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
	if(reader.prefetch){
		const batch:ProcPrefetchRequest[]=[
			{op:'available',path:'/proc/loadavg',field:'loadavg'},
			{op:'read',path:'/proc/loadavg'},
			...['MemTotal','MemFree','MemAvailable','SwapTotal','SwapFree','Cached','SReclaimable','Buffers'].map(field=>({op:'available' as const,path:'/proc/meminfo',field})),
			{op:'read',path:'/proc/meminfo'},
			...['user','nice','system','idle','iowait','irq','softirq','steal','guest','guest_nice'].map(field=>({op:'available' as const,path:'/proc/stat',field})),
			{op:'read',path:'/proc/stat'},
		];
		await reader.prefetch(batch);
	}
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
