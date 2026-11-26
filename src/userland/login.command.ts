import type { CommandContext, RegisterCommand } from './registry';
import { loginIO,guestHostid } from './login';
import { main as users } from './coreutils/users';
import { main as who } from './coreutils/who';
import { main as pinky } from './coreutils/pinky';
import { main as hostid } from './coreutils/hostid';
import type { CommandResult } from './coreutils/common';
async function report(ctx:CommandContext,r:CommandResult):Promise<number>{await ctx.write(r.stdout);await ctx.error(r.stderr);return r.status;}
export function registerCommands(register:RegisterCommand):void{
 for(const [name,main] of [['users',users],['who',who],['pinky',pinky]] as const){
  register(name,{async run(ctx){return report(ctx,await main(ctx.argv,loginIO(ctx),ctx.env));}},{upstream:'GNU coreutils 9.7 src/'+name+'.c'});
 }
 register('hostid',{async run(ctx){return report(ctx,await hostid(ctx.argv,{gethostid:()=>guestHostid(ctx)},ctx.env));}},{upstream:'GNU coreutils 9.7 src/hostid.c'});
}
