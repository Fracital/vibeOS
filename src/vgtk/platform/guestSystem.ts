// Kernel facts for a CLI port's process scope (GuestSystemService), read
// from the session kernel the way a wasm program of the session gets them.
import type {GuestUname,GuestStatvfs} from './types';

// vibeos-uname.c asks the kernel (K.UNAME); vibeos-kfd.js FS.statfsNode asks
// it (VKFILES STATFS) for a node on one of its mounts and keeps Emscripten's
// placeholders otherwise.
export interface GuestSystemKernel {
	uname:GuestUname;
	fs:{mounts():[string,number][]};
	procfs:{mounts():[string,number][];statfs(ino:number):GuestStatvfs|null};
}
export function guestUname(kernel:GuestSystemKernel):GuestUname{
	const {sysname,nodename,release,version,machine}=kernel.uname;
	return {sysname,nodename,release,version,machine};
}
export function guestStatvfs(kernel:GuestSystemKernel,path:string):GuestStatvfs|null{
	if(typeof path!=='string'||!path.startsWith('/')||path.includes('\0'))throw Object.assign(Error('Invalid guest path'),{code:'EINVAL',errno:28});
	const parts:string[]=[];
	for(const part of path.split('/')){if(part==='..')parts.pop();else if(part&&part!=='.')parts.push(part);}
	const clean='/'+parts.join('/');
	const under=(base:string)=>base==='/'||clean===base||clean.startsWith(base+'/');
	// the innermost mount, as the process's own mount table resolves it
	const mount=[...kernel.fs.mounts(),...kernel.procfs.mounts()].filter(([base])=>under(base)).sort((a,b)=>b[0].length-a[0].length)[0];
	return mount?kernel.procfs.statfs(mount[1]):null;
}
