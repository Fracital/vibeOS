// GLib g_shell_parse_argv and g_spawn_command_line_sync as used by
// xfce4-session/ice-layer.c: ice_system (vibeOS Emscripten patch).
// No shell expansions, no host shell and no host process invocation.
import type { Launcher } from '../../vgtk/platform/types';

export type GuestSyncLauncher = Pick<Launcher,'spawn'> & {waitForExit?(pid:number):Promise<number>};
export function shellArgv(command:string):string[] {
	const args:string[]=[];
	let word='',started=false,quote:'"'|"'"|undefined;
	for(let i=0;i<command.length;i++){
		const c=command[i];
		if(quote==="'" ){
			if(c==="'")quote=undefined;
			else word+=c;
			continue;
		}
		if(c==='\\'){
			if(i+1===command.length)throw Error('Text ended just after a backslash');
			const n=command[++i];
			if(n==='\n'&&!quote)continue;
			if(quote==='"'&&!['"','\\','$','`','\n'].includes(n))word+='\\';
			word+=n;started=true;continue;
		}
		if(quote==='"'){
			if(c==='"')quote=undefined;
			else word+=c;
			continue;
		}
		if(c==='"'||c==="'"){quote=c;started=true;continue;}
		if(c===' '||c==='\t'||c==='\n'){
			if(started)args.push(word);
			word='';started=false;continue;
		}
		if(c==='#'&&!started){while(i+1<command.length&&command[i+1]!=='\n')i++;continue;}
		word+=c;started=true;
	}
	if(quote)throw Error('Text ended before matching quote');
	if(started)args.push(word);
	if(!args.length)throw Error('Text was empty (or contained only whitespace)');
	return args;
}

export async function spawnWait(launcher:GuestSyncLauncher,argv:string[],options?:{cwd?:string;env?:Record<string,string>}):Promise<number>{
	if(!launcher.waitForExit)throw Error('Guest child wait is unavailable');
	const pid=await launcher.spawn(argv,options);
	if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Guest child did not start');
	return await launcher.waitForExit(pid);
}

export async function iceSystem(command:string,launcher:GuestSyncLauncher,warn:(message:string)=>void):Promise<number>{
	try{return await spawnWait(launcher,shellArgv(command));}
	catch(error){warn('Failed to run "'+command+'": '+(error instanceof Error?error.message:String(error)));return -1;}
}
