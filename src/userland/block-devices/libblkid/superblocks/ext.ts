// util-linux 2.41.5 libblkid/src/superblocks/ext.c
// Copyright (C) 1999, 2001 by Andries Brouwer
// Copyright (C) 1999, 2000, 2003 by Theodore Ts'o
// Copyright (C) 2008 Karel Zak <kzak@redhat.com>
// This file may be redistributed under the terms of the GNU Lesser General Public License.
import type { BlockDevice } from '../../blockRegistry';

export type ProbeTags = [string, string][];
const EXT_SB_OFF = 0x400;
const EXT_MAG_OFF = 0x38;
const EXT3_FEATURE_COMPAT_HAS_JOURNAL = 0x0004;
const EXT3_FEATURE_INCOMPAT_JOURNAL_DEV = 0x0008;
const EXT4_FEATURE_INCOMPAT_64BIT = 0x0080;
const EXT4_FEATURE_RO_COMPAT_METADATA_CSUM = 0x0400;
const EXT2_FLAGS_TEST_FILESYS = 0x0004;
const EXT2_FEATURE_INCOMPAT_SUPP = 0x0002 | 0x0010;
const EXT3_FEATURE_INCOMPAT_SUPP = EXT2_FEATURE_INCOMPAT_SUPP | 0x0004;
const EXT2_FEATURE_RO_COMPAT_SUPP = 0x0001 | 0x0002 | 0x0004;

const crc32c = (bytes: Uint8Array): number => {
	let crc = 0xffffffff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0x82f63b78 : 0);
	}
	return crc >>> 0;
};

const ext_get_super = async (device: BlockDevice): Promise<DataView | null> => {
	const read = async (): Promise<DataView | null> => {
		const bytes = await device.read(EXT_SB_OFF, 1024);
		if (bytes.length !== 1024) return null;
		const es = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		if (es.getUint16(EXT_MAG_OFF, true) !== 0xef53) return null;
		return es;
	};
	let es = await read();
	if (!es) return null;
	if (es.getUint32(100, true) & EXT4_FEATURE_RO_COMPAT_METADATA_CSUM) {
		const checksum = (s: DataView) => crc32c(new Uint8Array(s.buffer, s.byteOffset, 1020)) === s.getUint32(1020, true);
		if (!checksum(es)) {
			// Browser backings have no O_DIRECT; repeat the bounded read.
			es = await read();
			if (!es || !checksum(es)) return null;
		}
	} else if (es.getUint32(24, true) >= 256) return null;
	return es;
};

const uuid = (bytes: Uint8Array): string | null => {
	if (!bytes.some((value) => value !== 0)) return null;
	const hex = Array.from(bytes, (value) => value.toString(16).padStart(2,'0')).join('');
	return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
};

const ext_get_info = (es: DataView, ver: number, low: boolean): ProbeTags => {
	const tags: ProbeTags = [];
	const set = (name: string, value: string | null) => { if (value) tags.push([name,value]); };
	const bytes = (start: number, length: number) => new Uint8Array(es.buffer, es.byteOffset + start, length);
	const fc = es.getUint32(92,true), fi = es.getUint32(96,true);
	const label = bytes(120,16);
	if (label[0]) {
		const end = label.indexOf(0);
		set('LABEL',new TextDecoder().decode(end < 0 ? label : label.subarray(0,end)).trimEnd());
	}
	set('UUID',uuid(bytes(104,16)));
	if (fc & EXT3_FEATURE_COMPAT_HAS_JOURNAL) set('EXT_JOURNAL',uuid(bytes(208,16)));
	if (ver !== 2 && !(fi & ~EXT2_FEATURE_INCOMPAT_SUPP)) set('SEC_TYPE','ext2');
	if (low) set('VERSION',es.getUint32(76,true) + '.' + es.getUint16(62,true));
	const log = es.getUint32(24,true);
	const blockSize = log < 32 ? (1024 << log) >>> 0 : 0;
	if (blockSize) {
		if (low) set('FSBLOCKSIZE',String(blockSize));
		set('BLOCK_SIZE',String(blockSize));
	}
	if (low) {
		const blocks = BigInt(es.getUint32(4,true)) | ((fi & EXT4_FEATURE_INCOMPAT_64BIT) ? BigInt(es.getUint32(336,true)) << 32n : 0n);
		if (blocks) set('FSLASTBLOCK',String(blocks));
		const size = BigInt(blockSize) * BigInt(es.getUint32(4,true));
		if (size) set('FSSIZE',String(size));
	}
	return tags;
};

export const probe_ext = async (device: BlockDevice, low: boolean): Promise<ProbeTags | null> => {
	const es = await ext_get_super(device);
	if (!es) return null;
	const fc = es.getUint32(92,true), fi = es.getUint32(96,true), frc = es.getUint32(100,true);
	let type: string, ver: number;
	if (fi & EXT3_FEATURE_INCOMPAT_JOURNAL_DEV) { type = 'jbd'; ver = 2; }
	else if (!(fc & EXT3_FEATURE_COMPAT_HAS_JOURNAL) && !(frc & ~EXT2_FEATURE_RO_COMPAT_SUPP) && !(fi & ~EXT2_FEATURE_INCOMPAT_SUPP)) {
		type = 'ext2'; ver = 2;
	} else if ((fc & EXT3_FEATURE_COMPAT_HAS_JOURNAL) && !(frc & ~EXT2_FEATURE_RO_COMPAT_SUPP) && !(fi & ~EXT3_FEATURE_INCOMPAT_SUPP)) {
		type = 'ext3'; ver = 3;
	} else if (es.getUint32(352,true) & EXT2_FLAGS_TEST_FILESYS) { type = 'ext4dev'; ver = 4; }
	else if ((frc & ~EXT2_FEATURE_RO_COMPAT_SUPP) || (fi & ~EXT3_FEATURE_INCOMPAT_SUPP)) { type = 'ext4'; ver = 4; }
	else return null;
	const tags = ext_get_info(es,ver,low);
	if (type === 'jbd') {
		const value = uuid(new Uint8Array(es.buffer, es.byteOffset + 104,16));
		if (value) tags.push(['LOGUUID',value]);
	}
	tags.push(['TYPE',type]);
	if (low) tags.push(['USAGE',type === 'jbd' ? 'other' : 'filesystem']);
	return tags;
};
