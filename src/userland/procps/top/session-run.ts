import {apply_signal,signal_action} from './signals.ts';
// Session host adapter for procps-ng 4.0.4 top.c main/frame_make.
// This file owns asynchronous I/O, not an additional terminal line discipline.
import {bottom_items,bot_item_show,type BottomPanel,adj_geometry,calibrate_fields,configs_file,default_rc,do_key,Fieldstab,frame_make,
	parse_args,write_rcfile,zap_fieldstab, type FieldWindow,type PidsStack,type RCF,
	type TaskFormatting,type TopTerminfo,type RCW,type TopInteractive,type TopKeyHost,type TopOptions,type Wcwidth} from './top.ts';
import {initialize_nls,Norm_nlstab} from './top_nls.ts';
import {ProcUnavailable,type ProcReader} from './procfs.ts';
import {session_summary,session_tasks} from './session-proc.ts';

export interface TopRunHost extends TopKeyHost {
	pid:number;
	terminfo?:TopTerminfo;
	configureWindow?(q:RCW):void;
	argv:readonly string[];
	env:Readonly<Record<string,string|undefined>>;
	reader:ProcReader;
	wcwidth:Wcwidth;
	// A layout value from the guest PID allocator, not a host Linux pid_max.
	pidWidth():Promise<number>;
	cpuCount():Promise<number|null>;
	readConfig(path:string):Promise<string|Uint8Array|null>;
	mkdir(path:string,mode:number):Promise<void>;
	writeConfig(path:string,text:string):Promise<void>;
	uid():Promise<number>;
	passwdHome():Promise<string|null>;
	getpwnam(name:string):number|null;
	clock():readonly [number,number,number];
	write(text:string):Promise<void>;
	error(text:string):Promise<void>;
	isatty():Promise<boolean>;
	enter():Promise<void>;
	restore():Promise<void>;
	// Wait must distinguish timeout/resize (refresh) from actual EOF.
	waitInput(ms:number):Promise<{kind:'key';key:string}|{kind:'refresh'}|{kind:'eof'}>;
	sleep(ms:number):Promise<void>;
	showFrame(text:string,summaryRows:number,header:string,message:string,bottom?:BottomPanel|null):Promise<void>;
	aborted():boolean;
	// Authenticated guest signal delivery. Return an unsubscribe callback.
	onSignal?(receive:(sig:number)=>void):()=>void;
	interruptInput?():void;
	invalidate?():void;
	suspendSelf?():Promise<void>;
}

// configs_path / configs_reads (top.c). FS and identity are session-scoped.
export async function configs_reads(host:TopRunHost,myname:string):Promise<{rc:RCF;secure:boolean;path:string}> {
	const rc=default_rc();
	const restrict=await host.readConfig('/etc/toprc');
	let secure=restrict!==null&&restrict.length>0;
	let restrictDelay=rc.delay_time;
	if(secure){const n=Number.parseFloat((typeof restrict==='string'?restrict:new TextDecoder().decode(restrict!)).split('\n')[1]??'');if(Number.isFinite(n))restrictDelay=Math.fround(n);}
	let home=host.env.HOME;
	if(!home?.startsWith('/'))home=(await host.passwdHome())??undefined;
	if(!home?.startsWith('/'))home=undefined;
	let path=home?home+'/.'+myname+'rc':'';
	let text=path?await host.readConfig(path):null;
	if(text===null){
		let config=host.env.XDG_CONFIG_HOME;
		if(!config?.startsWith('/')){
			config=home?home+'/.config':undefined;
			if(config)await host.mkdir(config,0o700).catch(()=>{});
		}
		if(config){
			await host.mkdir(config+'/procps',0o700).catch(()=>{});
			path=config+'/procps/'+myname+'rc';
			text=await host.readConfig(path);
		}
	}
	const source=text===null?'/etc/topdefaultrc':path;
	if(text===null)text=await host.readConfig(source);
	let read=rc;
	if(text!==null){
		const p=configs_file(text,source);
		if(typeof p==='string')throw Error(p);
		read=p;
	}
	if(await host.uid()===0)secure=false;
	if(secure)read.delay_time=restrictDelay;
	return {rc:read,secure,path};
}

function options_from_rc(rc:RCF,secure:boolean):TopOptions {
	const w=rc.win[rc.win_index],flags=w.winflags;
	return {batch:false,loops:-1,secure,width_mode:0,thread_mode:false,delay_time:rc.delay_time,
		summ_mscale:rc.summ_mscale,task_mscale:rc.task_mscale,cpu_sum:Boolean(flags&0x8000),
		cpu_node:Boolean(flags&0x400000),states:Boolean(flags&0x2000),cmdline:Boolean(flags&0x80),idle:Boolean(flags&0x20),
		maxtasks:w.maxtasks,sort_normal:Boolean(flags&4),sortindx:w.sortindx,forest:Boolean(flags&2),ctimes:Boolean(flags&0x40),
		monpids:[],usrseltyp:'',usrselflg:true,usrseluid:null};
}
function options_to_rc(options:TopOptions,rc:RCF){
	const w=rc.win[rc.win_index];
	rc.delay_time=options.delay_time;rc.summ_mscale=options.summ_mscale;rc.task_mscale=options.task_mscale;
	for(const [flag,on] of [[0x8000,options.cpu_sum],[0x400000,options.cpu_node],[0x2000,options.states],[0x80,options.cmdline],
		[0x20,options.idle],[4,options.sort_normal],[2,options.forest],[0x40,options.ctimes]] as [number,boolean][])
		w.winflags=on?w.winflags|flag:w.winflags&~flag;
	w.maxtasks=options.maxtasks;w.sortindx=options.sortindx;
}

