// Shared eligibility policy matching vibeos-webapp-menu.h.
// The guest command resolves the actual installed record; never delete files here.
import type { DesktopEntry, Launcher } from '../../../vgtk/platform/types.ts';

export function uninstallDesktopId(entry:DesktopEntry,env:Readonly<Record<string,string>>):string|undefined{
	const dataHome=(env.XDG_DATA_HOME||((env.HOME||'/home/user')+'/.local/share')).replace(/\/+$/,'');
	const prefix=dataHome+'/applications/';
	if(!entry.path.startsWith(prefix))return undefined;
	const id=entry.path.slice(prefix.length);
	if(!id.endsWith('.desktop')||id.includes('/')||id.includes('\\')||id.includes('\0')||entry.id!==id)return undefined;
	if(entry.categories.includes('X-vibeOS-WebApps'))return id;
	if(id.startsWith('vibeos-wasm-')&&entry.categories.includes('X-vibeOS-WebAssembly'))return id;
	return undefined;
}
export async function uninstallApplication(entry:DesktopEntry,env:Readonly<Record<string,string>>,launcher:Pick<Launcher,'spawn'>):Promise<boolean>{
	const id=uninstallDesktopId(entry,env);
	if(!id)return false;
	await launcher.spawn(['vibeos-webapp','--uninstall',id]);
	return true;
}
