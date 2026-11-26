// util-linux 2.41.5 libfdisk/src/gpt.c
// Copyright (C) 2007 Karel Zak <kzak@redhat.com>
// Copyright (C) 2012 Davidlohr Bueso <dave@gnu.org>
// LGPL-2.1-or-later. See LICENSE.
// Initial new standard GPT disklabel and disklabel write paths.
import { fsError } from '../../../dom/guestFs';
import type { BlockDevice } from '../blockRegistry';
import { count_crc32 } from '../libblkid/partitions/gpt';
import { dataView, mbr_get_partition, mbr_is_valid_magic, type ProbedPartition } from '../libblkid/partitions/types';

const GPT_NPARTITIONS = 128;
const GPT_ENTRY_SIZE = 128;
const GPT_HEADER_SIGNATURE = 0x5452415020494645n;
const GPT_HEADER_REVISION_V1_00 = 0x00010000;
const GPT_HEADER_SIZE = 92;

const string_to_guid = (id: string): Uint8Array => {
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
		throw fsError('EINVAL','GPT GUID',id);
	const hex = id.replaceAll('-','');
	const bytes = Uint8Array.from(hex.match(/../g)!, part => parseInt(part,16));
	for (const [offset,len] of [[0,4],[4,2],[6,2]]) bytes.subarray(offset,offset+len).reverse();
	if (!bytes.some(byte => byte)) throw fsError('EINVAL','GPT zero GUID',id);
	return bytes;
};

const gpt_mknew_header_common = (view: DataView, total: number, lba: number, entrySectors: number): void => {
	view.setBigUint64(24,BigInt(lba),true);
	view.setBigUint64(32,BigInt(lba === 1 ? total - 1 : 1),true);
	view.setBigUint64(72,BigInt(lba === 1 ? 2 : total - 1 - entrySectors),true);
};

const gpt_mknew_header = (sector: number, total: number, lba: number, id: Uint8Array, first: number, last: number, entrySectors: number): Uint8Array => {
	const header = new Uint8Array(sector), view = dataView(header);
	view.setBigUint64(0,GPT_HEADER_SIGNATURE,true);
	view.setUint32(8,GPT_HEADER_REVISION_V1_00,true);
	view.setUint32(12,GPT_HEADER_SIZE,true);
	view.setUint32(80,GPT_NPARTITIONS,true);
	view.setUint32(84,GPT_ENTRY_SIZE,true);
	view.setBigUint64(40,BigInt(first),true);
	view.setBigUint64(48,BigInt(last),true);
	gpt_mknew_header_common(view,total,lba,entrySectors);
	header.set(id,56);
	return header;
};

const gpt_recompute_crc = (header: Uint8Array, entries: Uint8Array): void => {
	const view = dataView(header);
	view.setUint32(88,count_crc32(entries),true);
	view.setUint32(16,count_crc32(header.subarray(0,GPT_HEADER_SIZE),16,4),true);
};

const gpt_write = async (device: BlockDevice, offset: number, bytes: Uint8Array): Promise<void> => {
	await device.write(offset,bytes);
	await device.flush();
};

const gpt_write_partitions = async (device: BlockDevice, header: Uint8Array, entries: Uint8Array): Promise<void> =>
	gpt_write(device,Number(dataView(header).getBigUint64(72,true)) * device.info.sectorSize,entries);

const gpt_write_header = async (device: BlockDevice, header: Uint8Array, lba: number): Promise<void> =>
	gpt_write(device,lba * device.info.sectorSize,header);

const gpt_write_pmbr = (sector: Uint8Array, total: number): Uint8Array => {
	const result = new Uint8Array(sector);
	const view = dataView(result);
	result.fill(0,446,510);
	view.setUint16(510,0xaa55,true);
	result[450] = 0xee;
	result[448] = 2;
	result.fill(0xff,451,454);
	view.setUint32(454,1,true);
	view.setUint32(458,Math.min(total-1,0xffffffff),true);
	return result;
};

export const gpt_write_disklabel = async (device: BlockDevice, id: string, partitions: readonly ProbedPartition[]): Promise<void> => {
	const sector = device.info.sectorSize, total = device.info.size / sector;
	const entries = new Uint8Array(GPT_NPARTITIONS * GPT_ENTRY_SIZE);
	const entrySectors = Math.ceil(entries.length / sector);
	const minimum = 2 + entrySectors, last = total - entrySectors - 2;
	const aligned = Math.ceil(1024*1024 / sector);
	const first = minimum < aligned && aligned < last ? aligned : minimum;
	if (first > last) throw fsError('ENOSPC','GPT disklabel',device.info.path);
	const diskGuid = string_to_guid(id);
	const numbers = new Set<number>(), uuids = new Set<string>();
	let end = first - 1;
	for (const part of [...partitions].sort((a,b)=>a.offset-b.offset)) {
		const start = part.offset / sector, size = part.size / sector, stop = start + size - 1;
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || size <= 0 || start <= end || stop > last ||
			!Number.isInteger(part.number) || part.number < 1 || part.number > GPT_NPARTITIONS || numbers.has(part.number) ||
			part.extended || !part.uuid || uuids.has(part.uuid.toLowerCase()) || part.flags < 0n || part.flags > 0xffffffffffffffffn)
			throw fsError('EINVAL','GPT partition',device.info.path);
		numbers.add(part.number); uuids.add(part.uuid.toLowerCase()); end = stop;
		const at = (part.number - 1) * GPT_ENTRY_SIZE;
		const entry = entries.subarray(at,at+GPT_ENTRY_SIZE), view = dataView(entry);
		entry.set(string_to_guid(part.type),0);
		entry.set(string_to_guid(part.uuid),16);
		view.setBigUint64(32,BigInt(start),true);
		view.setBigUint64(40,BigInt(stop),true);
		view.setBigUint64(48,part.flags,true);
		const name = part.name ?? '';
		if (name.length > 36 || name.includes('\0')) throw fsError('EINVAL','GPT partition name',device.info.path);
		for (let i=0;i<name.length;i++) view.setUint16(56+i*2,name.charCodeAt(i),true);
	}
	const old = await device.read(0,sector);
	if (old.length !== sector) throw fsError('EIO','GPT read PMBR',device.info.path);
	if (mbr_is_valid_magic(old)) {
		const types = [0,1,2,3].map(i=>mbr_get_partition(old,i).sys_ind);
		if (types.includes(0xee) && types.some(type=>type!==0 && type!==0xee))
			throw fsError('ENOSYS','hybrid MBR mutation',device.info.path);
	}
	const pheader = gpt_mknew_header(sector,total,1,diskGuid,first,last,entrySectors);
	const bheader = gpt_mknew_header(sector,total,total-1,diskGuid,first,last,entrySectors);
	gpt_recompute_crc(pheader,entries);
	gpt_recompute_crc(bheader,entries);
	// UEFI write ordering from gpt_write_disklabel, abort on any error.
	await gpt_write_partitions(device,bheader,entries);
	await gpt_write_header(device,bheader,total-1);
	await gpt_write_partitions(device,pheader,entries);
	await gpt_write_header(device,pheader,1);
	await gpt_write(device,0,gpt_write_pmbr(old,total));
};
