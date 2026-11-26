// util-linux 2.41.5 disk-utils/sfdisk.c
// Copyright (C) 1995 Andries E. Brouwer; 2014 Karel Zak.
// SPDX-License-Identifier: GPL-1.0-or-later
// Initial list, dump, metadata, delete and explicit named-field write paths.
import type { BlockRegistry } from '../blockRegistry';
import type { PartitionTable } from '../libblkid/partitions/types';
import { probePartitionTable } from '../partitionProbe';
import { writePartitionTable } from '../partitionWrite';
import { diskId,typeId,write_file_json,write_file_sfdisk,read_script,parsePartType } from '../libfdisk/script';
import { runFdisk } from './fdisk';
import { ok,fail,message,type Result } from '../commandTypes';

export async function runSfdisk(registry:BlockRegistry,argv:readonly string[],readStdin:()=>Promise<string>):Promise<Result>{
	let action='write',dryRun=false,quiet=false;
	const operands:string[]=[];
	const actions:Record<string,string>={'-d':'dump','--dump':'dump','-J':'json','--json':'json','-l':'list','--list':'list','--disk-id':'disk-id','--part-type':'part-type','--part-uuid':'part-uuid','--part-label':'part-label','--delete':'delete','-s':'size','--show-size':'size'};
	for(const arg of argv){
		if(arg==='-v'||arg==='-V'||arg==='--version')return ok('sfdisk from util-linux 2.41.5\n');
		if(actions[arg]){if(action!=='write')return fail('sfdisk','mutually exclusive actions');action=actions[arg];continue;}
		if(arg==='-n'||arg==='--no-act'){dryRun=true;continue;}
		if(arg==='-q'||arg==='--quiet'){quiet=true;continue;}
		if(arg==='--no-reread'||arg==='--no-tell-kernel')continue;
		if(arg.startsWith('-'))return fail('sfdisk','option not yet ported: '+arg);
		operands.push(arg);
	}
	if(action==='list'||action==='size'){const result=await runFdisk(registry,[action==='list'?'-l':'-s',...operands]);return {...result,stderr:result.stderr.replace(/^fdisk:/,'sfdisk:')};}
	if(!operands.length)return fail('sfdisk','no disk device specified');
	try{
		const path=operands[0],device=registry.get(path);
		const table=await probePartitionTable(device);
		if(action==='write'){
			if(operands.length!==1)return fail('sfdisk','unexpected arguments');
			const input=await readStdin();
			if(!input.trim()||!input.split(/\r?\n/).some(line=>line.trim()&&!line.trim().startsWith('#')))return fail('sfdisk','empty partition script');
			await writePartitionTable(registry,path,previous=>read_script(device.info,input,previous),dryRun);
			return ok(quiet?'':'The partition table has been altered.\n');
		}
		const unchanged=(previous:PartitionTable|null)=>{if(JSON.stringify(previous,(_,v)=>typeof v==='bigint'?v.toString():v)!==JSON.stringify(table,(_,v)=>typeof v==='bigint'?v.toString():v))throw Error('partition table changed; retry');};
		if(!table||table.type==='PMBR')return fail('sfdisk',path+': does not contain a recognized partition table');
		if(action==='dump'||action==='json'){
			if(operands.length!==1)return fail('sfdisk','unexpected arguments');
			return ok(action==='json'?write_file_json(device.info,table):write_file_sfdisk(device.info,table));
		}
		if(action==='disk-id'){
			if(operands.length===1)return ok(diskId(table)+'\n');
			if(operands.length!==2)return fail('sfdisk','unexpected arguments');
			await writePartitionTable(registry,path,previous=>{unchanged(previous);return {type:table.type as 'gpt'|'dos',id:operands[1],partitions:table.partitions};},dryRun);
			return ok();
		}
		if(action==='delete'){
			const numbers=operands.slice(1).map(Number);
			if(numbers.some(n=>!Number.isInteger(n)||!table.partitions.some(p=>p.number===n)))return fail('sfdisk','invalid partition number');
			await writePartitionTable(registry,path,previous=>{unchanged(previous);return {type:table.type as 'gpt'|'dos',id:table.id!,partitions:numbers.length?table.partitions.filter(p=>!numbers.includes(p.number)):[]};},dryRun);
			return ok();
		}
		if(operands.length<2||operands.length>3)return fail('sfdisk','partition number required');
		const part=table.partitions.find(p=>p.number===Number(operands[1]));
		if(!part)return fail('sfdisk','invalid partition number');
		if(action!=='part-type'&&table.type!=='gpt')return fail('sfdisk','operation requires GPT');
		if(operands.length===2)return ok((action==='part-type'?typeId(table,part):action==='part-uuid'?(part.uuid??'').toUpperCase():part.name??'')+'\n');
		const updated={...part};
		if(action==='part-type')updated.type=parsePartType(table.type,operands[2]);
		else if(action==='part-uuid')updated.uuid=operands[2];
		else updated.name=operands[2];
		await writePartitionTable(registry,path,previous=>{unchanged(previous);return {type:table.type as 'gpt'|'dos',id:table.id!,partitions:table.partitions.map(p=>p===part?updated:p)};},dryRun);
		return ok();
	}catch(error){return fail('sfdisk',message(error));}
}
