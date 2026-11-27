import type {CommandContext} from './registry';
import {guestPath} from './input';
export interface DataIO{
 read(path:string):Promise<string>;
 list(path:string):Promise<string[]>;
 stat(path:string):Promise<{mode:number;isDirectory:boolean;isFile:boolean}>;
 realpath(path:string):Promise<string>;
 write(path:string,text:string):Promise<void>;
 readStdin():Promise<string>;
}
export const dataIO=(ctx:CommandContext):DataIO=>({
 read:p=>ctx.fs.readFile(guestPath(ctx,p),ctx.caller),
 list:p=>ctx.fs.readdir(guestPath(ctx,p),ctx.caller),
 stat:p=>ctx.vfs.stat(guestPath(ctx,p),ctx.caller),
 realpath:p=>ctx.vfs.realpath(guestPath(ctx,p),ctx.caller),
 write:async(p,t)=>{await ctx.fs.writeFile(guestPath(ctx,p),t,ctx.caller);},
 async readStdin(){const d=new TextDecoder();let s='';for(;;){const b=await ctx.read(8192);if(!b.length)return s+d.decode();s+=d.decode(b,{stream:true});}},
});
