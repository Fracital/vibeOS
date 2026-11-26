// xfce4-session/main.c, f6e8535b. The Broadway guest starts its session
// bus before the session manager. The exec path is injectable for an
// environment where dbus-launch exists; never invoke the host shell.
import type { FileSystem } from '../../vgtk/platform/types';
import { guestPath } from './cli.ts';

export async function requireSessionBus(
	env:Readonly<Record<string,string>>, argv:readonly string[],
	fs:Pick<FileSystem,'stat'>,
	critical:(message:string)=>void,
	exec?: (program:string,argv:string[])=>Promise<void>,
):Promise<boolean>{
	if(env.DBUS_SESSION_BUS_ADDRESS!==undefined)return true;
	let path:string|undefined;
	for(const dir of (env.PATH??'/usr/local/bin:/usr/bin:/bin').split(':')){
		const candidate=guestPath(env.PWD??'/',(dir||'.')+'/dbus-launch');
		try{
			const info=await fs.stat(candidate);
			if(!info.directory&&info.executable===true){path=candidate;break;}
		}catch{/* g_find_program_in_path continues */}
	}
	if(!path){critical('dbus-launch not found, the desktop will not work properly!');return true;}
	if(argv[0]?.startsWith('dbus-launch'))throw Error('dbus-launch recursion');
	const next=[path,'--sh-syntax','--exit-with-session',...argv];
	try{
		if(!exec)throw Error('Guest process exec replacement unavailable');
		await exec('dbus-launch',next);
	}catch(error){critical('Could not spawn '+path+': '+(error instanceof Error?error.message:String(error)));}
	return false;
}
