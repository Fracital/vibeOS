import type {RegisterCommand} from '../registry';
import {main} from './stty';
export function registerCommands(register:RegisterCommand):void{
 register('stty',{async run(ctx){const r=await main(ctx.argv,{async ioctl(request,bytes){
  const value=await ctx.kernelCall('vibe.pty.ioctl',{fd:0,request,...(bytes?{bytes:Array.from(bytes)}:{})});if(!Array.isArray(value)||!value.every(x=>Number.isInteger(x)&&x>=0&&x<256))throw Error('invalid ioctl response');return Uint8Array.from(value);
 }});await ctx.write(r.stdout);await ctx.error(r.stderr);return r.status;}},{upstream:'GNU coreutils 9.7 src/stty.c'});
}
