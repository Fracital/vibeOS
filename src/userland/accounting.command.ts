import type { CommandContext, RegisterCommand } from './registry';
import { dfIO, freeIO, uptimeIO, processorCounts } from './accounting';
import { main as df } from './coreutils/df';
import { main as free } from './procps/free';
import { main as uptime } from './procps/uptime';
import { main as nproc } from './coreutils/nproc';
import type { CommandResult } from './coreutils/common';
async function report(ctx:CommandContext,r:CommandResult):Promise<number>{await ctx.write(r.stdout);await ctx.error(r.stderr);return r.status;}
export function registerCommands(register:RegisterCommand):void{
 register('df',{async run(ctx){return report(ctx,await df(ctx.argv,await dfIO(ctx),ctx.env));}},{upstream:'GNU coreutils 9.7 src/df.c'});
 register('free',{async run(ctx){return report(ctx,await free(ctx.argv,freeIO(ctx),ctx.env));}},{upstream:'procps-ng 4.0.4 src/free.c'});
 register('uptime',{async run(ctx){return report(ctx,await uptime(ctx.argv,uptimeIO(ctx),ctx.env));}},{upstream:'procps-ng 4.0.4 src/uptime.c'});
 register('nproc',{async run(ctx){return report(ctx,await nproc(ctx.argv,processorCounts(ctx),ctx.env));}},{upstream:'GNU coreutils 9.7 src/nproc.c'});
}
