// Session-owned UDisks2 metadata and partition mutation providers.
import { fsError } from '../../dom/guestFs';
import type { BlockDevice, BlockRegistry } from './blockRegistry';
import { probeFilesystem } from './filesystemProbe';
import { probePartitionTable, rescanPartitions } from './partitionProbe';
import { writePartitionTable, type WritePartitionTable } from './partitionWrite';
import type { PartitionTable } from './libblkid/partitions/types';
import { parsePartType } from './libfdisk/script';

const writableTable = (table: PartitionTable | null, path: string): WritePartitionTable => {
	if (!table?.id || table.type === 'PMBR') throw fsError('EINVAL', 'partition table', path);
	return {type: table.type, id: table.id, partitions: table.partitions};
};
const exactNumber = (value: number | bigint): number => {
	const n = Number(value);
	if (!Number.isSafeInteger(n) || n < 0) throw fsError('EINVAL', 'partition geometry');
	return n;
};
export const createBlockProviders = (registry: BlockRegistry) => ({
	async inspect(device: BlockDevice) {
		const info = device.info;
		const tags = Object.fromEntries(await probeFilesystem(device) ?? []);
		const filesystem = tags.USAGE === 'filesystem' ? {
			type: tags.TYPE, label: tags.LABEL ?? '', uuid: tags.UUID ?? '', version: tags.VERSION ?? '',
			size: tags.FSSIZE ? BigInt(tags.FSSIZE) : 0n,
		} : undefined;
		const table = await probePartitionTable(info.parent ? registry.get(info.parent) : device);
		const entry = info.parent ? table?.partitions.find(p => p.number === info.partition) : undefined;
		const partition = entry ? {
			type: entry.type, flags: entry.flags, name: entry.name ?? '', uuid: entry.uuid ?? '',
			isContainer: !!entry.extended, isContained: table?.type === 'dos' && entry.number >= 5,
		} : undefined;
		return {filesystem, table: !info.parent && table && table.type !== 'PMBR' ? {type: table.type} : undefined,
			partition, usage: tags.USAGE, type: tags.TYPE};
	},
	async rescan(path: string) {
		return rescanPartitions(registry, registry.get(path).info.parent ?? path);
	},
	async createPartition(path: string, offset: number | bigint, size: number | bigint, type: string, name: string,
		_options: unknown, format?: string) {
		// A combined create/format is not a successful create-only operation.
		if (format !== undefined) throw fsError('ENOSYS','create and format',path);
		let number = 0;
		await writePartitionTable(registry,path,previous=>{
			const spec=writableTable(previous,path);
			const used=new Set(spec.partitions.map(p=>p.number));
			number=1;while(used.has(number))number++;
			if(spec.type==='dos'&&name)throw fsError('EINVAL','DOS partition name',path);
			const part={number,offset:exactNumber(offset),size:exactNumber(size),type:parsePartType(spec.type,type||'linux'),
				name:spec.type==='gpt'?name:undefined,uuid:spec.type==='gpt'?crypto.randomUUID():undefined,flags:0n};
			return {...spec,partitions:[...spec.partitions,part]};
		});
		return registry.get(path+'p'+number).info;
	},
	async deletePartition(path: string) {
		const info=registry.get(path).info,parent=info.parent;
		if(!parent)throw fsError('EINVAL','delete partition',path);
		await writePartitionTable(registry,parent,previous=>{
			const spec=writableTable(previous,parent);
			if(!spec.partitions.some(p=>p.number===info.partition))throw fsError('ENOENT','delete partition',path);
			return {...spec,partitions:spec.partitions.filter(p=>p.number!==info.partition)};
		});
	},
	async updatePartition(path:string,member:string,value:unknown) {
		const info=registry.get(path).info,parent=info.parent;
		if(!parent)throw fsError('EINVAL','update partition',path);
		await writePartitionTable(registry,parent,previous=>{
			const spec=writableTable(previous,parent);
			const entry=spec.partitions.find(p=>p.number===info.partition);
			if(!entry)throw fsError('ENOENT','update partition',path);
			const next={...entry};
			if(member==='SetType'&&typeof value==='string')next.type=parsePartType(spec.type,value);
			else if(member==='SetName'&&spec.type==='gpt'&&typeof value==='string')next.name=value;
			else if(member==='SetUUID'&&spec.type==='gpt'&&typeof value==='string')next.uuid=value;
			else if(member==='SetFlags'&&typeof value==='bigint')next.flags=value;
			else if(member==='Resize'&&(typeof value==='number'||typeof value==='bigint'))next.size=exactNumber(value);
			else throw fsError('ENOSYS','partition operation',member);
			return {...spec,partitions:spec.partitions.map(p=>p===entry?next:p)};
		});
	},
});
