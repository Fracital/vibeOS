import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ProcKernel} from '../../../../wasm/xfce/session-wasm/www/proc-kernel.mjs';
import {session_proc_reader,session_tasks} from './session-proc.ts';
import {Fieldstab,default_rc,zap_fieldstab,calibrate_fields,window_show} from './top.ts';

test('held session kernel identity survives unavailable task counters',async()=>{
	const kernel=new ProcKernel({programs:{},log:()=>{},system:{bootTime:Date.now()-10000}});
	const pid=kernel.registerPageProcess({argv:['/usr/bin/top','-b'],runtime:'js'});
	const checked=[];
	const reader=session_proc_reader({
		procAvailable:async(path,field,caller)=>{
			assert.equal(caller,pid);
			checked.push([path,field]);
			return kernel.procAvailable(path,field,caller);
		},
		readProc:async(op,path,caller)=>{assert.equal(caller,pid);return kernel.readProc(op,path,caller);}
	},pid,{userName:async uid=>String(uid),groupName:async gid=>String(gid)});
	const rc=default_rc(),table=Fieldstab.map(f=>({...f}));
	const w={rc:rc.win[0],winnum:1,begpflg:0,endpflg:0,pflgsall:[],procflgs:[],varcolsz:0,columnhdr:'',usrseltyp:''};
	const Cpu_pmax=zap_fieldstab(table,false,7,1,1,rc,false);
	const items=calibrate_fields(table,[w],80,false);
	const {rows,uptime}=await session_tasks(reader,items,new Map(),[pid]);
	assert.ok(uptime>=10);
	const p=rows.get(pid);
	assert.equal(p.PIDS_ID_PID,BigInt(pid));
	assert.equal(p.PIDS_CMD,'top');
	for(const key of ['PIDS_STATE','PIDS_MEM_RES','PIDS_MEM_VIRT','PIDS_TICS_ALL_DELTA','PIDS_TICS_ALL']) assert.equal(p[key],undefined,key);
	assert.equal(p.PIDS_PRIORITY,20n);
	assert.equal(p.PIDS_NICE,0n);
	assert.ok(checked.some(([path,field])=>path==='/proc/'+pid+'/stat'&&field==='3'));
	const f={hertz:reader.hertz,Cpu_pmax,Frame_etscale:1,mem_TOT:null,Restrict_some:false,allowUnknown:true,zero_suppress:false,tics_scaled:0,autox:new Set(),wcwidth:()=>1};
	const output=window_show(w,table,[p],f,false,20,20,{usrseltyp:'',usrselflg:true,usrseluid:null});
	assert.match(output.text,/PID USER/);
	assert.match(output.text,/20\s+0\s+\?\s+\?\s+\?\s+\?\s+\?\s+\?\s+\?\s+top$/);
	await assert.rejects(session_tasks(reader,items,new Map(),[pid],true),/threads/);
	kernel.unregisterPageProcess(pid);
	assert.equal((await session_tasks(reader,items,new Map(),[pid])).rows.size,0);
});

test('summary from held provider displays unknown rather than placeholder meminfo and state',async()=>{
	const {session_summary}=await import('./session-proc.ts');
	const {summary_show}=await import('./top.ts');
	const kernel=new ProcKernel({programs:{},log:()=>{},system:{bootTime:Date.now()-60000}});
	const pid=kernel.registerPageProcess({argv:['top'],runtime:'js'});
	const reader=session_proc_reader(kernel,pid,{userName:async uid=>String(uid),groupName:async gid=>String(gid)});
	const {rows,uptime}=await session_tasks(reader,['PIDS_ID_PID','PIDS_STATE'],new Map(),[pid]);
	const sample=await session_summary(reader,rows,uptime,[12,34,56],{cpu:new Map()});
	assert.equal(sample.cpu,null);assert.equal(sample.mem,null);assert.equal(sample.load,null);
	assert.deepEqual(sample.tasks,{total:1,running:null,sleeping:null,other:null,stopped:null,zombied:null});
	const rc=default_rc(),output=summary_show(sample,rc,rc.win[0],'top',false,132,24,()=>1,false);
	assert.match(output.text,/load average: \?, \?, \?/);
	assert.match(output.text,/Tasks:   1 total,   \? running,   \? sleeping/);
	assert.match(output.text,/MiB Mem :\s+\?total,\s+\?free/);
	assert.equal(output.rows,5);
	kernel.unregisterPageProcess(pid);
});

