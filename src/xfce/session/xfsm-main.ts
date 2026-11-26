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
