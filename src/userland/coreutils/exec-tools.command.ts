import type {RegisterCommand} from '../registry';
import {main,type ExecName} from './exec-tools';
export function registerCommands(register:RegisterCommand):void{
 for(const name of ['nice','nohup','stdbuf'] as ExecName[])register(name,{async run(ctx){
  const result=await main(name,ctx.argv,{
   async getpriority(){const n=await ctx.kernelCall('vibe.proc.getpriority',{which:0,pid:0});if(typeof n!=='number'||!Number.isInteger(n)||n< -20||n>19)throw Error('Invalid priority');return n;},
   async setpriority(n){await ctx.kernelCall('vibe.proc.setpriority',{which:0,pid:0,nice:n});},
   // No inherited exec or libc preload provider in held-14-15-v2.
  },ctx.env);await ctx.write(result.stdout);await ctx.error(result.stderr);return result.status;
 }},{upstream:'GNU coreutils 9.7 src/'+name+'.c'});
}
