import type { RegisterCommand } from '../registry';
import { openInput } from '../input';
import { main } from './hexdump';

export function registerCommands(register: RegisterCommand): void {
 register('hexdump', {async run(ctx) {
  const result = await main(ctx.argv, {
   stdin:{read:ctx.read, seek:async()=>{throw Object.assign(Error('Illegal seek'),{code:'ESPIPE'});},close:async()=>{}},
   open:path=>openInput(ctx,path),
   write:ctx.write,
  },ctx.env);
  await ctx.write(result.stdout);
  await ctx.error(result.stderr);
  return result.status;
 }}, {upstream:'util-linux 2.41.5 text-utils/hexdump.c', description:'Display file contents in hexadecimal, decimal, octal, or ascii'});
}
