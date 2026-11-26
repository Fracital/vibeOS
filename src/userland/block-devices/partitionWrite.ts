// Explicit on-disk table replacement, not a synthetic registry update.
// The caller must authorize the mutation and provide the full table.
import { fsError } from '../../dom/guestFs';
import type { BlockRegistry } from './blockRegistry';
import { probePartitionTable, rescanPartitions } from './partitionProbe';
import type { PartitionTable, ProbedPartition } from './libblkid/partitions/types';
import { gpt_write_disklabel } from './libfdisk/gpt';
import { dos_write_disklabel } from './libfdisk/dos';
import { dataView } from './libblkid/partitions/types';

export interface WritePartitionTable {
	type: 'gpt' | 'dos';
	id: string;
	partitions: readonly ProbedPartition[];
}

export const writePartitionTable = async (registry: BlockRegistry, path: string, input: WritePartitionTable | ((previous: PartitionTable | null) => WritePartitionTable), dryRun = false): Promise<PartitionTable | null> => {
	const lease = registry.acquireExclusive(path);
	let attempted = false;
	try {
		const device = { ...lease.device, write: async (offset: number, bytes: Uint8Array) => {
			attempted = true;
			await lease.device.write(offset,bytes);
		} };
		if (device.info.parent) throw fsError('EINVAL','partition table on partition',path);
		if (device.info.readOnly) throw fsError('EROFS','partition table',path);
		const previous = await probePartitionTable(device);
		const table = typeof input === 'function' ? input(previous) : input;
		const target = dryRun ? { ...device, write: async () => {}, flush: async () => {} } : device;
		// Label conversion and EBR rewriting require more libfdisk paths.
		if (previous && (previous.type !== table.type || previous.partitions.some(part=>part.extended)))
			throw fsError('ENOSYS','partition table conversion or extended mutation',path);
		if (previous?.type === 'gpt') {
			const sector = device.info.sectorSize, total = device.info.size / sector;
			const entrySectors = Math.ceil(128*128/sector), minimum = 2+entrySectors, last = total-entrySectors-2;
			const aligned = Math.ceil(1024*1024/sector), first = minimum < aligned && aligned < last ? aligned : minimum;
			const h = dataView(await device.read(sector,sector));
			if (h.byteLength !== sector || h.getBigUint64(0,true) !== 0x5452415020494645n ||
				h.getUint32(8,true) !== 0x10000 || h.getUint32(12,true) !== 92 ||
				h.getUint32(80,true) !== 128 || h.getUint32(84,true) !== 128 ||
				h.getBigUint64(40,true) !== BigInt(first) || h.getBigUint64(48,true) !== BigInt(last) ||
				h.getBigUint64(72,true) !== 2n || h.getBigUint64(32,true) !== BigInt(total-1))
				throw fsError('ENOSYS','nonstandard GPT layout mutation',path);
		}
		if (table.type === 'gpt') await gpt_write_disklabel(target,table.id,table.partitions);
		else if (table.type === 'dos') await dos_write_disklabel(target,table.id,table.partitions);
		else throw fsError('EINVAL','partition table type',path);
		if (dryRun) return previous;
	} catch (error) {
		lease.release();
		// Partial writes can leave a valid backup but stale primary. Do not
		// leave old partition nodes usable until an explicit successful scan.
		if (attempted) registry.setPartitions(path,[]);
		throw error;
	} finally { lease.release(); }
	return rescanPartitions(registry,path);
};
