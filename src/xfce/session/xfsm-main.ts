// xfce4-session/main.c, f6e8535b. The Broadway guest starts its session
// bus before the session manager. The exec path is injectable for an
// environment where dbus-launch exists; never invoke the host shell.
import type { FileSystem } from '../../vgtk/platform/types';
import { guestPath,encode,type CommandIO } from './cli.ts';
import { gdkDebugFlags, gdkTryingBackend } from './gdk-debug.ts';


export async function requireSessionBus(
	env:Readonly<Record<string,string>>, argv:readonly string[],
	fs:Pick<FileSystem,'stat'>,
	critical:(message:string)=>void,
	exec?: (program:string,argv:string[])=>Promise<void>,
):Promise<boolean>{
	if(env.DBUS_SESSION_BUS_ADDRESS!==undefined)return true;
	const path=await findProgramInPath('dbus-launch',env,fs);
	if(!path){critical('dbus-launch not found, the desktop will not work properly!');return true;}
	if(argv[0]?.startsWith('dbus-launch'))throw Error('dbus-launch recursion');
	const next=[path,'--sh-syntax','--exit-with-session',...argv];
	try{
		if(!exec)throw Error('Guest process exec replacement unavailable');
		await exec('dbus-launch',next);
	}catch(error){critical('Could not spawn '+path+': '+(error instanceof Error?error.message:String(error)));}
	return false;
}

// g_find_program_in_path over the guest filesystem only.
export async function findProgramInPath(name:string,env:Readonly<Record<string,string>>,fs:Pick<FileSystem,'stat'>):Promise<string|undefined>{
	const paths=name.includes('/')?[name]:(env.PATH??'/usr/local/bin:/usr/bin:/bin').split(':').map(dir=>(dir||'.')+'/'+name);
	for(const path of paths){
		const candidate=guestPath(env.PWD??'/',path);
		try{
			const info=await fs.stat(candidate);
			if(!info.directory&&info.executable===true)return candidate;
		}catch{/* absent or not executable */}
	}
}

