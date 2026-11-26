// util-linux 2.41.5, libblkid/src/partitions/gpt.c (read-only binary probe).
// Copyright (C) 2009 Karel Zak <kzak@redhat.com>
// This file may be redistributed under the terms of the GNU Lesser General Public License.
// Port of the probe path; libblkid value/wiper APIs are not implemented here.
import type { BlockDevice } from '../../blockRegistry';
import { dataView, get_sector, mbr_get_partition, mbr_is_valid_magic, type PartitionTable } from './types';

const GPT_PRIMARY_LBA = 1;
const GPT_HEADER_SIGNATURE = 0x5452415020494645n;
const GPT_HEADER_SIZE = 92;
const GPT_ENTRY_SIZE = 128;

// EFI uses crc32 with ~0 seed and XOR with ~0 at the end.
export const count_crc32 = (buf: Uint8Array, exclude_off = 0, exclude_len = 0): number => {
	let crc = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		crc ^= i >= exclude_off && i < exclude_off + exclude_len ? 0 : buf[i];
		for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
	}
	return (crc ^ 0xffffffff) >>> 0;
};

const get_lba_buffer = async (device: BlockDevice, lba: bigint, bytes: number): Promise<Uint8Array | null> => {
	const offset = lba * BigInt(device.info.sectorSize);
	if (offset < 0n || offset + BigInt(bytes) > BigInt(device.info.size)) return null;
	const result = await device.read(Number(offset), bytes);
	return result.length === bytes ? result : null;
};

const guidcmp = (left: Uint8Array, right: Uint8Array): boolean => left.every((byte, index) => byte === right[index]);

const swap_efi_guid = (uid: Uint8Array): string => {
	const bytes = Uint8Array.from(uid);
	for (const [start, length] of [[0, 4], [4, 2], [6, 2]]) bytes.subarray(start, start + length).reverse();
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
	return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
};

const last_lba = (device: BlockDevice): bigint | null => {
	const { size, sectorSize } = device.info;
	if (size < sectorSize) return null;
	return BigInt(Math.floor(size / sectorSize) - 1);
};

export const is_pmbr_valid = async (device: BlockDevice): Promise<boolean> => {
	const data = await get_sector(device, 0);
	if (!data || !mbr_is_valid_magic(data)) return false;
	for (let i = 0; i < 4; i++) if (mbr_get_partition(data, i).sys_ind === 0xee) return true;
	return false;
};

interface GptHeader {
	header: Uint8Array;
	entries: Uint8Array;
}

const get_gpt_header = async (device: BlockDevice, lba: bigint, lastlba: bigint): Promise<GptHeader | null> => {
	const ssz = device.info.sectorSize;
	const h = await get_lba_buffer(device, lba, ssz);
	if (!h) return null;
	const view = dataView(h);
	if (view.getBigUint64(0, true) !== GPT_HEADER_SIGNATURE) return null;
	const hsz = view.getUint32(12, true);
	if (hsz > ssz || hsz < GPT_HEADER_SIZE) return null;
	const crc = count_crc32(h.subarray(0, hsz), 16, 4);
	if (crc !== view.getUint32(16, true)) return null;
	if (view.getBigUint64(24, true) !== lba) return null;
	const fu = view.getBigUint64(40, true);
	const lu = view.getBigUint64(48, true);
	if (lu < fu || fu > lastlba || lu > lastlba) return null;
	if (fu < lba && lba < lu) return null;
	const esz = BigInt(view.getUint32(80, true)) * BigInt(view.getUint32(84, true));
	if (esz === 0n || esz >= 0xffffffffn || view.getUint32(84, true) !== GPT_ENTRY_SIZE) return null;
	// Bound hostile image allocations in a browser. Unlike libblkid, we
	// cannot safely reserve a multi-gigabyte contiguous probe buffer.
	if (esz > 16n * 1024n * 1024n) return null;
	const entries = await get_lba_buffer(device, view.getBigUint64(72, true), Number(esz));
	if (!entries) return null;
	if (count_crc32(entries) !== view.getUint32(88, true)) return null;
	return { header: h, entries };
};

export const probe_gpt_pt = async (device: BlockDevice): Promise<PartitionTable | null> => {
	const lastlba = last_lba(device);
	if (lastlba === null || !await is_pmbr_valid(device)) return null;
	const result = await get_gpt_header(device, BigInt(GPT_PRIMARY_LBA), lastlba) ?? await get_gpt_header(device, lastlba, lastlba);
	if (!result) return null;
	const { header, entries } = result;
	const h = dataView(header);
	const tab: PartitionTable = { type: 'gpt', id: swap_efi_guid(header.subarray(56, 72)), partitions: [] };
	const fu = h.getBigUint64(40, true);
	const lu = h.getBigUint64(48, true);
	tab.firstLba = Number(fu);
	tab.lastLba = Number(lu);
	tab.tableLength = h.getUint32(80, true);
	const sectorSize = BigInt(device.info.sectorSize);
	const emptyGuid = new Uint8Array(16);
	for (let i = 0; i < h.getUint32(80, true); i++) {
		const e = entries.subarray(i * GPT_ENTRY_SIZE, (i + 1) * GPT_ENTRY_SIZE);
		const view = dataView(e);
		const start = view.getBigUint64(32, true);
		const end = view.getBigUint64(40, true);
		if (guidcmp(e.subarray(0, 16), emptyGuid)) continue;
		if (start < fu || end < start || end > lu) continue;
		tab.partitions.push({
			number: i + 1,
			offset: Number(start * sectorSize),
			size: Number((end - start + 1n) * sectorSize),
			name: new TextDecoder('utf-16le').decode(e.subarray(56, 128)).split('\0')[0],
			uuid: swap_efi_guid(e.subarray(16, 32)),
			type: swap_efi_guid(e.subarray(0, 16)),
			flags: view.getBigUint64(48, true),
		});
	}
	return tab;
};

export const probe_pmbr_pt = async (device: BlockDevice): Promise<PartitionTable | null> => {
	const lastlba = last_lba(device);
	if (lastlba === null || !await is_pmbr_valid(device)) return null;
	if (await get_gpt_header(device, BigInt(GPT_PRIMARY_LBA), lastlba) || await get_gpt_header(device, lastlba, lastlba)) return null;
	return { type: 'PMBR', partitions: [] };
};
