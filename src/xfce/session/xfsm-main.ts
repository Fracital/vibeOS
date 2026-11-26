// xfce4-session/main.c, f6e8535b. The Broadway guest starts its session
// bus before the session manager. The exec path is injectable for an
// environment where dbus-launch exists; never invoke the host shell.
import type { FileSystem } from '../../vgtk/platform/types';
import { guestPath,encode,type CommandIO } from './cli.ts';
import { gtkOptionHelp } from './xfce4-session-logout.ts';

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
export type ManagerOptions={kind:'start';disableTcp:boolean}|{kind:'exit';code:0|1;stdout?:string;stderr?:string};
export function parseManagerOptions(argv:readonly string[]):ManagerOptions{
	let disableTcp=false,version=false;
	const program=argv[0]??'xfce4-session';
	const invalid=(message:string):ManagerOptions=>({kind:'exit',code:1,stderr:`xfce4-session: ${message}.\nType 'xfce4-session --help' for usage.\n`});
	for(let i=1;i<argv.length;i++){
		const arg=argv[i];
		if(arg==='--')break;
		if(['--help','-?','--help-all','--help-gtk'].includes(arg))return {kind:'exit',code:0,stdout:gtkOptionHelp(program,arg==='-?'?'help':arg.slice(2),managerEntries)};
		if(arg==='--disable-tcp')disableTcp=true;
		else if(arg==='--version'||arg==='-V')version=true;
		else if(['--display','--class','--name','--gtk-module'].includes(arg)){
			if(i+1===argv.length)return invalid('Missing argument for '+arg);
			i++;
		}else if(/^--(display|class|name|gtk-module)=/.test(arg)||arg==='--g-fatal-warnings')continue;
		else if(arg.startsWith('-')&&arg.length>1)return invalid('Unknown option '+arg);
	}
	if(version)return {kind:'exit',code:0,stdout:'xfce4-session 4.21.2-dev-0a38247 (Xfce 4.21)\n\nCopyright (c) 2003-2026\n\tThe Xfce development team. All rights reserved.\n\nPlease report bugs to <https://gitlab.xfce.org/xfce/xfce4-session>.\n'};
	return {kind:'start',disableTcp};
}
export async function runManagerCommand(io:CommandIO,services:{fs:Pick<FileSystem,'stat'>;initialize():Promise<void>;start(disableTcp:boolean):Promise<number>;ignoreSigpipe():Promise<void>}):Promise<number>{
	const critical=(message:string)=>io.stderr(encode(message+'\n'));
	if(!await requireSessionBus(io.env,io.argv,services.fs,critical))return 0;
	await services.ignoreSigpipe();
	if(io.env.SESSION_MANAGER){critical('Another session manager is already running');return 1;}
	try{await services.initialize();}catch(error){critical('Unable to contact settings server: '+String(error));return 1;}
	const options=parseManagerOptions(io.argv);
	if(options.kind==='exit'){
		if(options.stdout)io.stdout(encode(options.stdout));
		if(options.stderr)io.stderr(encode(options.stderr));
		await io.flush?.();
		return options.code;
	}
	return services.start(options.disableTcp);
}
