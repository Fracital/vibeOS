import type {RegisterCommand} from './registry';
import {main,type PrivilegeName} from './privilege-tools';
import {guestPath} from './input';
export function registerCommands(register:RegisterCommand):void{
 for(const name of ['runcon','chcon','chroot','unshare','nsenter','setpriv'] as PrivilegeName[])register(name,{async run(ctx){
  const r=await main(name,ctx.argv,{stat:path=>ctx.vfs.stat(guestPath(ctx,path),ctx.caller)},ctx.env);
  await ctx.write(r.stdout);await ctx.error(r.stderr);return r.status;
 }},{upstream:(['runcon','chcon','chroot'].includes(name)?'GNU coreutils 9.7 src/':'util-linux 2.41.5 sys-utils/')+name+'.c'});
}
