import type { RegisterCommand } from '../registry';
import { main } from './renice';
export function registerCommands(register:RegisterCommand):void {
 register('renice',{async run(ctx){
  const r=await main(ctx.argv,{
   async getpriority(which,pid){const value=await ctx.kernelCall('vibe.proc.getpriority',{which,pid});if(typeof value!=='number'||!Number.isInteger(value)||value< -20||value>19)throw Error('EIO');return value;},
   async setpriority(which,pid,nice){await ctx.kernelCall('vibe.proc.setpriority',{which,pid,nice});},
   async getpwnam(name){try{const text=await ctx.fs.readFile('/etc/passwd',ctx.caller);const row=text.split('\n').map(s=>s.split(':')).find(f=>f[0]===name);return row&&/^[0-9]+$/.test(row[2])?Number(row[2]):null;}catch(e){if((e as {code?:string}).code==='ENOENT')return null;throw e;}},
  },ctx.env);
  await ctx.write(r.stdout);await ctx.error(r.stderr);return r.status;
 }},{upstream:'util-linux 2.41.5 sys-utils/renice.c'});
}
