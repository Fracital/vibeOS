// util-linux 2.41.5 sys-utils/losetup.c
// Copyright (C) 2011-2023 Karel Zak <kzak@redhat.com>
// SPDX-License-Identifier: GPL-2.0-or-later
// Initial action dispatch and image setup using session-owned loop handles.
import type { BlockRegistry, BlockInfo, BlockBacking } from '../blockRegistry';
import { rescanPartitions } from '../partitionProbe';
import { ok, fail, parseSize, message, type Result } from '../commandTypes';

const printf_loopdev = (info:BlockInfo):string =>
	info.path+': []: ('+info.backingName+')'+(info.offset?', offset '+info.offset:'')+'\n';

export async function runLosetup(registry:BlockRegistry, argv:readonly string[], openBacking:(file:string,ro:boolean)=>Promise<BlockBacking>):Promise<Result> {
	let find=false,show=false,all=false,detach=false,detachAll=false,readOnly=false,partscan=false,associated=false;
	let offset=0,size:number|undefined,sectorSize=512;
	const operands:string[]=[];
	const long:Record<string,string>={find:'f',show:'show',all:'a',detach:'d','detach-all':'D','read-only':'r','partscan':'P','associated':'j','offset':'o','sizelimit':'sizelimit','sector-size':'b',version:'V'};
	const needs=new Set(['o','sizelimit','b','j']);
	const opts:[string,string?][]=[];
	for(let i=0;i<argv.length;i++){
		const arg=argv[i];
		if(arg==='--'){operands.push(...argv.slice(i+1));break;}
		if(arg.startsWith('--')){
			const [key,...rest]=arg.slice(2).split('='),opt=long[key];
			if(!opt)return fail('losetup',"option not yet ported: "+arg);
			opts.push([opt,rest.length?rest.join('='):needs.has(opt)?argv[++i]:undefined]);
		}else if(arg.startsWith('-')&&arg.length>1){
			for(let j=1;j<arg.length;j++){const opt=arg[j];if(needs.has(opt)){opts.push([opt,arg.slice(j+1)||argv[++i]]);break;}opts.push([opt]);}
		}else operands.push(arg);
	}
	try{
		for(const [opt,val] of opts){
			if(needs.has(opt)&&val===undefined)return fail('losetup','option requires an argument: '+opt);
			switch(opt){
				case 'f':find=true;break;case 'show':show=true;break;case 'a':all=true;break;case 'd':detach=true;break;case 'D':detachAll=true;break;
				case 'r':readOnly=true;break;case 'P':partscan=true;break;case 'j':associated=true;operands.push(val!);break;
				case 'o':offset=parseSize(val!);break;case 'sizelimit':size=parseSize(val!);break;case 'b':sectorSize=parseSize(val!);break;
				case 'V':return ok('losetup from util-linux 2.41.5\n');default:return fail('losetup','option not yet ported: -'+opt);
			}
		}
		const loops=registry.list().filter(info=>!info.parent);
		if([find,all,detach,detachAll,associated].filter(Boolean).length>1)return fail('losetup','mutually exclusive actions');
		if(all||associated)return ok(loops.filter(info=>!associated||info.backingName===operands[0]).map(printf_loopdev).join(''));
		if(detach||detachAll){if(!detachAll&&!operands.length)return fail('losetup','no loop device specified');for(const path of detachAll?loops.map(info=>info.path):operands)await registry.detachLoop(path);return ok();}
		if(find&&!operands.length){let n=0;while(loops.some(info=>info.minor===n))n++;return ok('/dev/loop'+n+'\n');}
		if(!find&&operands.length===1)return ok(printf_loopdev(registry.get(operands[0]).info));
		if((find&&operands.length!==1)||(!find&&operands.length!==2))return fail('losetup','unsupported arguments');
		const number=find?undefined:Number(/^\/dev\/loop(\d+)$/.exec(operands[0])?.[1]);
		if(!find&&!Number.isSafeInteger(number))return fail('losetup','invalid loop device');
		const file=operands.at(-1)!,backing=await openBacking(file,readOnly);
		let info:BlockInfo;
		try{info=registry.attachLoop(backing,{number,offset,size,sectorSize,readOnly});}
		catch(error){await backing.close?.();throw error;}
		if(partscan){try{await rescanPartitions(registry,info.path);}catch(error){await registry.detachLoop(info.path);throw error;}}
		return ok(show?info.path+'\n':'');
	}catch(error){return fail('losetup',message(error));}
}
