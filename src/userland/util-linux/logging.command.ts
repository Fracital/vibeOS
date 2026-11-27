import type {RegisterCommand} from '../registry';
import {guestPath} from '../input';
import {main as logger} from './logger';
import {main as scriptreplay} from './scriptreplay';
import {loginIO} from '../login';
export function registerCommands(register:RegisterCommand):void{
 register('logger',{async run(ctx){
  const r=await logger(ctx.argv,{readFile:p=>ctx.fs.readFileBytes(guestPath(ctx,p),ctx.caller),read:()=>ctx.read(8192),now:()=>new Date(),pid:()=>ctx.pid,error:ctx.error,hostname:async()=>{try{return (await ctx.fs.readFile('/proc/sys/kernel/hostname',ctx.caller)).trim();}catch{return null;}},login:async()=>{const name=ctx.env.LOGNAME??ctx.env.USER;try{return name&&(await loginIO(ctx).passwd(name))?name:null;}catch{return null;}}});
  await ctx.write(r.stdout);await ctx.error(r.stderr);return r.status;
 }},{upstream:'util-linux 2.41.5 misc-utils/logger.c'});
 register('scriptreplay',{async run(ctx){
  const r=await scriptreplay(ctx.argv,{readFile:p=>ctx.fs.readFileBytes(guestPath(ctx,p),ctx.caller),write:ctx.write,sleep:seconds=>new Promise<void>((resolve,reject)=>{
   if(ctx.signal.aborted){reject(Error('Process exited'));return;}
   const abort=()=>{clearTimeout(timer);reject(Error('Process exited'));};
   const timer=setTimeout(()=>{ctx.signal.removeEventListener('abort',abort);resolve();},seconds*1000);ctx.signal.addEventListener('abort',abort,{once:true});
  })});await ctx.write(r.stdout);await ctx.error(r.stderr);return r.status;
 }},{upstream:'util-linux 2.41.5 term-utils/scriptreplay.c'});
}
