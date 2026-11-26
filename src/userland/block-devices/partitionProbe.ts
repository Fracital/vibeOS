// Read-only partition table probing over a session image device.
import type { BlockDevice, BlockRegistry } from './blockRegistry';
import { probe_dos_pt } from './libblkid/partitions/dos';
import { probe_gpt_pt, probe_pmbr_pt } from './libblkid/partitions/gpt';
import type { PartitionTable } from './libblkid/partitions/types';

export const probePartitionTable = async (device: BlockDevice): Promise<PartitionTable | null> =>
	await probe_gpt_pt(device) ?? await probe_dos_pt(device) ?? await probe_pmbr_pt(device);

export const rescanPartitions = async (registry: BlockRegistry, path: string): Promise<PartitionTable | null> => {
	const lease = registry.acquireExclusive(path, true);
	const device = lease.device;
	let table: PartitionTable | null;
	try { table = await probePartitionTable(device); } finally { lease.release(); }
	// Linux exposes an extended container as a tiny device, not a writable
	// overlapping view of all logical partitions. Preserve full geometry in
	// the probe table for sfdisk/fdisk.
	const specs = (table?.partitions ?? []).map((part) => ({
		number: part.number,
		offset: part.offset,
		size: part.extended ? Math.min(part.size, 2 * device.info.sectorSize) : part.size,
	}));
	registry.setPartitions(path, specs);
	return table;
};
