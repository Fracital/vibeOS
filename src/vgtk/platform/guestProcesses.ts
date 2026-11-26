// procfs values are the guest's own kernel counters, not browser estimates.
import type {FileSystem,ProcessInfo,Processes,ProcessSample} from './types';
export class GuestProcesses implements Processes{
	constructor(private readonly fs:FileSystem,private readonly sendSignal:(pid:number,signal:number)=>Promise<number>){}
	private async text(path:string):Promise<string>{return new TextDecoder().decode(await this.fs.readFile(path));}
	async list():Promise<ProcessInfo[]>{
		const pids=(await this.fs.readDir('/proc')).filter(x=>/^\d+$/.test(x));
		const processes=await Promise.all(pids.map(async (name):Promise<ProcessInfo|null>=>{
			try{
				const raw=await this.text('/proc/'+name+'/stat'), close=raw.lastIndexOf(')'),open=raw.indexOf('(');
				if(open<0||close<0)return null;
				const values=raw.slice(close+1).trim().split(/\s+/);
				const argv=(await this.text('/proc/'+name+'/cmdline')).split('\0').filter(Boolean);
				const status=await this.text('/proc/'+name+'/status').catch(()=>'');
				const runtime=/^VibeosRuntime:\t(js|wasm)$/m.exec(status)?.[1] as 'js'|'wasm'|undefined;
				return {runtime,pid:Number(name),ppid:Number(values[1]),name:raw.slice(open+1,close),argv,state:values[0],threads:Number(values[17]),cpuTime:(Number(values[11])+Number(values[12]))/100,rss:Number(values[21])*65536};
			}catch{return null;}
		}));
		return processes.filter((p):p is ProcessInfo=>p!==null);
	}
	async sample():Promise<ProcessSample>{
		const [processes,stat,mem]=await Promise.all([this.list(),this.text('/proc/stat'),this.text('/proc/meminfo')]);
		const cpu=stat.split('\n').find(line=>line.startsWith('cpu '))?.trim().split(/\s+/).slice(1).map(Number);
		if(!cpu||cpu.length<4)throw Error('Invalid guest /proc/stat');
		const memory=(name:string)=>{
			const m=new RegExp('^'+name+':\\s+(\\d+) kB','m').exec(mem);
			if(!m)throw Error('Missing guest /proc/meminfo '+name);
			return Number(m[1])*1024;
		};
		return {processes,cpuTotal:cpu.reduce((a,b)=>a+b,0),cpuIdle:cpu[3]+(cpu[4]??0),memoryTotal:memory('MemTotal'),memoryFree:memory('MemFree'),timestamp:Date.now()};
	}
	async signal(pid:number,signal:number):Promise<void>{
		// The pre-0e kernel does not implement stop/continue. Never report a
		// simulated process state or a successful no-op.
		if(signal===19||signal===18)throw Error('Guest STOP/CONT is not available in this kernel');
		const result=await this.sendSignal(pid,signal);if(result!==0)throw Error('Guest kill failed: '+result);
	}
	async setPriority(_pid:number,_nice:number):Promise<void>{throw Error('Guest setpriority is not available in this kernel');}
}
