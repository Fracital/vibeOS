import type {RegisterCommand} from '../registry';
import {main} from './uuidgen';
export function registerCommands(register:RegisterCommand):void{
 register('uuidgen',{async run(ctx){
  const result=await main(ctx.argv,{random:bytes=>crypto.getRandomValues(bytes),now:()=>Date.now(),write:ctx.write,signal:ctx.signal},ctx.env);
  await ctx.write(result.stdout);await ctx.error(result.stderr);return result.status;
 }},{upstream:'util-linux 2.41.5 misc-utils/uuidgen.c',description:'Create a new UUID value'});
}
