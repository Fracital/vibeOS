// thunar_g_update_user_special_dir (thunar-gio-extensions.c:2201).
// Spawn the actual guest executable, wait for its POSIX completion status,
// then reload GLib-equivalent cached paths. Never rewrite user-dirs here.
import type { Launcher } from '../../vgtk/platform/types';

export async function updateUserSpecialDir(
	launcher:Pick<Launcher,'spawn'|'waitForExit'>,
	xdgName:string,path:string,reload:()=>Promise<void>,
	warn:(message:string)=>void=console.warn,
):Promise<boolean>{
	if(!path.startsWith('/')||!xdgName)return false;
	try{
		if(!launcher.waitForExit)throw Error('Guest wait service unavailable');
		const pid=await launcher.spawn(['xdg-user-dirs-update','--set',xdgName,path]);
		const status=await launcher.waitForExit(pid);
		// g_spawn_command_line_sync succeeds for a completed child even when
		// its wait status is nonzero; upstream still reloads the cache.
		await reload();
		if(status!==0)warn('xdg-user-dirs-update exited with wait status '+status+' for '+xdgName);
		return status===0;
	}catch(error){
		warn('Failed to run xdg-user-dirs-update for '+xdgName+': '+String(error));
		return false;
	}
}
