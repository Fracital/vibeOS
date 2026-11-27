// Guest runnable elapsed time, not physical CPU time or core affinity.
// ABI v1: lost coverage word, then 128 slots of seq/total/start/claim.
export function readLiveCpu(memory,ptr,count,nowUs) {
	if(!Number.isSafeInteger(ptr)||ptr<=0||ptr%8||count!==128)return null;
	try {
		const view=new BigUint64Array(memory.buffer,ptr,1+count*4);
		if(Atomics.load(view,0)!==0n)return null;
		let busy=0,runnable=0,claimed=0;
		for(let i=0;i<count;i++){
			const base=1+i*4;
			let read=false;
			for(let attempt=0;attempt<16;attempt++){
				const seq=Atomics.load(view,base);
				if(seq&1n)continue;
				const total=Number(Atomics.load(view,base+1));
				const start=Number(Atomics.load(view,base+2));
				const claim=Atomics.load(view,base+3);
				if(seq!==Atomics.load(view,base))continue;
				if(!Number.isSafeInteger(total)||!Number.isSafeInteger(start)||claim>1n)return null;
				busy+=total+(start?Math.max(0,nowUs-start):0);
				runnable+=Number(start!==0);
				claimed+=Number(claim!==0n);
				read=true;
				break;
			}
			if(!read)return null;
		}
		if(Atomics.load(view,0)!==0n||!Number.isSafeInteger(busy))return null;
		return {busy,runnable,claimed};
	}catch{return null;}
}
export const monotonicMicros=()=>Math.floor((performance.timeOrigin+performance.now())*1000);

export class GuestCpuAccounting {
	constructor(kernel,clock=monotonicMicros){
		this.kernel=kernel;
		this.clock=clock;
		this.retiredUser=0;
		this.retiredSystem=0;
		this.retiredObserved=false;
		this.incomplete=false;
	}
	// Native guest Workers only. Page-managed and host JS execution have
	// no per-thread clock; never silently treat their user time as measured.
	sample(proc,now=this.clock()){
		if(!proc?.cpuLive||proc.liveCpuMissing)return null;
		const {memory,ptr,count}=proc.cpuLive;
		const row=readLiveCpu(memory,ptr,count,now);
		if(!row)return null;
		return {...row,busy:row.busy+(proc.liveCpuOffset??0)};
	}
	exec(proc){
		const row=this.sample(proc);
		if(row)proc.liveCpuOffset=row.busy;
		else if(proc.inbox&&!proc.host&&!proc.pageManaged)proc.liveCpuMissing=true;
		proc.cpuLive=null;
	}
	retire(proc){
		const row=this.sample(proc);
		if(row){this.retiredUser+=row.busy;this.retiredObserved=true;}
		else if(proc.inbox&&!proc.host&&!proc.pageManaged)this.incomplete=true;
		this.retiredSystem+=proc.systemMicros??0;
		return row?.busy;
	}
	snapshot(){
		let user=this.retiredUser,system=this.retiredSystem,observed=this.retiredObserved,complete=!this.incomplete,running=0;
		const now=this.clock();
		for(const p of this.kernel.procs.values()){
			if(p.exited||p.placeholder)continue;
			const row=this.sample(p,now);
			if(row){user+=row.busy;observed=true;}
			else if(p.inbox&&!p.host&&!p.pageManaged)complete=false;
			system+=p.systemMicros??0;
			// Count runnable guest processes, not host threads. A process
			// with several runnable pthreads occupies one process-table row.
			// The cooperative service queue is an independently measured
			// source of runnable work. Deduplicate by PID. No D-state source.
			if(!p.stopped&&(row?.runnable||this.kernel.scheduler?.queues.has(p.pid)||this.kernel.scheduler?.activePid===p.pid))running++;
		}
		return {user,system,running,available:observed&&complete,observed,complete};
	}
}
