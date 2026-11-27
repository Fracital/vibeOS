import type { CommandContext, RegisterCommand } from '../registry';
import { openInput } from '../input';
import { main as factor } from './factor';
import { main as numfmt } from './numfmt';
import { main as tsort } from './tsort';
import { main as digest } from './digest';
import type { CommandResult } from './common';

async function report(ctx: CommandContext, result: CommandResult): Promise<number> {
 await ctx.write(result.stdout);
 await ctx.error(result.stderr);
 return result.status;
}

export function registerCommands(register: RegisterCommand): void {
 register('factor', {async run(ctx) {
  return report(ctx, await factor(ctx.argv, {read:ctx.read, write:ctx.write, signal:ctx.signal}, ctx.env));
 }}, {upstream:'GNU coreutils 9.7 src/factor.c', description:'Print prime factors'});
 register('numfmt', {async run(ctx) {
  return report(ctx, await numfmt(ctx.argv, {read:ctx.read, write:ctx.write}, ctx.env));
 }}, {upstream:'GNU coreutils 9.7 src/numfmt.c', description:'Convert numbers to/from human-readable strings'});
 register('tsort', {async run(ctx) {
  return report(ctx, await tsort(ctx.argv, {read:ctx.read, open:path=>openInput(ctx,path)}));
 }}, {upstream:'GNU coreutils 9.7 src/tsort.c', description:'Perform topological sort'});
 for (const name of ['sha224sum','sha384sum','sha512sum','b2sum','cksum'] as const) {
  register(name, {async run(ctx) {
   return report(ctx, await digest(name, ctx.argv, {
    stdin:{read:ctx.read, close:async()=>{}},
    open:path=>openInput(ctx,path),
    write:ctx.write,
   }, ctx.env));
  }}, {upstream:'GNU coreutils 9.7 src/digest.c, src/cksum.c', description:'Print or verify checksums'});
 }
}
