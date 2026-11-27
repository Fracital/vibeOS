import type {RegisterCommand} from './registry';
import {dataIO} from './dataIO';
import {main as sysctl} from './procps/sysctl';
import {main as lsmem} from './util-linux/lsmem';
import {main as lslocks} from './util-linux/lslocks';
import {main as lscpu} from './util-linux/lscpu';
import {main as dmesg} from './util-linux/dmesg';
export function registerCommands(register:RegisterCommand):void{
 for(const [name,main,upstream] of [['sysctl',sysctl,'procps-ng 4.0.4 src/sysctl.c'],['lsmem',lsmem,'util-linux 2.41.5 sys-utils/lsmem.c'],['lscpu',lscpu,'util-linux 2.41.5 sys-utils/lscpu.c'],['dmesg',dmesg,'util-linux 2.41.5 sys-utils/dmesg.c']] as const)register(name,{async run(ctx){const r=await main(ctx.argv,dataIO(ctx));await ctx.write(r.stdout);await ctx.error(r.stderr);return r.status;}},{upstream});
 register('lslocks',{async run(ctx){
  const r=await lslocks(ctx.argv,{...dataIO(ctx),async fdInfo(p){const st=await ctx.vfs.stat(p,ctx.caller);return {inode:BigInt(st.ino),size:BigInt(st.size),path:await ctx.vfs.readlink(p,ctx.caller)};}});
  await ctx.write(r.stdout);await ctx.error(r.stderr);return r.status;
 }},{upstream:'util-linux 2.41.5 misc-utils/lslocks.c'});
}
