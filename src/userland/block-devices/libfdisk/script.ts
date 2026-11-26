// util-linux 2.41.5 libfdisk/src/script.c, script context and output.
// LGPL-2.1-or-later. See LICENSE.
// Only standard GPT and DOS primary layout writes are supported.
import type { BlockInfo } from '../blockRegistry';
import type { PartitionTable, ProbedPartition } from '../libblkid/partitions/types';
import type { WritePartitionTable } from '../partitionWrite';
import { fsError } from '../../../dom/guestFs';

export const partitionName = (device: string, number: number): string => device + (/\d$/.test(device) ? 'p' : '') + number;
export const diskId = (table: PartitionTable): string => table.type === 'dos' ? '0x'+(table.id??'00000000') : (table.id??'').toUpperCase();
export const typeId = (table: PartitionTable, part: ProbedPartition): string => table.type === 'gpt' ? part.type.toUpperCase() : part.type;
const attrs = (flags:bigint):string => {
	const result:string[]=[];
	for(let bit=0;bit<64;bit++) if(flags&(1n<<BigInt(bit))) result.push(bit===0?'RequiredPartition':bit===1?'NoBlockIOProtocol':bit===2?'LegacyBIOSBootable':bit>=48?'GUID:'+bit:String(bit));
	return result.join(' ');
};
const fields = (device:BlockInfo,table:PartitionTable):[string,string][] => {
	const result:[string,string][]=[['label',table.type],['label-id',diskId(table)],['device',device.path],['unit','sectors']];
	if(table.type==='gpt'){
		result.push(['first-lba',String(table.firstLba)],['last-lba',String(table.lastLba)]);
		if(table.tableLength!==128)result.push(['table-length',String(table.tableLength)]);
	}
	result.push(['sector-size',String(device.sectorSize)]);
	return result;
};
export function write_file_sfdisk(device:BlockInfo,table:PartitionTable):string {
	let out=fields(device,table).map(([k,v])=>k+': '+v+'\n').join('');
	if(!table.partitions.length)return out;
	out+='\n';
	for(const part of table.partitions){
		out+=partitionName(device.path,part.number)+' : start='+String(part.offset/device.sectorSize).padStart(12)+', size='+String(part.size/device.sectorSize).padStart(12)+', type='+typeId(table,part);
		if(table.type==='gpt'){
			if(part.uuid)out+=', uuid='+part.uuid.toUpperCase();
			if(part.name)out+=', name='+JSON.stringify(part.name);
			if(part.flags)out+=', attrs='+JSON.stringify(attrs(part.flags));
		}else if(part.flags&128n)out+=', bootable';
		out+='\n';
	}
	return out;
}
export function write_file_json(device:BlockInfo,table:PartitionTable):string {
	const object:Record<string,unknown>={};
	for(const [name,val] of fields(device,table)){
		if(name==='first-lba'||name==='last-lba'||name==='sector-size')object[name.replace('-','')]=Number(val);
		else object[name==='label-id'?'id':name]=val;
	}
	if(table.partitions.length)object.partitions=table.partitions.map(part=>{
		const result:Record<string,unknown>={node:partitionName(device.path,part.number),start:part.offset/device.sectorSize,size:part.size/device.sectorSize,type:typeId(table,part)};
		if(table.type==='gpt'){
			if(part.uuid)result.uuid=part.uuid.toUpperCase();
			if(part.name)result.name=part.name;
			if(part.flags)result.attrs=attrs(part.flags);
		}else if(part.flags&128n)result.bootable=true;
		return result;
	});
	return JSON.stringify({partitiontable:object},null,3)+'\n';
}