test('run_top composes batch output from the held session provider, not host procfs',async()=>{
	const {run_top}=await import('./session-run.ts');
	const kernel=new ProcKernel({programs:{},log:()=>{},system:{bootTime:Date.now()-60000}});
	const pid=kernel.registerPageProcess({argv:['top'],runtime:'js'});
	const reader=session_proc_reader(kernel,pid,{userName:async uid=>String(uid),groupName:async gid=>String(gid)});
	let stdout='',stderr='';
	const host={pid,argv:['top','-b','-n1','-w80','-p'+pid],env:{HOME:'/home/test'},reader,wcwidth:()=>1,
		pidWidth:async()=>String(pid).length,cpuCount:async()=>null,readConfig:async()=>null,mkdir:async()=>{},
		writeConfig:async()=>{throw Error('not expected');},uid:async()=>1000,passwdHome:async()=>'/home/test',getpwnam:()=>null,
		clock:()=>[12,34,56],write:async t=>stdout+=t,error:async t=>stderr+=t,size:async()=>({columns:80,rows:24}),
		isatty:async()=>false,enter:async()=>{throw Error('batch entered terminal');},restore:async()=>{throw Error('batch restored terminal');},
		sleep:async()=>{},aborted:()=>false};
	assert.equal(await run_top(host),0,stderr);
	assert.equal(stderr,'');
	assert.match(stdout,/top - 12:34:56 up/);
	assert.match(stdout,/load average: \?, \?, \?/);
	assert.match(stdout,/PID USER/);
	assert.match(stdout,new RegExp('\\n\\s*'+pid+'\\s+\\d+\\s+20'));
	assert.match(stdout,/top\n$/);
	kernel.unregisterPageProcess(pid);
});

