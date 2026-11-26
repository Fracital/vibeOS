// util-linux 2.41.5 libfdisk/src/dos.c and include/pt-mbr.h.
// Copyright (C) 2007-2013 Karel Zak; 2012 Davidlohr Bueso; 2021 Pali Rohar.
// Initial primary partition set and MBR write paths; logical writes pending.
// LGPL-2.1-or-later. See LICENSE.
import { fsError } from '../../../dom/guestFs';
import type { BlockDevice } from '../blockRegistry';
import { dataView, type ProbedPartition } from '../libblkid/partitions/types';

const dos_partition_sync_chs = (entry: Uint8Array, start: number, stop: number): void => {
	const sectors = 63, heads = 255, spc = sectors * heads;
	const chs = (lba: number, at: number): void => {
		lba = Math.min(lba,spc*1024-1);
		const cylinder = Math.floor(lba/spc);
		entry[at] = Math.floor(lba/sectors)%heads;
		entry[at+1] = ((lba%sectors+1)&0x3f) | ((cylinder>>2)&0xc0);
		entry[at+2] = cylinder&0xff;
	};
	chs(start,1); chs(stop,5);
};

export const dos_write_disklabel = async (device: BlockDevice, id: string, partitions: readonly ProbedPartition[]): Promise<void> => {
	const sector = device.info.sectorSize, total = device.info.size / sector;
	if (!/^(0x)?[0-9a-f]{1,8}$/i.test(id)) throw fsError('EINVAL','DOS disk identifier',id);
	const firstsector = await device.read(0,sector);
	if (firstsector.length !== sector) throw fsError('EIO','DOS read MBR',device.info.path);
	const result = new Uint8Array(firstsector);
	const view = dataView(result);
	view.setUint32(440,parseInt(id,16),true);
	result.fill(0,446,510);
	const numbers = new Set<number>();
	let end = 0;
	for (const part of [...partitions].sort((a,b)=>a.offset-b.offset)) {
		const start = part.offset / sector, size = part.size / sector, stop = start + size - 1;
		if (!/^[0-9a-f]{1,2}$/i.test(part.type)) throw fsError('EINVAL','DOS type',part.type);
		const type = parseInt(part.type,16);
		if (part.extended || [5,15,133,238].includes(type) || part.number > 4)
			throw fsError('ENOSYS','extended/protective DOS partition mutation',device.info.path);
		if (!type || !Number.isSafeInteger(start) || !Number.isSafeInteger(size) || start <= end || size <= 0 ||
			stop >= total || stop > 0xffffffff || !Number.isInteger(part.number) || part.number < 1 ||
			numbers.has(part.number) || (part.flags !== 0n && part.flags !== 0x80n))
			throw fsError('EINVAL','DOS partition',device.info.path);
		numbers.add(part.number); end = stop;
		const at = 446 + (part.number-1)*16;
		result[at] = Number(part.flags);
		result[at+4] = type;
		view.setUint32(at+8,start,true);
		view.setUint32(at+12,size,true);
		dos_partition_sync_chs(result.subarray(at,at+16),start,stop);
	}
	view.setUint16(510,0xaa55,true);
	await device.write(0,result);
	await device.flush();
};
