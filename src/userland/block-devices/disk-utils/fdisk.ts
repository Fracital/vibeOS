// util-linux 2.41.5 disk-utils/fdisk.c and fdisk-list.c
// Copyright (C) 1992 A. V. Le Blanc; 2012 Davidlohr Bueso;
// Copyright (C) 2007-2013 Karel Zak.
// SPDX-License-Identifier: GPL-1.0-or-later
// Initial noninteractive geometry and list path. Interactive menu pending.
import type { BlockInfo, BlockRegistry } from '../blockRegistry';
import { probePartitionTable } from '../partitionProbe';
import type { PartitionTable } from '../libblkid/partitions/types';
import { size_to_human_string } from '../lib/strutils';
import { dosNames,gptNames } from '../libfdisk/partNames';
import { diskId, partitionName } from '../libfdisk/script';
import { ok,fail,message,type Result } from '../commandTypes';

export function list_disk_geometry(info:BlockInfo):string {
	const sector=info.sectorSize, size=info.size;
	const human=size_to_human_string(size);
	const suffix=human.slice(-1);
	const formatted=suffix==='B'?human.slice(0,-1)+' bytes':human.slice(0,-1)+' '+suffix+'iB';
	return 'Disk '+info.path+': '+formatted+', '+size+' bytes, '+size/sector+' sectors\n'
		+'Units: sectors of 1 * '+sector+' = '+sector+' bytes\n'
		+'Sector size (logical/physical): '+sector+' bytes / '+sector+' bytes\n'
		+'I/O size (minimum/optimal): '+sector+' bytes / '+sector+' bytes\n';
}
export function list_disklabel(info:BlockInfo,table:PartitionTable|null):string {
	if(!table||table.type==='PMBR')return '';
	let out='Disklabel type: '+table.type+'\nDisk identifier: '+diskId(table)+'\n';
	if(!table.partitions.length)return out;
	const dos=table.type==='dos';
	const heading=dos?['Device','Boot','Start','End','Sectors','Size','Id','Type']:['Device','Start','End','Sectors','Size','Type'];
	const rows=table.partitions.map(part=>{
		const start=part.offset/info.sectorSize,count=part.size/info.sectorSize;
		const values=[partitionName(info.path,part.number),...(dos?[part.flags&128n?'*':'']:[]),String(start),String(start+count-1),String(count),size_to_human_string(part.size)];
		if(dos)values.push(part.type);
		values.push((dos?dosNames:gptNames)[part.type.toLowerCase()]??'unknown');
		return values;
	});
	const widths=heading.map((value,i)=>Math.max(value.length,...rows.map(row=>row[i].length)));
	const format=(row:string[])=>row.map((value,i)=>i===row.length-1?value:(i===0||dos&&(i===1||i===6)?value.padEnd(widths[i]):value.padStart(widths[i]))).join(' ');
	return out+'\n'+[heading,...rows].map(format).join('\n')+'\n';
}
export async function runFdisk(registry:BlockRegistry,argv:readonly string[]):Promise<Result>{
	let list=false,size=false;const paths:string[]=[];
	for(const arg of argv){
		if(arg==='-v'||arg==='-V'||arg==='--version')return ok('fdisk from util-linux 2.41.5\n');
		if(arg==='-l'||arg==='--list'){list=true;continue;}
		if(arg==='-s'||arg==='--getsz'){size=true;continue;}
		if(arg.startsWith('-'))return fail('fdisk','option not yet ported: '+arg);
		paths.push(arg);
	}
	if(!list&&!size)return fail('fdisk','interactive partition editor not yet ported');
	const devices=paths.length?paths:registry.list().filter(d=>!d.parent).map(d=>d.path);
	try{
		const output:string[]=[];
		for(const path of devices){
			const device=registry.get(path);
			if(size){output.push((devices.length>1?path+': ':'')+Math.floor(device.info.size/1024)+'\n');continue;}
			output.push(list_disk_geometry(device.info)+list_disklabel(device.info,await probePartitionTable(device)));
		}
		return ok(output.join(list?'\n':''));
	}catch(error){return fail('fdisk',message(error));}
}