test('top foreground session uses held kernel PTY and restores original termios', {timeout:5000},async()=>{
	const {foregroundPty}=await import('../../../../wasm/xfce/session-wasm/www/proc-kernel.mjs');
	const {run_top}=await import('./session-run.ts');
	const {TopTerminal}=await import('./terminal-host.ts');
	const children=[],chunks=[];
	const kernel=new ProcKernel({programs:{test:{}},log:()=>{},workerFactory:()=>({postMessage(init){children.push(init);},terminate(){}})});
	const job=await foregroundPty(kernel,{path:'/bin/test',argv:['top'],envp:[],cwd:'/'},{rows:24,columns:100,pixelWidth:640,pixelHeight:480},{onData:b=>chunks.push(b)});
	const p=kernel.procs.get(job.pid),slave=kernel.endpoints.get(children[0].fds[0].id),tty=slave.obj;
	const original=await job.tcgetattr(),text=()=>new TextDecoder().decode(Buffer.concat(chunks));
	const reader=session_proc_reader(kernel,job.pid,{userName:async uid=>String(uid),groupName:async gid=>String(gid)});
	let stderr='',saved='';
	const endpoint={isatty:async()=>true,tcgetattr:()=>job.tcgetattr(),tcsetattr:(t,when)=>job.tcsetattr(t,when),
		size:()=>job.getWinsize(),read:async(_wait,max)=>{const r=tty.read(slave,max,true);if(r.value===-6)return new Uint8Array();if(r.value===0)return null;if(r.value<0)throw Error('tty read '+r.value);return r.bytes;},
		write:async b=>{const r=tty.write(slave,b,true);kernel.changed(tty);return r.value;}};
	let aborted=false;
	const terminal=new TopTerminal(endpoint,'xterm-256color',()=>1,()=>aborted);
	const host={pid:job.pid,argv:['top','-d','0.1','-p'+job.pid],env:{HOME:'/home/test'},reader,wcwidth:()=>1,
		pidWidth:async()=>String(job.pid).length,cpuCount:async()=>null,readConfig:async()=>null,mkdir:async()=>{},
		writeConfig:async(_path,t)=>{saved=t;},uid:async()=>1000,passwdHome:async()=>'/home/test',getpwnam:()=>null,
		clock:()=>[12,34,56],write:async()=>{},error:async t=>stderr+=t,
		terminfo:terminal.terminfo,configureWindow:q=>terminal.configureWindow(q),size:terminal.size,isatty:terminal.isatty,
		enter:()=>terminal.enter(),restore:()=>terminal.restore(),showFrame:(...a)=>terminal.showFrame(...a),
		readKey:()=>terminal.readKey(),prompt:t=>terminal.prompt(t),showText:t=>terminal.showText(t),showFields:(...a)=>terminal.showFields(...a),
		waitInput:ms=>terminal.waitInput(ms),sleep:async()=>{},aborted:()=>aborted,
		kill:async()=>{throw Error('no kill in this test');},setpriority:async()=>{throw Error('no renice in this test');},signalNumber:()=>null};
	const wait=async re=>{for(let i=0;i<100;i++){if(re.test(text()))return;await new Promise(r=>setTimeout(r,10));}throw Error('Missing '+re+' in '+JSON.stringify(text().slice(-700))+' stderr: '+stderr);};
	const send=s=>job.write(new TextEncoder().encode(s));
	const running=run_top(host);
	try {
	await wait(/PID USER/);
	const raw=await job.tcgetattr();
	assert.equal(raw.lflag&1,1);assert.equal(raw.lflag&(2|8|16|512),0);assert.equal(raw.oflag,original.oflag&~0x1800);
	await send('h');await wait(/Help for Interactive Commands/);const before=text().length;await send('q');
	for(let i=0;i<100&&!/PID USER/.test(text().slice(before));i++)await new Promise(r=>setTimeout(r,10));
	assert.match(text().slice(before),/PID USER/);
	await send('o');await wait(/add filter/i);
	await send('COMMAND=to');await new Promise(r=>setTimeout(r,30));await send('\x7f');await new Promise(r=>setTimeout(r,30));await send('op');await new Promise(r=>setTimeout(r,30));await send('\r');
	await new Promise(r=>setTimeout(r,150));await send('W');await wait(/Wrote configuration/);
	assert.match(saved,/COMMAND=top/);
	await send('q');assert.equal(await running,0,stderr);
	assert.deepEqual(await job.tcgetattr(),original);
	assert.match(text(),/\x1b\[\?1l\x1b>/);
	assert.equal(stderr,'');
	} finally {aborted=true;await running;kernel.reap(p,0,0);await job.wait();await job.close();}
});

test('child tty IPC adapter uses published byte layout and held kernel slave',async()=>{
	const {foregroundPty}=await import('../../../../wasm/xfce/session-wasm/www/proc-kernel.mjs');
	const {child_terminal_endpoint,whack_terminal}=await import('./terminal-host.ts');
	const children=[];
	const k=new ProcKernel({programs:{test:{}},log:()=>{},workerFactory:()=>({postMessage(init){children.push(init);},terminate(){}})});
	const job=await foregroundPty(k,{path:'/bin/test',argv:['top'],envp:[],cwd:'/'},{rows:25,columns:90,pixelWidth:640,pixelHeight:480},{});
	const p=k.procs.get(job.pid),slave=k.endpoints.get(children[0].fds[0].id),tty=slave.obj;
	const observed=[];
	const endpoint=child_terminal_endpoint(m=>{
		observed.push(m);
		switch(m.f){
			case 'tty.isatty':return {value:m.fd===0||m.fd===1};
			case 'tty.getWinSize':return {value:[tty.winsize.cols,tty.winsize.rows]};
			case 'vibe.pty.ioctl':{
				const r=tty.ioctl(slave,p,m.request,0,m.bytes?Uint8Array.from(m.bytes):undefined);
				if(r.value<0)return {error:'tty errno '+(-r.value)};
				return {value:Array.from(r.bytes??[])};
			}
			case 'vibe.pty.read':{
				const r=tty.read(slave,m.max,!m.wait);
				return {value:r.value===-6?[]:r.value===0?null:Array.from(r.bytes)};
			}
			case 'vibe.pty.write':{const r=tty.write(slave,Uint8Array.from(m.data),true);k.changed(tty);return {value:r.value};}
			default:throw Error('unexpected IPC '+m.f);
		}
	});
	try{
		assert.equal(await endpoint.isatty(),true);
		assert.deepEqual(await endpoint.size(),{columns:90,rows:25});
		const original=await endpoint.tcgetattr();
		assert.deepEqual(original,await job.tcgetattr());
		await endpoint.tcsetattr(whack_terminal(original),'flush');
		assert.deepEqual(await job.tcgetattr(),whack_terminal(original));
		assert.deepEqual(await endpoint.read(false,255),new Uint8Array());
		await job.write(Uint8Array.of(9,27,65));
		assert.deepEqual(await endpoint.read(false,255),Uint8Array.of(9,27,65));
		assert.equal(await endpoint.write(Uint8Array.of(65)),1);
		await endpoint.tcsetattr(original,'flush');
		assert.deepEqual(await job.tcgetattr(),original);
		assert.ok(observed.every(m=>!('callerPid'in m)&&!('pid'in m)));
	}finally{k.reap(p,0,0);await job.wait();await job.close();}
});

test('held-14-15 measured WASM counters and renice flow into top fields',async()=>{
	const kernel=new ProcKernel({programs:{test:{}},log:()=>{},workerFactory:()=>({postMessage(){},terminate(){}})});
	const pid=kernel.spawn({program:'test',path:'/bin/test',argv:['test'],cwd:'/'});
	const proc=kernel.procs.get(pid);
	proc.cpu=new BigUint64Array(new SharedArrayBuffer(8));proc.cpu[0]=120000n;
	proc.systemMicros=30000;
	proc.inbox={memory:new WebAssembly.Memory({initial:2,maximum:4,shared:true})};
	proc.heapMax=262144;proc.livePthreads=new Set([1,2]);proc.started=kernel.procfs.bootTime+1000;
	const reader=session_proc_reader(kernel,pid,{userName:async uid=>String(uid),groupName:async gid=>String(gid)});
	const items=['PIDS_ID_PID','PIDS_PRIORITY','PIDS_NICE','PIDS_NLWP','PIDS_TICS_BEGAN','PIDS_TICS_ALL','PIDS_TICS_ALL_DELTA','PIDS_MEM_VIRT','PIDS_MEM_RES','PIDS_MEM_SHR','PIDS_STATE'];
	const {rows}=await session_tasks(reader,items,new Map(),[pid]);
	const row=rows.get(pid);
	assert.equal(row.PIDS_PRIORITY,20n);assert.equal(row.PIDS_NICE,0n);
	assert.equal(row.PIDS_NLWP,3n);assert.equal(row.PIDS_TICS_BEGAN,100n);
	assert.equal(row.PIDS_TICS_ALL,15n);assert.equal(row.PIDS_MEM_VIRT,256n);assert.equal(row.PIDS_MEM_RES,128n);
	assert.equal(row.PIDS_MEM_SHR,undefined);assert.equal(row.PIDS_STATE,undefined);
	assert.equal(kernel.setPriority(pid,5,pid),0);
	assert.equal(kernel.setPriority(pid,0,pid),-2);
	proc.cpu[0]=170000n;
	const next=(await session_tasks(reader,items,rows,[pid])).rows.get(pid);
	assert.equal(next.PIDS_PRIORITY,25n);assert.equal(next.PIDS_NICE,5n);assert.equal(next.PIDS_TICS_ALL_DELTA,5n);
});
