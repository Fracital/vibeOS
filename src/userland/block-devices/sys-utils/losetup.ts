// util-linux 2.41.5 sys-utils/losetup.c
// Copyright (C) 2011-2023 Karel Zak <kzak@redhat.com>
// SPDX-License-Identifier: GPL-2.0-or-later
// Initial action dispatch and image setup using session-owned loop handles.
import type { BlockRegistry, BlockInfo, BlockBacking } from '../blockRegistry';
import { rescanPartitions } from '../partitionProbe';
import { ok, fail, parseSize, message, type Result } from '../commandTypes';

const printf_loopdev = (info:BlockInfo):string =>
	info.path+': []: ('+info.backingName+')'+(info.offset?', offset '+info.offset:'')+(info.sizeLimit?', sizelimit '+info.sizeLimit:'')+'\n';

// Column metadata follows sys-utils/losetup.c infos[] and add_loopdev_line().
// Unknown backing device/inode data stays null; never borrow host metadata.
const columnsAll=['NAME','AUTOCLEAR','BACK-FILE','BACK-INO','BACK-MAJ:MIN','BACK-MAJ','BACK-MIN','MAJ:MIN','MAJ','MIN','OFFSET','PARTSCAN','REF','RO','SIZELIMIT','DIO','LOG-SEC'];
const columnsDefault=['NAME','SIZELIMIT','OFFSET','AUTOCLEAR','RO','BACK-FILE','DIO','LOG-SEC'];
const numeric=new Set(['AUTOCLEAR','BACK-INO','MAJ','MIN','OFFSET','PARTSCAN','RO','SIZELIMIT','DIO','LOG-SEC']);
type Cell=string|number|boolean|null;
const add_loopdev_line=(info:BlockInfo,column:string):Cell=>{
 switch(column){
  case 'NAME':return info.path;
  case 'BACK-FILE':return info.backingName;
  case 'OFFSET':return info.offset;
  case 'SIZELIMIT':return info.sizeLimit??0;
  case 'MAJ:MIN':return info.major+':'+info.minor;
  case 'MAJ':return info.major;
  case 'MIN':return info.minor;
  case 'AUTOCLEAR':case 'DIO':return false;
  case 'RO':return info.readOnly;
  case 'PARTSCAN':return !!info.partscan;
  case 'LOG-SEC':return info.sectorSize;
  case 'REF':return info.reference??null;
  default:return null;
 }
};
const show_table=(loops:BlockInfo[],columns:string[],json:boolean,raw:boolean,noHeadings:boolean):string=>{
 const rows=loops.map(info=>columns.map(column=>add_loopdev_line(info,column)));
 if(json){
  const bodies=rows.map(row=>'      {\n'+row.map((value,index)=>'         '+JSON.stringify(columns[index].toLowerCase())+': '+JSON.stringify(value)).join(',\n')+'\n      }');
  return '{\n   "loopdevices": [\n'+bodies.join(',').replaceAll('},      {','},{')+'\n   ]\n}\n';
 }
 if(!rows.length)return '';
 const display=rows.map(row=>row.map(value=>value===null?'':typeof value==='boolean'?String(Number(value)):String(value)));
 if(raw){
  const escape=(value:string)=>value.replace(/[\x00-\x20\\\x7f]/g,ch=>'\\x'+ch.charCodeAt(0).toString(16).padStart(2,'0'));
  return [...(noHeadings?[]:[columns.join(' ')]),...display.map(row=>row.map(escape).join(' '))].join('\n')+'\n';
 }
 const widths=columns.map((column,i)=>Math.max(noHeadings?0:column.length,...display.map(row=>row[i].length)));
 const format=(row:string[])=>row.map((value,i)=>numeric.has(columns[i])?value.padStart(widths[i]):i===row.length-1?value:value.padEnd(widths[i])).join(' ');
 return [...(noHeadings?[]:[format(columns)]),...display.map(format)].join('\n')+'\n';
};