// main, with the real session provider and the shared terminal host injected.
// Known missing kernel observations are rendered '?'; no placeholder values.
export async function run_top(host:TopRunHost):Promise<number>{
	initialize_nls();
	const name=host.argv[0].split('/').pop()||'top';
	let entered=false,unsubscribe:(()=>void)|undefined;
	try{
		const {rc,secure,path}=await configs_reads(host,name);
		const opts=options_from_rc(rc,secure);
		const exit=parse_args(host.argv,opts,host.pid,n=>host.getpwnam(n));
		if(exit){if(exit.stdout)await host.write(exit.stdout);if(exit.stderr)await host.error(exit.stderr);return exit.status;}
		options_to_rc(opts,rc);
		const pending:number[]=[];let wakeSleep:(()=>void)|undefined;
		unsubscribe=host.onSignal?.(sig=>{
			if(signal_action(sig,opts.batch)!=='ignore'){pending.push(sig);wakeSleep?.();host.interruptInput?.();}
		});
		if(!opts.batch){
			if(!await host.isatty())throw Error(Norm_nlstab.FAIL_tty_get_txt);
			await host.enter();entered=true;
		}
		const table=Fieldstab.map(f=>({...f}));
		const interactive:TopInteractive={rc,options:opts,table,topPid:null,message:'',quit:false};
		const keyHost:TopKeyHost={
			colorCount:host.terminfo?.colors??0,inspectWcwidth:host.wcwidth,inspectRead:host.inspectRead?(k,t)=>host.inspectRead!(k,t):undefined,showInspection:host.showInspection?p=>host.showInspection!(p):undefined,readKey:()=>host.readKey(),prompt:t=>host.prompt(t),showText:(t,m)=>host.showText(t,m),showFields:(t,c)=>host.showFields(t,c),
			size:()=>host.size(),configureWindow:q=>host.configureWindow?.(q),getpwnam:n=>host.getpwnam(n),promptKey:host.promptKey?t=>host.promptKey!(t):undefined,kill:(p,s)=>host.kill(p,s),setpriority:(p,n)=>host.setpriority(p,n),signalNumber:n=>host.signalNumber(n),
			saveRc:async text=>{if(!path)throw Error('No guest configuration directory');await host.writeConfig(path,text);return path;},
		};
		const windows:FieldWindow[]=rc.win.map((w,i)=>({rc:w,winnum:i+1,begpflg:0,endpflg:0,pflgsall:[],procflgs:[],varcolsz:0,columnhdr:'',usrseltyp:''}));
		interactive.windows=windows;interactive.hidePids=[];windows[rc.win_index].selection={usrseltyp:opts.usrseltyp,usrselflg:opts.usrselflg,usrseluid:opts.usrseluid};
		const FAST_REDRAW_KEYS=new Set([
			'UP','DOWN','LEFT','RIGHT','PGUP','PGDN','HOME','END',
			'<','>','M','P','T','N','R','i','c','S','V','x','y','b','z','B',
			'1','l','t','m','E','e','0','!','v','j','J','L','&','n','#','A','a','w','G',
		]);
		const geometry={w_set:false,w_cols:0,w_rows:0},history={cpu:new Map<string,bigint[]>()};
		let previous=new Map<number,PidsStack>(),previousUptime:number|null=null,first=true,loops=opts.loops;
		let threadMode=opts.thread_mode;
		let cachedRefreshed:Awaited<ReturnType<typeof session_tasks>>|null=null;
		let cachedSample:Awaited<ReturnType<typeof session_summary>>|null=null;
		let cachedItemsKey='';
		let cachedPidWidth:number|null=null;
		let cachedCpuCount:number|null|undefined=undefined;
		let lastSampleAt=0;
		let forceRefresh=true;
		while(!interactive.quit&&!host.aborted()){
			while(pending.length){
				const result=await apply_signal(host,pending.shift()!,opts.batch);
				if(result.exit!==null)return result.exit;
				if(result.redraw){delete interactive.bottom;forceRefresh=true;}
			}
			const w=windows[rc.win_index];
			for(const q of windows)q.usrseltyp=q.selection?.usrseltyp??'';
			const size=await host.size(),g=adj_geometry(geometry,size.columns,size.rows,opts.batch,opts.width_mode,host.env,w.rc);
			const now=Date.now();
			const delayMs=Math.max(1,rc.delay_time*1000);
			const reuseBase=!forceRefresh&&!opts.batch&&cachedRefreshed!==null&&cachedSample!==null
				&&threadMode===opts.thread_mode&&now-lastSampleAt<delayMs;
			const cpuCount=reuseBase&&cachedCpuCount!==undefined?cachedCpuCount:(cachedCpuCount=await host.cpuCount());
			interactive.cpuCount=cpuCount;
			const pidW=reuseBase&&cachedPidWidth!==null?cachedPidWidth:(cachedPidWidth=await host.pidWidth());
			const computedPmax=zap_fieldstab(table,false,pidW,cpuCount??1,0,rc,opts.thread_mode);
			const Cpu_pmax=cpuCount===null?Infinity:computedPmax;
			const items=calibrate_fields(table,rc.mode_altscr?windows:[w],g.Screen_cols,Boolean(rc.mode_altscr),bottom_items(interactive));
			const itemsKey=items.join(',');
			const needRefresh=!reuseBase||itemsKey!==cachedItemsKey;
			if(threadMode!==opts.thread_mode){previous=new Map();previousUptime=null;threadMode=opts.thread_mode;}
			let refreshed:Awaited<ReturnType<typeof session_tasks>>;
			let sample:Awaited<ReturnType<typeof session_summary>>;
			if(needRefresh){
				try{refreshed=await session_tasks(host.reader,items,previous,opts.monpids,opts.thread_mode);}
				catch(error){
					if(!opts.batch&&opts.thread_mode&&error instanceof ProcUnavailable&&error.field==='threads'){
						// H is not equivalent to inventing one thread per process.
						opts.thread_mode=false;threadMode=false;interactive.message=error.message;
						refreshed=await session_tasks(host.reader,items,previous,opts.monpids,false);
					}else throw error;
				}
				if(previousUptime===null){
					if(opts.batch){
						await host.sleep(100);previous=refreshed.rows;previousUptime=refreshed.uptime;
						refreshed=await session_tasks(host.reader,items,previous,opts.monpids,opts.thread_mode);
					}else{
						previousUptime=refreshed.uptime;
					}
				}
				sample=await session_summary(host.reader,refreshed.rows,refreshed.uptime,host.clock(),history);
				cachedRefreshed=refreshed;cachedSample=sample;cachedItemsKey=itemsKey;
				lastSampleAt=Date.now();forceRefresh=false;
			}else{
				refreshed=cachedRefreshed!;
				sample=cachedSample!;
			}
			const et=refreshed.uptime-(previousUptime??refreshed.uptime),scale=100/(Number(host.reader.hertz)*(et<0.01?0.005:et)*(rc.mode_irixps?1:(cpuCount??1)));
			const fmt:TaskFormatting={hertz:host.reader.hertz,Cpu_pmax,Frame_etscale:!rc.mode_irixps&&cpuCount===null?null:Math.fround(scale),
				mem_TOT:sample.mem?.total??null,Restrict_some:false,allowUnknown:true,zero_suppress:Boolean(rc.zero_suppress),
				tics_scaled:rc.tics_scaled,autox:new Set(),wcwidth:host.wcwidth};
			const rows=[...refreshed.rows.values()];interactive.tasks=rows;
			host.configureWindow?.(w.rc);
			let summaryRows=0;
			const bottom=opts.batch?null:bot_item_show(interactive,g.Screen_cols,g.Screen_rows,host.wcwidth);
			const frame=frame_make(sample,rc,windows,table,rows,fmt,name,opts.thread_mode,g.Screen_cols,g.Screen_rows-(bottom?.reserved??0),opts.batch?first:true,opts,g.cpuGraph,g.memGraph,opts.batch?null:host.terminfo??null,n=>summaryRows=n,interactive.hidePids);
			interactive.topPid=w.firstPid??null;
			if(opts.batch)await host.write(frame);
			else await host.showFrame(frame,summaryRows,w.columnhdr,interactive.message,bottom);
			interactive.message='';
			if(needRefresh){previous=refreshed.rows;previousUptime=refreshed.uptime;}
			first=false;
			if(loops>0&&!--loops)break;
			if(opts.batch){
				if(!pending.length)await Promise.race([host.sleep(rc.delay_time*1000),new Promise<void>(resolve=>wakeSleep=resolve)]);
				wakeSleep=undefined;
				forceRefresh=true;
			}
			else {
				const remaining=Math.max(1,rc.delay_time*1000-(Date.now()-lastSampleAt));
				const event=await host.waitInput(remaining);
				if(event.kind==='eof'&&!pending.length)break;
				if(event.kind==='key'){
					await do_key(interactive,keyHost,event.key);
					if(interactive.message){const messages=interactive.messages??(interactive.messages=[]);if(messages.at(-1)!==interactive.message)messages.push(interactive.message);if(messages.length>10)messages.shift();}
					if(!FAST_REDRAW_KEYS.has(event.key))forceRefresh=true;
				}else{
					forceRefresh=true;
				}
			}
		}
		if(opts.batch)await host.write('\n');
		return host.aborted()?130:0;
	}catch(error){
		await host.error(name+': '+String((error as Error).message)+'\n');
		return 1;
	}finally{unsubscribe?.();if(entered)await host.restore();}
}
