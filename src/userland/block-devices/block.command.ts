import { sessionBlockRegistry as registry } from './sessionRegistry';
import { openGuestImageBacking } from './guestImageBacking';
import { runLsblk } from './misc-utils/lsblk';
import { runBlkid } from './misc-utils/blkid';
import { runFdisk } from './disk-utils/fdisk';
import { process_fdisk_menu } from './disk-utils/fdisk-menu';
import { runSfdisk } from './disk-utils/sfdisk';
import { runLosetup } from './sys-utils/losetup';
import { runMount, type MountRouting } from './sys-utils/mount';
import { runUmount } from './sys-utils/umount';
import { absolute, type BlockCommandContext, type Result } from './commandTypes';

type Register = (name:string,module:{run(ctx:BlockCommandContext):Promise<number>},meta:{upstream:string})=>void;
let mountRouting:MountRouting|undefined;
export function installBlockMountRouting(routing:MountRouting):void {
	if(mountRouting&&mountRouting!==routing)throw Error('block mount routing already installed');
	mountRouting=routing;
}
const readStdin=async(ctx:BlockCommandContext):Promise<string>=>{
	const decoder=new TextDecoder();let value='';
	for(;;){const bytes=await ctx.read(8192);if(!bytes.length)return value+decoder.decode();value+=decoder.decode(bytes,{stream:true});if(value.length>1024*1024)throw Error('partition script too large');}
};
export function registerCommands(register:Register):void {
	const add=(name:string,source:string,run:(ctx:BlockCommandContext)=>Promise<Result>)=>register(name,{
		async run(ctx){const result=await run(ctx);await ctx.write(result.stdout);await ctx.error(result.stderr);return result.status;}
	},{upstream:'util-linux 2.41.5 '+source});
	add('lsblk','misc-utils/lsblk.c',ctx=>runLsblk(registry,ctx.argv));
	add('blkid','misc-utils/blkid.c',ctx=>runBlkid(registry,ctx.argv));
	register('fdisk',{async run(ctx){
		if(ctx.argv.length===1&&!ctx.argv[0].startsWith('-'))return process_fdisk_menu(registry,absolute(ctx.cwd,ctx.argv[0]),ctx);
		const result=await runFdisk(registry,ctx.argv);await ctx.write(result.stdout);await ctx.error(result.stderr);return result.status;
	}},{upstream:'util-linux 2.41.5 disk-utils/fdisk.c and fdisk-menu.c'});
	add('sfdisk','disk-utils/sfdisk.c',ctx=>runSfdisk(registry,ctx.argv,()=>readStdin(ctx)));
	add('losetup','sys-utils/losetup.c',ctx=>runLosetup(registry,ctx.argv,async(file,ro)=>{
		const path=await ctx.vfs.realpath(absolute(ctx.cwd,file),ctx.caller);
		return openGuestImageBacking(ctx.fs,path,ctx.caller,ro);
	}));
	add('mount','sys-utils/mount.c',ctx=>runMount(registry,ctx,mountRouting));
	add('umount','sys-utils/umount.c',ctx=>runUmount(registry,ctx,mountRouting));
}