export async function runLosetup(registry:BlockRegistry, argv:readonly string[], openBacking:(file:string,ro:boolean)=>Promise<BlockBacking>):Promise<Result> {
	let find=false,show=false,all=false,detach=false,detachAll=false,readOnly=false,partscan=false,associated=false;
	let offset=0,size:number|undefined,sectorSize=512,offsetSet=false;
	let list=argv.length===0,json=false,raw=false,noHeadings=false,reference:string|undefined,output:string|undefined,outputAll=false;
	const operands:string[]=[];
	const long:Record<string,string>={find:'f',show:'show',all:'a',detach:'d','detach-all':'D','read-only':'r','partscan':'P','associated':'j','offset':'o','sizelimit':'sizelimit','sector-size':'b',version:'V',list:'l',json:'J',noheadings:'n',output:'O','output-all':'output-all',raw:'raw','loop-ref':'loop-ref',verbose:'v'};
	const needs=new Set(['o','sizelimit','b','j','O','loop-ref']);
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
				case 'o':offset=parseSize(val!);offsetSet=true;break;case 'sizelimit':size=parseSize(val!);break;case 'b':sectorSize=parseSize(val!);break;
				case 'l':list=true;break;case 'J':json=true;list=true;break;case 'n':noHeadings=true;break;case 'O':output=val;list=true;break;case 'output-all':outputAll=true;list=true;break;case 'raw':raw=true;list=true;break;case 'loop-ref':reference=val;break;case 'v':break;
				case 'V':return ok('losetup from util-linux 2.41.5\n');default:return fail('losetup','option not yet ported: -'+opt);
			}
		}
		const loops=registry.list().filter(info=>!info.parent);
		if([find,all,detach,detachAll,associated].filter(Boolean).length>1)return fail('losetup','mutually exclusive actions');
		if(json&&raw)return fail('losetup','mutually exclusive arguments: --json --raw');
		if(list&&(find||detach||detachAll))return fail('losetup','mutually exclusive actions');
		let columns=outputAll?columnsAll:columnsDefault;
		if(output!==undefined){const append=output.startsWith('+');const selected=(append?output.slice(1):output).split(',').map(s=>s.toUpperCase());const bad=selected.find(c=>!columnsAll.includes(c));if(bad!==undefined)return fail('losetup','unknown column: '+bad);columns=append?[...columns,...selected]:selected;}
		const filtered=loops.filter(info=>!associated||info.backingName===operands[0]&&(!offsetSet||info.offset===offset));
		if(list){if(!all&&!associated&&operands.length>1)return fail('losetup','bad usage');return ok(show_table(!all&&!associated&&operands.length===1?[registry.get(operands[0]).info]:filtered,columns,json,raw,noHeadings));}
		if(all||associated)return ok(filtered.map(printf_loopdev).join(''));
		if(detach||detachAll){if(!detachAll&&!operands.length)return fail('losetup','no loop device specified');for(const path of detachAll?loops.map(info=>info.path):operands)await registry.detachLoop(path);return ok();}
		if(find&&!operands.length){let n=0;while(loops.some(info=>info.minor===n))n++;return ok('/dev/loop'+n+'\n');}
		if(!find&&operands.length===1)return ok(printf_loopdev(registry.get(operands[0]).info));
		if((find&&operands.length!==1)||(!find&&operands.length!==2))return fail('losetup','unsupported arguments');
		const number=find?undefined:Number(/^\/dev\/loop(\d+)$/.exec(operands[0])?.[1]);
		if(!find&&!Number.isSafeInteger(number))return fail('losetup','invalid loop device');
		const file=operands.at(-1)!,backing=await openBacking(file,readOnly);
		let info:BlockInfo;
		try{info=registry.attachLoop(backing,{number,offset,size:size||undefined,sectorSize,readOnly,partscan,reference});}
		catch(error){await backing.close?.();throw error;}
		if(partscan){try{await rescanPartitions(registry,info.path);}catch(error){await registry.detachLoop(info.path);throw error;}}
		return ok(show?info.path+'\n':'');
	}catch(error){return fail('losetup',message(error));}
}
