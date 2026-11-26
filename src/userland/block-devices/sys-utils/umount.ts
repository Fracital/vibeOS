// util-linux 2.41.5 sys-utils/umount.c; umount_one dispatch.
// Copyright (C) 2011 Red Hat, Inc. Written by Karel Zak.
// SPDX-License-Identifier: GPL-2.0-or-later
import type { BlockRegistry } from '../blockRegistry';
import type { MountRouting } from './mount';
import { absolute,ok,fail,message,type Result,type BlockCommandContext } from '../commandTypes';
export async function runUmount(registry:BlockRegistry,ctx:BlockCommandContext,routing?:MountRouting):Promise<Result>{
	let verbose=false;const operands:string[]=[];
	for(const arg of ctx.argv){
		if(arg==='-V'||arg==='--version')return ok('umount from util-linux 2.41.5 (libmount 2.41.5)\n');
		if(arg==='-v'||arg==='--verbose'){verbose=true;continue;}
		if(arg.startsWith('-'))return fail('umount','option not yet ported: '+arg,1);
		operands.push(arg);
	}
	if(!operands.length)return fail('umount','bad usage',1);
	let stdout='',stderr='',status=0;
	for(const spec of operands){
		const path=absolute(ctx.cwd,spec);
		const mount=registry.listMounts().find(m=>m.target===path||m.source===path);
		if(!mount){stderr+='umount: '+path+': not mounted.\n';status|=32;continue;}
		try{
			if(!routing)throw Error('mounted filesystem routing is not available in this session');
			await routing.unmount(mount.target,ctx);
			if(verbose)stdout+='umount: '+mount.source+' unmounted\n';
		}catch(error){stderr+='umount: '+path+': '+message(error)+'\n';status|=32;}
	}
	return {stdout,stderr,status};
}
