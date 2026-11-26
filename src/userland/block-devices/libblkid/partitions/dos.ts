// util-linux 2.41.5, libblkid/src/partitions/dos.c (read-only binary probe).
// Copyright (C) 2009 Karel Zak <kzak@redhat.com>
// This file may be redistributed under the terms of the GNU Lesser General Public License.
// Nested BSD/Unixware/etc. subprobes and filesystem discrimination are pending.
import type { BlockDevice } from '../../blockRegistry';
import { dataView, get_sector, mbr_get_partition, mbr_is_valid_magic, type DosPartition, type PartitionTable } from './types';

const is_extended = (p: DosPartition): boolean => [0x05, 0x0f, 0x85].includes(p.sys_ind);

const parse_dos_extended = async (device: BlockDevice, tab: PartitionTable, ex_start: number, ex_size: number, partno: number): Promise<number> => {
	let cur_start = ex_start, cur_size = ex_size;
	const ex_end = ex_start + ex_size;
	let ct_nodata = 0;
	const sectorSize = device.info.sectorSize;
	if (ex_start === 0) return partno;
	while (true) {
		let start = 0, size = 0;
		if (++ct_nodata > 100) return partno;
		const data = await get_sector(device, cur_start);
		if (!data || !mbr_is_valid_magic(data)) break;
		for (let i = 0; i < 4; i++) {
			const p = mbr_get_partition(data, i);
			start = p.start;
			size = p.size;
			if (!size || is_extended(p)) continue;
			const abs = cur_start + start;
			if (abs < ex_start || abs + size > ex_end) continue;
			if (i >= 2 && start + size > cur_size) continue;
			if (tab.partitions.some((part) => part.offset === abs * sectorSize)) continue;
			tab.partitions.push({
				number: partno,
				offset: abs * sectorSize,
				size: size * sectorSize,
				type: p.sys_ind.toString(16),
				flags: BigInt(p.boot_ind),
				uuid: tab.id ? tab.id + '-' + partno.toString(16).padStart(2, '0') : undefined,
			});
			partno++;
			ct_nodata = 0;
		}
		let i = 0;
		for (; i < 4; i++) {
			const p = mbr_get_partition(data, i);
			start = p.start;
			size = p.size;
			if (size && is_extended(p) && start) break;
		}
		if (i === 4) break;
		const next = ex_start + start;
		if (next + size > ex_end || next <= cur_start) break;
		cur_start = next;
		cur_size = size;
	}
	return partno;
};

export const probe_dos_pt = async (device: BlockDevice): Promise<PartitionTable | null> => {
	const data = await get_sector(device, 0);
	if (!data || !mbr_is_valid_magic(data)) return null;
	// AIX magic and obvious filesystem boot records are excluded. Full
	// libblkid vfat/exfat/ntfs/LVM probes are not translated yet.
	if (dataView(data).getUint32(0, false) === 0xc9c2d4c1) return null;
	const entries = [0, 1, 2, 3].map((i) => mbr_get_partition(data, i));
	for (const p of entries) if (p.boot_ind !== 0 && p.boot_ind !== 0x80) return null;
	for (const p of entries) if (p.sys_ind === 0xee) return null;
	const oem = new TextDecoder().decode(data.subarray(3, 11));
	if (oem === 'EXFAT   ' || oem === 'NTFS    ') return null;
	const fat16 = new TextDecoder().decode(data.subarray(54, 62));
	const fat32 = new TextDecoder().decode(data.subarray(82, 90));
	if (fat16.startsWith('FAT') || fat32.startsWith('FAT')) return null;
	const id = dataView(data).getUint32(440, true);
	const tab: PartitionTable = { type: 'dos', id: id ? id.toString(16).padStart(8, '0') : undefined, partitions: [] };
	const sectorSize = device.info.sectorSize;
	for (let i = 0; i < 4; i++) {
		const p = entries[i];
		if (!p.size) continue;
		tab.partitions.push({
			number: i + 1,
			offset: p.start * sectorSize,
			size: p.size * sectorSize,
			type: p.sys_ind.toString(16),
			flags: BigInt(p.boot_ind),
			extended: is_extended(p),
			uuid: tab.id ? tab.id + '-' + (i + 1).toString(16).padStart(2, '0') : undefined,
		});
	}
	let partno = 5;
	for (const p of entries) {
		if (!p.size) continue;
		if (is_extended(p)) partno = await parse_dos_extended(device, tab, p.start, p.size, partno);
	}
	return tab;
};
