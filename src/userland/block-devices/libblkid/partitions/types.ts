import type { BlockDevice, PartitionSpec } from '../../blockRegistry';

export interface ProbedPartition extends PartitionSpec {
	type: string;
	uuid?: string;
	name?: string;
	flags: bigint;
	extended?: boolean;
}

export interface PartitionTable {
	type: 'gpt' | 'dos' | 'PMBR';
	id?: string;
	firstLba?: number;
	lastLba?: number;
	tableLength?: number;
	partitions: ProbedPartition[];
}

export const get_sector = async (device: BlockDevice, lba: number): Promise<Uint8Array | null> => {
	const size = device.info.sectorSize;
	if (!Number.isSafeInteger(lba) || lba < 0 || lba >= Math.floor(device.info.size / size)) return null;
	const bytes = await device.read(lba * size, size);
	return bytes.length === size ? bytes : null;
};

export const dataView = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
export const mbr_is_valid_magic = (bytes: Uint8Array): boolean => bytes.length >= 512 && bytes[510] === 0x55 && bytes[511] === 0xaa;

export interface DosPartition {
	boot_ind: number;
	sys_ind: number;
	start: number;
	size: number;
}

export const mbr_get_partition = (bytes: Uint8Array, number: number): DosPartition => {
	const at = 446 + number * 16;
	const view = dataView(bytes);
	return { boot_ind: bytes[at], sys_ind: bytes[at + 4], start: view.getUint32(at + 8, true), size: view.getUint32(at + 12, true) };
};
