import type {RegisterCommand} from '../registry';
import {main as special,type SpecialName} from './special-files';
import {main as shred} from './shred';
import {guestPath} from '../input';
export function registerCommands(register:RegisterCommand):void{
 for(const name of ['mkfifo','mknod'] as SpecialName[])register(name,{async run(ctx){const r=await special(name,ctx.argv,{
  umask:async()=>0, // Only used to form a request; no node is created without a kernel provider.
  create:async()=>{throw Object.assign(Error('special inode creation provider unavailable'),{code:'ENOSYS'});},
 },ctx.env);await ctx.write(r.stdout);await ctx.error(r.stderr);return r.status;}},{upstream:'GNU coreutils 9.7 src/'+name+'.c'});
 register('shred',{async run(ctx){const r=await shred(ctx.argv,{
  signal:ctx.signal,progress:ctx.error,
  random:async(n,source)=>{if(source!==undefined)throw Error('random-source stream provider unavailable');return crypto.getRandomValues(new Uint8Array(n));},
  async open(path,force){
   if(path==='-')throw Error('seekable stdout provider unavailable');const p=guestPath(ctx,path),s=await ctx.vfs.lstat(p,ctx.caller);
   if(!s.isFile||s.isSymlink)throw Error('regular non-symlink file required');
   if(force&&!(s.mode&0o200))throw Error('descriptor chmod provider unavailable');
   const {handle}=await ctx.fs.openHandle(p,1,ctx.caller);
   try{const f=await ctx.fs.fstatHandle(handle,ctx.caller);if(!f.isFile||f.size!==s.size)throw Error('file changed during open');
    return {size:f.size,block:s.blksize,write:async(b,o)=>(await ctx.fs.writeHandle(handle,b,o,ctx.caller)).bytesWritten,sync:()=>ctx.fs.fsyncHandle(handle,ctx.caller),truncate:n=>ctx.fs.ftruncateHandle(handle,n,ctx.caller),close:()=>ctx.fs.closeHandle(handle,ctx.caller)};
   }catch(e){await ctx.fs.closeHandle(handle,ctx.caller);throw e;}
  }
 },ctx.env);await ctx.write(r.stdout);await ctx.error(r.stderr);return r.status;}},{upstream:'GNU coreutils 9.7 src/shred.c'});
}
