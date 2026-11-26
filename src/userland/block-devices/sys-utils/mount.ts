// util-linux 2.41.5 sys-utils/mount.c; mount table listing and single
// device dispatch. No claim of mount success without real VFS routing.
// Copyright (C) 2011 Red Hat, Inc. Written by Karel Zak.
// SPDX-License-Identifier: GPL-2.0-or-later
import type { BlockRegistry } from '../blockRegistry';
import { probeFilesystem } from '../filesystemProbe';
import { absolute,ok,fail,message,type Result,type BlockCommandContext } from '../commandTypes';

export interface MountRouting {
	// Must validate caller authorization and target, and install the real
	// driver into the native and Dusk path routing before reporting success.
	mount(source:string,target:string,type:string,options:readonly string[],ctx:BlockCommandContext):Promise<void>;
	unmount(target:string,ctx:BlockCommandContext):Promise<void>;
}
const unescapeField=(value:string)=>value.replace(/\\([0-7]{3})/g,(_,digits)=>String.fromCharCode(parseInt(digits,8)));
export function list_mounts(content:string,types?:string[]):string {
	return content.split('\n').filter(Boolean).flatMap(line=>{
		const [source,target,type,options]=line.split(' ');
		if(!options||types&&!types.includes(type))return [];
		return [unescapeField(source)+' on '+unescapeField(target)+' type '+type+' ('+options+')\n'];
	}).join('');
}
export async function runMount(registry:BlockRegistry,ctx:BlockCommandContext,routing?:MountRouting):Promise<Result>{
	let type:string|undefined,options:string[]=[],verbose=false;const operands:string[]=[];
	for(let i=0;i<ctx.argv.length;i++){
		const arg=ctx.argv[i];
		if(arg==='-V'||arg==='--version')return ok('mount from util-linux 2.41.5 (libmount 2.41.5)\n');
		if(arg==='-t'||arg==='--types'){type=ctx.argv[++i];if(!type)return fail('mount','option requires an argument: '+arg,1);continue;}
		if(arg==='-o'||arg==='--options'){const value=ctx.argv[++i];if(!value)return fail('mount','option requires an argument: '+arg,1);options.push(...value.split(','));continue;}
		if(arg==='-r'||arg==='--read-only'){options.push('ro');continue;}
		if(arg==='-w'||arg==='--rw'){options.push('rw');continue;}
		if(arg==='-v'||arg==='--verbose'){verbose=true;continue;}
		if(arg.startsWith('-'))return fail('mount','option not yet ported: '+arg,1);
		operands.push(arg);
	}
	if(!operands.length){
		try{return ok(list_mounts(await ctx.fs.readFile('/proc/self/mounts',ctx.caller),type?.split(',')));}
		catch(error){return fail('mount',message(error),2);}
	}
	if(operands.length!==2)return fail('mount','fstab lookup not yet ported',1);
	const source=absolute(ctx.cwd,operands[0]),target=absolute(ctx.cwd,operands[1]);
	try{
		const device=registry.get(source);
		const st=await ctx.fs.stat(target,ctx.caller);
		if(!st.isDirectory)return fail('mount',target+': mount point is not a directory.',32);
		if(!type||type==='auto')type=(await probeFilesystem(device))?.find(([name])=>name==='TYPE')?.[1];
		if(!type)return fail('mount',target+': unknown filesystem type.',32);
		if(!routing)return fail('mount',target+': mounted filesystem routing is not available in this session.',32);
		await routing.mount(source,target,type,options,ctx);
		return ok(verbose?'mount: '+source+' mounted on '+target+'.\n':'');
	}catch(error){return fail('mount',target+': '+message(error),32);}
}