// main.c GOption entries. The boot host consumes only the continue result;
// terminating options use the real command's allocated stdout/stderr.
const managerEntries=[
	['disable-tcp','','Disable binding to TCP ports'],
	['version','V','Print version information and exit'],
] as const;
export type ManagerOptions={kind:'start';disableTcp:boolean;stderr?:string}|{kind:'exit';code:0|1;stdout?:string;stderr?:string};
// The standalone daemon is linked against the debug-enabled GTK option
// group. Unlike the multicall logout binary its help alias is -h.
export function managerHelp(program:string,topic:string):string{
	const line=(option:string,description:string)=>'  '+option.padEnd(25)+description+'\n';
	let result='Usage:\n  '+program.split('/').at(-1)+' [OPTION\u2026]\n\n';
	if(topic!=='help-gtk')result+='Help Options:\n'+line('-h, --help','Show help options')+line('--help-all','Show all help options')+line('--help-gtk','Show GTK+ Options')+'\n';
	if(topic!=='help')result+='GTK+ Options\n'+line('--class=CLASS','Program class as used by the window manager')+line('--name=NAME','Program name as used by the window manager')+
		(topic==='help-gtk'?line('--display=DISPLAY','X display to use'):'')+
		line('--gdk-debug=FLAGS','GDK debugging flags to set')+line('--gdk-no-debug=FLAGS','GDK debugging flags to unset')+
		line('--gtk-module=MODULES','Load additional GTK+ modules')+line('--g-fatal-warnings','Make all warnings fatal')+
		line('--gtk-debug=FLAGS','GTK+ debugging flags to set')+line('--gtk-no-debug=FLAGS','GTK+ debugging flags to unset')+'\n';
	if(topic!=='help-gtk')result+='Application Options:\n'+managerEntries.map(([long,short,desc])=>line(short?'-'+short+', --'+long:'--'+long,desc)).join('')+line('--display=DISPLAY','X display to use')+'\n';
	return result;
}
export function parseManagerOptions(argv:readonly string[],env:Readonly<Record<string,string>>={}):ManagerOptions{
	let disableTcp=false,version=false,display:string|undefined,debugOutput='';
	const program=argv[0]??'xfce4-session';
	const invalid=(message:string):ManagerOptions=>({kind:'exit',code:1,stderr:debugOutput+`xfce4-session: ${message}.\nType 'xfce4-session --help' for usage.\n`});
	// gdk_pre_parse reads $GDK_DEBUG before any option callback runs
	let debug=gdkDebugFlags(env,[],text=>{debugOutput+=text;});
	const debugOption=(name:string,value:string):string|undefined=>{
		const next=gdkDebugFlags({},[[name,value]],text=>{debugOutput+=text;});
		if(next.error)return next.error;
		debug={flags:name==='gdk-debug'?new Set([...debug.flags,...next.flags]):new Set([...debug.flags].filter(key=>!next.flags.has(key)))};
		return undefined;
	};
	for(let i=1;i<argv.length;i++){
		const arg=argv[i];
		if(arg==='--')break;
		if(['--help','-h','-?','--help-all','--help-gtk'].includes(arg))return {kind:'exit',code:0,stdout:managerHelp(program,arg.startsWith('--')?arg.slice(2):'help')};
		if(arg==='--disable-tcp')disableTcp=true;
		else if(arg==='--version'||arg==='-V')version=true;
		else if(['--display','--class','--name','--gtk-module','--gdk-debug','--gdk-no-debug','--gtk-debug','--gtk-no-debug'].includes(arg)){
			if(i+1===argv.length)return invalid('Missing argument for '+arg);
			if(arg==='--display')display=argv[i+1];
			if(arg==='--gdk-debug'||arg==='--gdk-no-debug'){const error=debugOption(arg.slice(2),argv[i+1]);if(error)return invalid(error);}
			i++;
		}else if(arg.startsWith('--display='))display=arg.slice(10);
		else if(/^--gdk-(no-)?debug=/.test(arg)){
			const eq=arg.indexOf('='),error=debugOption(arg.slice(2,eq),arg.slice(eq+1));
			if(error)return invalid(error);
		}
		else if(/^--(class|name|gtk-module|gdk-debug|gdk-no-debug|gtk-debug|gtk-no-debug)=/.test(arg)||arg==='--g-fatal-warnings')continue;
		else if(arg.startsWith('-')&&arg.length>1)return invalid('Unknown option '+arg);
	}
	// gtk_init_with_args opens the display after parsing the options. The
	// wasm Broadway GDK opens only its own display: a --display name or a
	// $DISPLAY fails, and the message names the --display argument (empty
	// without one), as the wasm build prints it.
	if(debug.flags.has('misc'))debugOutput+=gdkTryingBackend();
	if(display!==undefined||env.DISPLAY!==undefined)return invalid('Cannot open display: '+(display??''));
	if(version)return {kind:'exit',code:0,...(debugOutput?{stderr:debugOutput}:{}),stdout:'xfce4-session 4.21.2-dev-0a38247 (Xfce 4.21)\n\nCopyright (c) 2003-2026\n\tThe Xfce development team. All rights reserved.\n\nPlease report bugs to <https://gitlab.xfce.org/xfce/xfce4-session/-/issues>.\n'};
	return {kind:'start',disableTcp,...(debugOutput?{stderr:debugOutput}:{})};
}
// Exact structural subset of ce9c85dc NativeBootProcess, kept here so
// owner unit tests can run against the pre-integration vgtk tree.
export interface SessionBootProcess {
	readonly pid:number;
	stdout(bytes:Uint8Array):Promise<void>;
	stderr(bytes:Uint8Array):Promise<void>;
	setSignalDisposition(signal:number,disposition:'default'|'ignore'):Promise<void>;
	exit(code:number):Promise<void>;
}
export type ManagerLog=(level:'WARNING'|'CRITICAL',message:string)=>void;
export function managerLogLine(pid:number,level:'WARNING'|'CRITICAL',message:string,color:boolean,now=new Date(),program='process'):string{
	const pad=(n:number,w=2)=>String(n).padStart(w,'0');
	const time=pad(now.getHours())+':'+pad(now.getMinutes())+':'+pad(now.getSeconds())+'.'+pad(now.getMilliseconds(),3);
	const reset='\x1b[0m';
	return '\n('+program+':'+pid+'): xfce4-session-'+(color?'\x1b[1;'+(level==='WARNING'?'33':'35')+'m'+level+reset:level)+' **: '+(color?'\x1b[34m'+time+reset:time)+': '+message+'\n';
}
type MainIO=Pick<CommandIO,'argv'|'env'|'stdout'|'stderr'|'flush'>;
export interface ManagerMainServices{
	fs:Pick<FileSystem,'stat'>;
	initialize():Promise<void>;
	ignoreSigpipe():Promise<void>;
	log?:ManagerLog;
}
export async function prepareManagerMain(io:MainIO,services:ManagerMainServices):Promise<ManagerOptions>{
	const log:ManagerLog=services.log??((_level,message)=>io.stderr(encode(message+'\n')));
	if(!await requireSessionBus(io.env,io.argv,services.fs,message=>log('CRITICAL',message)))return {kind:'exit',code:0};
	await services.ignoreSigpipe();
	if(io.env.SESSION_MANAGER){log('WARNING','Another session manager is already running');return {kind:'exit',code:1};}
	try{await services.initialize();}catch(error){
		log('CRITICAL','Unable to contact settings server: '+(error instanceof Error?error.message:String(error)));
		return {kind:'exit',code:1};
	}
	const options=parseManagerOptions(io.argv,io.env);
	if(options.stderr)io.stderr(encode(options.stderr));
	if(options.kind==='exit'&&options.stdout)io.stdout(encode(options.stdout));
	return options;
}
export async function runManagerCommand(io:MainIO,services:ManagerMainServices&{start(disableTcp:boolean):Promise<number>}):Promise<number>{
	const options=await prepareManagerMain(io,services);
	await io.flush?.();
	return options.kind==='exit'?options.code:services.start(options.disableTcp);
}