const linuxType='0fc63daf-8483-4772-8e79-3d69d8477de4';
const swapType='0657fd6d-a4ab-43c4-84e5-0933c84b4f4f';
const aliases:Record<string,string>={linux:linuxType,l:linuxType,swap:swapType,s:swapType,uefi:'c12a7328-f81f-11d2-ba4b-00a0c93ec93b',u:'c12a7328-f81f-11d2-ba4b-00a0c93ec93b'};
export const parsePartType=(label:'gpt'|'dos',value:string):string=>{
	const lower=value.toLowerCase();
	return label==='gpt'?(aliases[lower]??lower):({linux:'83',l:'83',swap:'82',s:'82',uefi:'ef',u:'ef'} as Record<string,string>)[lower]??lower.replace(/^0x/,'');
};
const randomId=(label:'gpt'|'dos')=>label==='gpt'?crypto.randomUUID():crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8,'0');
const number=(s:string):number=>{
	if(!/^\d+$/.test(s)||!Number.isSafeInteger(Number(s)))throw fsError('EINVAL','script sector count',s);
	return Number(s);
};
// Strict subset of the upstream named-fields parser. Reject unsupported
// implicit allocation, size suffixes and field combinations before writing.
export function read_script(device:BlockInfo,input:string,previous?:PartitionTable|null):WritePartitionTable {
	const headers=new Map<string,string>(), lines:string[]=[];
	for(const raw of input.split(/\r?\n/)){
		const line=raw.trim();
		if(!line||line.startsWith('#'))continue;
		const m=/^([a-z-]+):\s*(.*)$/.exec(line);
		if(m&&!lines.length){if(headers.has(m[1]))throw fsError('EINVAL','duplicate script header',m[1]);headers.set(m[1],m[2]);}
		else lines.push(line);
	}
	const type=headers.get('label')??previous?.type??'dos';
	if(type!=='gpt'&&type!=='dos')throw fsError('ENOSYS','disk label type',type);
	const sector=device.sectorSize;
	const total=device.size/sector, entrySectors=Math.ceil(128*128/sector);
	const minimum=2+entrySectors,last=total-entrySectors-2,aligned=Math.ceil(1024*1024/sector);
	const first=minimum<aligned&&aligned<last?aligned:minimum;
	for(const [key,value] of headers){
		if(key==='label'||key==='label-id'||key==='device')continue;
		if(key==='unit'&&value==='sectors')continue;
		if(key==='sector-size'&&number(value)===sector)continue;
		if(type==='gpt'&&((key==='first-lba'&&number(value)===first)||(key==='last-lba'&&number(value)===last)||(key==='table-length'&&number(value)===128)))continue;
		throw fsError('ENOSYS','script header',key);
	}
	const parts:ProbedPartition[]=[];
	for(let line of lines){
		let partNumber=parts.length+1;
		const prefix=/^([^=,]+):\s*(.*)$/.exec(line);
		if(prefix){
			const explicit=/^(?:.*[^0-9])?(\d+)$/.exec(prefix[1].trim());
			if(!explicit)throw fsError('EINVAL','partition number',prefix[1]);
			partNumber=number(explicit[1]);line=prefix[2];
		}
		const values=new Map<string,string>();
		const tokens=line.match(/(?:[^,"\\]|"(?:\\.|[^"\\])*"|\\.)+/g)??[];
		for(const raw of tokens){
			const field=raw.trim(), equal=field.indexOf('=');
			const key=equal<0?field:field.slice(0,equal).trim();
			let value=equal<0?'':field.slice(equal+1).trim();
			if(value.startsWith('"'))value=JSON.parse(value);
			if(values.has(key)||!['start','size','type','uuid','name','bootable'].includes(key))throw fsError('ENOSYS','script field',key);
			values.set(key,value);
		}
		if(!values.has('start')||!values.has('size'))throw fsError('ENOSYS','implicit partition allocation',device.path);
		if(type==='dos'&&(values.has('uuid')||values.has('name')))throw fsError('EINVAL','DOS partition metadata',device.path);
		if(type==='gpt'&&values.has('bootable'))throw fsError('ENOSYS','GPT bootable attribute',device.path);
		const offset=number(values.get('start')!)*sector,size=number(values.get('size')!)*sector;
		if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(size))throw fsError('EINVAL','partition geometry',device.path);
		parts.push({number:partNumber,offset,size,type:parsePartType(type,values.get('type')??'linux'),uuid:type==='gpt'?(values.get('uuid')??crypto.randomUUID()):undefined,name:values.get('name'),flags:values.has('bootable')?128n:0n});
	}
	return {type,id:headers.get('label-id')??(previous?.type===type?previous.id:undefined)??randomId(type),partitions:parts};
}
