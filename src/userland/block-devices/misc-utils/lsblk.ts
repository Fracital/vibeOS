/*
 * util-linux 2.41.5 misc-utils/lsblk.c
 * lsblk(8) - list block devices
 *
 * Copyright (C) 2010-2018 Red Hat, Inc. All rights reserved.
 * Written by Milan Broz <gmazyland@gmail.com>
 *            Karel Zak <kzak@redhat.com>
 *
 * This program is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation; either version 2 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it would be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License along
 * with this program; if not, write to the Free Software Foundation, Inc.,
 * 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.
 */
import type { BlockInfo, BlockRegistry } from '../blockRegistry';
import { size_to_human_string } from '../lib/strutils';
import { probePartitionTable } from '../partitionProbe';
import { probeFilesystem, type ProbeTags } from '../filesystemProbe';
import type { PartitionTable } from '../libblkid/partitions/types';

const LSBLK_EXIT_SOMEOK = 64;
const LSBLK_EXIT_ALLFAILED = 32;

enum ColumnId {
	COL_ALIOFF,
	COL_IDLINK,
	COL_ID,
	COL_DALIGN,
	COL_DAX,
	COL_DGRAN,
	COL_DISKSEQ,
	COL_DMAX,
	COL_DZERO,
	COL_FSAVAIL,
	COL_FSROOTS,
	COL_FSSIZE,
	COL_FSTYPE,
	COL_FSUSED,
	COL_FSUSEPERC,
	COL_FSVERSION,
	COL_GROUP,
	COL_HCTL,
	COL_HOTPLUG,
	COL_KNAME,
	COL_LABEL,
	COL_LOGSEC,
	COL_MAJMIN,
	COL_MAJ,
	COL_MIN,
	COL_MINIO,
	COL_MODE,
	COL_MODEL,
	COL_MQ,
	COL_NAME,
	COL_OPTIO,
	COL_OWNER,
	COL_PARTFLAGS,
	COL_PARTLABEL,
	COL_PARTN,
	COL_PARTTYPE,
	COL_PARTTYPENAME,
	COL_PARTUUID,
	COL_PATH,
	COL_PHYSEC,
	COL_PKNAME,
	COL_PTTYPE,
	COL_PTUUID,
	COL_RA,
	COL_RAND,
	COL_REV,
	COL_RM,
	COL_RO,
	COL_ROTA,
	COL_RQ_SIZE,
	COL_SCHED,
	COL_SERIAL,
	COL_SIZE,
	COL_START,
	COL_STATE,
	COL_SUBSYS,
	COL_TARGET,
	COL_TARGETS,
	COL_TRANSPORT,
	COL_TYPE,
	COL_UUID,
	COL_VENDOR,
	COL_WSAME,
	COL_WWN,
	COL_ZONED,
	COL_ZONE_SZ,
	COL_ZONE_WGRAN,
	COL_ZONE_APP,
	COL_ZONE_NR,
	COL_ZONE_OMAX,
	COL_ZONE_AMAX,
}

enum ColumnType { STR, NUM, SORTNUM, SIZE, BOOL }
interface ColInfo { name: string; whint: number; right: boolean; wrap: boolean; help: string; type: ColumnType; }
const infos: ColInfo[] = [
	{ name: 'ALIGNMENT', whint: 6, right: true, wrap: false, help: 'alignment offset', type: ColumnType.NUM },
	{ name: 'ID-LINK', whint: 0.1, right: false, wrap: false, help: 'the shortest udev /dev/disk/by-id link name', type: ColumnType.STR },
	{ name: 'ID', whint: 0.1, right: false, wrap: false, help: 'udev ID (based on ID-LINK)', type: ColumnType.STR },
	{ name: 'DISC-ALN', whint: 6, right: true, wrap: false, help: 'discard alignment offset', type: ColumnType.NUM },
	{ name: 'DAX', whint: 1, right: true, wrap: false, help: 'dax-capable device', type: ColumnType.BOOL },
	{ name: 'DISC-GRAN', whint: 6, right: true, wrap: false, help: 'discard granularity, use <number> if --bytes is given', type: ColumnType.SIZE },
	{ name: 'DISK-SEQ', whint: 1, right: true, wrap: false, help: 'disk sequence number', type: ColumnType.NUM },
	{ name: 'DISC-MAX', whint: 6, right: true, wrap: false, help: 'discard max bytes, use <number> if --bytes is given', type: ColumnType.SIZE },
	{ name: 'DISC-ZERO', whint: 1, right: true, wrap: false, help: 'discard zeroes data', type: ColumnType.BOOL },
	{ name: 'FSAVAIL', whint: 5, right: true, wrap: false, help: 'filesystem size available for unprivileged users, use <number> if --bytes is given', type: ColumnType.SIZE },
	{ name: 'FSROOTS', whint: 0.1, right: false, wrap: true, help: 'mounted filesystem roots', type: ColumnType.STR },
	{ name: 'FSSIZE', whint: 5, right: true, wrap: false, help: 'filesystem size, use <number> if --bytes is given', type: ColumnType.SIZE },
	{ name: 'FSTYPE', whint: 0.1, right: false, wrap: false, help: 'filesystem type', type: ColumnType.STR },
	{ name: 'FSUSED', whint: 5, right: true, wrap: false, help: 'filesystem size used, use <number> if --bytes is given', type: ColumnType.SIZE },
	{ name: 'FSUSE%', whint: 3, right: true, wrap: false, help: 'filesystem use percentage', type: ColumnType.STR },
	{ name: 'FSVER', whint: 0.1, right: false, wrap: false, help: 'filesystem version', type: ColumnType.STR },
	{ name: 'GROUP', whint: 0.1, right: false, wrap: false, help: 'group name', type: ColumnType.STR },
	{ name: 'HCTL', whint: 10, right: false, wrap: false, help: 'Host:Channel:Target:Lun for SCSI', type: ColumnType.STR },
	{ name: 'HOTPLUG', whint: 1, right: true, wrap: false, help: 'removable or hotplug device (usb, pcmcia, ...)', type: ColumnType.BOOL },
	{ name: 'KNAME', whint: 0.3, right: false, wrap: false, help: 'internal kernel device name', type: ColumnType.STR },
	{ name: 'LABEL', whint: 0.1, right: false, wrap: false, help: 'filesystem LABEL', type: ColumnType.STR },
	{ name: 'LOG-SEC', whint: 7, right: true, wrap: false, help: 'logical sector size', type: ColumnType.NUM },
	{ name: 'MAJ:MIN', whint: 6, right: false, wrap: false, help: 'major:minor device number', type: ColumnType.SORTNUM },
	{ name: 'MAJ', whint: 3, right: false, wrap: false, help: 'major device number', type: ColumnType.SORTNUM },
	{ name: 'MIN', whint: 3, right: false, wrap: false, help: 'minor device number', type: ColumnType.SORTNUM },
	{ name: 'MIN-IO', whint: 6, right: true, wrap: false, help: 'minimum I/O size', type: ColumnType.NUM },
	{ name: 'MODE', whint: 10, right: false, wrap: false, help: 'device node permissions', type: ColumnType.STR },
	{ name: 'MODEL', whint: 0.1, right: false, wrap: false, help: 'device identifier', type: ColumnType.STR },
	{ name: 'MQ', whint: 3, right: true, wrap: false, help: 'device queues', type: ColumnType.STR },
	{ name: 'NAME', whint: 0.25, right: false, wrap: false, help: 'device name', type: ColumnType.STR },
	{ name: 'OPT-IO', whint: 6, right: true, wrap: false, help: 'optimal I/O size', type: ColumnType.NUM },
	{ name: 'OWNER', whint: 0.1, right: false, wrap: false, help: 'user name', type: ColumnType.STR },
	{ name: 'PARTFLAGS', whint: 36, right: false, wrap: false, help: 'partition flags', type: ColumnType.STR },
	{ name: 'PARTLABEL', whint: 0.1, right: false, wrap: false, help: 'partition LABEL', type: ColumnType.STR },
	{ name: 'PARTN', whint: 2, right: true, wrap: false, help: 'partition number as read from the partition table', type: ColumnType.NUM },
	{ name: 'PARTTYPE', whint: 36, right: false, wrap: false, help: 'partition type code or UUID', type: ColumnType.STR },
	{ name: 'PARTTYPENAME', whint: 0.1, right: false, wrap: false, help: 'partition type name', type: ColumnType.STR },
	{ name: 'PARTUUID', whint: 36, right: false, wrap: false, help: 'partition UUID', type: ColumnType.STR },
	{ name: 'PATH', whint: 0.3, right: false, wrap: false, help: 'path to the device node', type: ColumnType.STR },
	{ name: 'PHY-SEC', whint: 7, right: true, wrap: false, help: 'physical sector size', type: ColumnType.NUM },
	{ name: 'PKNAME', whint: 0.3, right: false, wrap: false, help: 'internal parent kernel device name', type: ColumnType.STR },
	{ name: 'PTTYPE', whint: 0.1, right: false, wrap: false, help: 'partition table type', type: ColumnType.STR },
	{ name: 'PTUUID', whint: 36, right: false, wrap: false, help: 'partition table identifier (usually UUID)', type: ColumnType.STR },
	{ name: 'RA', whint: 3, right: true, wrap: false, help: 'read-ahead of the device', type: ColumnType.NUM },
	{ name: 'RAND', whint: 1, right: true, wrap: false, help: 'adds randomness', type: ColumnType.BOOL },
	{ name: 'REV', whint: 4, right: true, wrap: false, help: 'device revision', type: ColumnType.STR },
	{ name: 'RM', whint: 1, right: true, wrap: false, help: 'removable device', type: ColumnType.BOOL },
	{ name: 'RO', whint: 1, right: true, wrap: false, help: 'read-only device', type: ColumnType.BOOL },
	{ name: 'ROTA', whint: 1, right: true, wrap: false, help: 'rotational device', type: ColumnType.BOOL },
	{ name: 'RQ-SIZE', whint: 5, right: true, wrap: false, help: 'request queue size', type: ColumnType.NUM },
	{ name: 'SCHED', whint: 0.1, right: false, wrap: false, help: 'I/O scheduler name', type: ColumnType.STR },
	{ name: 'SERIAL', whint: 0.1, right: false, wrap: false, help: 'disk serial number', type: ColumnType.STR },
	{ name: 'SIZE', whint: 5, right: true, wrap: false, help: 'size of the device, use <number> if --bytes is given', type: ColumnType.SIZE },
	{ name: 'START', whint: 5, right: true, wrap: false, help: 'partition start offset (in 512-byte sectors)', type: ColumnType.NUM },
	{ name: 'STATE', whint: 7, right: false, wrap: false, help: 'state of the device', type: ColumnType.STR },
	{ name: 'SUBSYSTEMS', whint: 0.1, right: false, wrap: false, help: 'de-duplicated chain of subsystems', type: ColumnType.STR },
	{ name: 'MOUNTPOINT', whint: 0.10, right: false, wrap: false, help: 'where the device is mounted', type: ColumnType.STR },
	{ name: 'MOUNTPOINTS', whint: 0.10, right: false, wrap: true, help: 'all locations where device is mounted', type: ColumnType.STR },
	{ name: 'TRAN', whint: 6, right: false, wrap: false, help: 'device transport type', type: ColumnType.STR },
	{ name: 'TYPE', whint: 4, right: false, wrap: false, help: 'device type', type: ColumnType.STR },
	{ name: 'UUID', whint: 36, right: false, wrap: false, help: 'filesystem UUID', type: ColumnType.STR },
	{ name: 'VENDOR', whint: 0.1, right: false, wrap: false, help: 'device vendor', type: ColumnType.STR },
	{ name: 'WSAME', whint: 6, right: true, wrap: false, help: 'write same max bytes, use <number> if --bytes is given', type: ColumnType.SIZE },
	{ name: 'WWN', whint: 18, right: false, wrap: false, help: 'unique storage identifier', type: ColumnType.STR },
	{ name: 'ZONED', whint: 0.3, right: false, wrap: false, help: 'zone model', type: ColumnType.STR },
	{ name: 'ZONE-SZ', whint: 9, right: true, wrap: false, help: 'zone size, use <number> if --bytes is given', type: ColumnType.SIZE },
	{ name: 'ZONE-WGRAN', whint: 10, right: true, wrap: false, help: 'zone write granularity, use <number> if --bytes is given', type: ColumnType.SIZE },
	{ name: 'ZONE-APP', whint: 11, right: true, wrap: false, help: 'zone append max bytes, use <number> if --bytes is given', type: ColumnType.SIZE },
	{ name: 'ZONE-NR', whint: 8, right: true, wrap: false, help: 'number of zones', type: ColumnType.NUM },
	{ name: 'ZONE-OMAX', whint: 10, right: true, wrap: false, help: 'maximum number of open zones', type: ColumnType.NUM },
	{ name: 'ZONE-AMAX', whint: 10, right: true, wrap: false, help: 'maximum number of active zones', type: ColumnType.NUM },
];

const shellvar_name = (name: string): string => name.replace(/%/g, '_PCT').replace(/[^a-zA-Z0-9_]/g, '_');
const column_name_to_id = (name: string): ColumnId => {
	const upper = name.toUpperCase();
	let id = infos.findIndex((info) => info.name === upper);
	if (id < 0 && upper.includes('_')) id = infos.findIndex((info) => shellvar_name(info.name) === upper);
	return id;
};
const column_id_to_number = (columns: readonly ColumnId[], id: ColumnId): number => columns.indexOf(id);
const add_column = (columns: ColumnId[], id: ColumnId): void => {
	if (columns.length >= infos.length * 2) throw new Error('too many columns specified, the limit is ' + (infos.length * 2 - 1) + ' columns');
	columns.push(id);
};
const add_uniq_column = (columns: ColumnId[], id: ColumnId): void => {
	if (column_id_to_number(columns, id) < 0) add_column(columns, id);
};

const is_maj_excluded = (excludes: readonly number[], maj: number): boolean => excludes.includes(maj);
const is_maj_included = (includes: readonly number[], maj: number): boolean => !includes.length || includes.includes(maj);
const get_column_id = (columns: readonly ColumnId[], num: number): ColumnId => columns[num];
const get_column_info = (columns: readonly ColumnId[], num: number): ColInfo => infos[get_column_id(columns, num)];

// The only registered devices today are loops and their partitions.
const get_device_path = (dev: BlockInfo): string => dev.path;
const is_readonly_device = (dev: BlockInfo): boolean => dev.readOnly;
const get_type = (dev: BlockInfo): string => dev.parent ? 'part' : 'loop';
const mk_name = (dev: BlockInfo, paths: boolean): string => paths ? dev.path : dev.name;
const is_removable_device = (): boolean => false;

type Cell = string | number | boolean | string[] | null;
interface Options {
	bytes: boolean;
	paths: boolean;
	json: boolean;
	raw: boolean;
	pairs: boolean;
	shell: boolean;
	tree: boolean;
	ascii: boolean;
	noheadings: boolean;
	nodeps: boolean;
	all: boolean;
	noempty: boolean;
	includes: number[];
	excludes: number[];
	columns: ColumnId[];
	sort: ColumnId;
	treeId: ColumnId;
}
interface Row {
	dev: BlockInfo;
	parent?: BlockInfo;
	children: Row[];
	cells: Cell[];
}

const device_get_data = (
	registry: BlockRegistry,
	dev: BlockInfo,
	parent: BlockInfo | undefined,
	id: ColumnId,
	opts: Options,
	tables: ReadonlyMap<string, PartitionTable | null>,
	filesystems: ReadonlyMap<string, ProbeTags | null>
): Cell => {
	const mounts = registry.listMounts().filter((m) => m.source === dev.path);
	const pt = tables.get(dev.parent ?? dev.path);
	const part = pt?.partitions.find((p) => p.number === dev.partition);
	const tag = (key: string) => filesystems.get(dev.path)?.find(([name]) => name === key)?.[1] ?? null;
	switch (id) {
		case ColumnId.COL_NAME:
		case ColumnId.COL_KNAME: return mk_name(dev, opts.paths);
		case ColumnId.COL_PKNAME: return parent ? mk_name(parent, opts.paths) : null;
		case ColumnId.COL_PATH: return get_device_path(dev);
		case ColumnId.COL_MAJMIN:
			return opts.json || opts.raw || opts.pairs
				? dev.major + ':' + dev.minor
				: String(dev.major).padStart(3) + ':' + String(dev.minor).padEnd(3);
		case ColumnId.COL_MAJ: return String(dev.major);
		case ColumnId.COL_MIN: return String(dev.minor);
		case ColumnId.COL_FSTYPE: return tag('TYPE') ?? mounts[0]?.type ?? null;
		case ColumnId.COL_FSVERSION: return tag('VERSION');
		case ColumnId.COL_LABEL: return tag('LABEL');
		case ColumnId.COL_UUID: return tag('UUID');
		case ColumnId.COL_TARGET: return mounts.at(-1)?.target ?? null;
		case ColumnId.COL_TARGETS: return mounts.map((m) => m.target);
		case ColumnId.COL_FSROOTS: return mounts.map(() => '/');
		case ColumnId.COL_PTUUID: return pt?.id ?? null;
		case ColumnId.COL_PTTYPE: return pt?.type ?? null;
		case ColumnId.COL_PARTTYPE: return part?.type ?? null;
		case ColumnId.COL_PARTLABEL: return part?.name || null;
		case ColumnId.COL_PARTUUID: return part?.uuid ?? null;
		case ColumnId.COL_PARTFLAGS: return part?.flags ? '0x' + part.flags.toString(16) : null;
		case ColumnId.COL_PARTN: return dev.partition ?? null;
		case ColumnId.COL_RO: return is_readonly_device(dev);
		case ColumnId.COL_RM: return is_removable_device();
		case ColumnId.COL_HOTPLUG: return false;
		case ColumnId.COL_SIZE: return opts.bytes ? dev.size : size_to_human_string(dev.size);
		case ColumnId.COL_START: return parent ? (dev.offset - parent.offset) / 512 : null;
		case ColumnId.COL_LOGSEC: return dev.sectorSize;
		case ColumnId.COL_TYPE: return get_type(dev);
		case ColumnId.COL_DALIGN: return 0;
		case ColumnId.COL_DGRAN: return opts.bytes ? 0 : '0B';
		case ColumnId.COL_DZERO: return false;
		case ColumnId.COL_WSAME: return opts.bytes ? 0 : '0';
		case ColumnId.COL_ZONE_OMAX:
		case ColumnId.COL_ZONE_AMAX: return 0;
		case ColumnId.COL_MQ: return '1';
		default: return null;
	}
};

const asText = (cell: Cell): string => cell === null ? '' : Array.isArray(cell) ? cell.join('\n') : typeof cell === 'boolean' ? String(Number(cell)) : String(cell);
const escaped = (s: string, raw: boolean): string => s.replace(raw ? /[\x00-\x20\\\x7f]/g : /[\x00-\x1f"\\\x7f]/g,
	(char) => '\\x' + char.charCodeAt(0).toString(16).padStart(2, '0'));

const render = (rows: Row[], opts: Options): string => {
	const key = (id: ColumnId): string => opts.shell ? shellvar_name(infos[id].name) : infos[id].name;
	if (opts.json) {
		const jsonRows = (items: Row[], indent: string): string => items.map((row, i) => {
			const entries = row.cells.map((cell, index) => {
				const value = Array.isArray(cell) && cell.length
					? '[\n' + cell.map((entry) => indent + '       ' + JSON.stringify(entry)).join(',\n') + '\n' + indent + '   ]'
					: JSON.stringify(cell);
				return indent + '   ' + JSON.stringify(key(opts.columns[index]).toLowerCase()) + ': ' + value;
			});
			if (row.children.length) entries.push(indent + '   "children": [\n' + jsonRows(row.children, indent + '      ') + '\n' + indent + '   ]');
			return (i ? '' : indent) + '{\n' + entries.join(',\n') + '\n' + indent + '}';
		}).join(',');
		return '{\n   "blockdevices": [\n' + jsonRows(rows, '      ') + '\n   ]\n}\n';
	}
	const lines: string[][] = [];
	const flatten = (items: Row[], depth = 0, prefix = ''): void => {
		for (let i = 0; i < items.length; i++) {
			const row = items[i];
			const cells = row.cells.map(asText);
			const last = i === items.length - 1;
			const treeIndex = opts.columns.indexOf(opts.treeId);
			if (depth && opts.tree && treeIndex >= 0 && !opts.raw && !opts.pairs)
				cells[treeIndex] = prefix + (opts.ascii ? (last ? '`-' : '|-') : (last ? '\u2514\u2500' : '\u251c\u2500')) + cells[treeIndex];
			lines.push(cells);
			if (row.children.length) flatten(row.children, depth + 1, depth ? prefix + (last ? '  ' : opts.ascii ? '| ' : '\u2502 ') : '');
		}
	};
	flatten(rows);
	if (!lines.length) return '';
	if (opts.pairs) return lines.map((line) => line.map((cell, i) => key(opts.columns[i]) + '="' + escaped(cell, false) + '"').join(' ')).join('\n') + '\n';
	const headings = opts.columns.map(key);
	if (opts.raw) {
		const data = lines.map((line) => line.map((cell) => escaped(cell, true)).join(' '));
		if (!opts.noheadings) data.unshift(headings.join(' '));
		return data.join('\n') + '\n';
	}
	const widths = headings.map((heading, index) => Math.max(opts.noheadings ? 0 : heading.length, get_column_info(opts.columns,index).whint >= 1 && get_column_info(opts.columns,index).right ? get_column_info(opts.columns,index).whint : 0, ...lines.map((line) => line[index].length)));
	const format = (line: string[]): string => line.map((cell, index) => {
		const right = get_column_info(opts.columns, index).right && !(opts.tree && opts.columns[index] === opts.treeId);
		return right ? cell.padStart(widths[index]) : index === line.length - 1 ? cell : cell.padEnd(widths[index]);
	}).join(' ');
	return [...(opts.noheadings ? [] : [format(headings)]), ...lines.map(format)].join('\n') + '\n';
};

const parse_excludes = (str: string): number[] => str.split(',').map((s) => {
	if (!/^\d+$/.test(s)) throw new Error('invalid major device number: ' + s);
	return Number(s);
});
const parse_includes = parse_excludes;

const defaultColumns = ['NAME', 'MAJ:MIN', 'RM', 'SIZE', 'RO', 'TYPE', 'MOUNTPOINTS'];
const longopts: Record<string, string> = {
	all:'a',bytes:'b',nodeps:'d',noempty:'A',discard:'D',dedup:'E',zoned:'z',help:'h',json:'J',output:'o','output-all':'O',
	filter:'Q',highlight:'highlight',hyperlink:'hyperlink',merge:'M',perms:'m',noheadings:'n',list:'l',ascii:'i',raw:'r',
	inverse:'s',fs:'f',exclude:'e',include:'I',topology:'t',paths:'p',pairs:'P',scsi:'S',nvme:'N',virtio:'v',sort:'x',
	sysroot:'sysroot',shell:'y',tree:'T',version:'V',width:'w','ct-filter':'ct-filter',ct:'ct','properties-by':'properties-by','list-columns':'H',
};
const requiresArg = new Set(['o','I','e','x','E','Q','w','highlight','sysroot','ct-filter','ct','properties-by']);
const presets: Record<string, string[]> = {
	D:['NAME','DISC-ALN','DISC-GRAN','DISC-MAX','DISC-ZERO'],
	z:['NAME','ZONED','ZONE-SZ','ZONE-NR','ZONE-AMAX','ZONE-OMAX','ZONE-APP','ZONE-WGRAN'],
	f:['NAME','FSTYPE','FSVER','LABEL','UUID','FSAVAIL','FSUSE%','MOUNTPOINTS'],
	m:['NAME','SIZE','OWNER','GROUP','MODE'],
	t:['NAME','ALIGNMENT','MIN-IO','OPT-IO','PHY-SEC','LOG-SEC','ROTA','SCHED','RQ-SIZE','RA','WSAME'],
};

export interface LsblkResult { stdout: string; stderr: string; status: number; }

// Standalone translation checkpoint. Not registered in the guest until the
// kernel's provider and the remaining libsmartcols operations are available.
export const runLsblk = async (registry: BlockRegistry, argv: readonly string[]): Promise<LsblkResult> => {
	const opts: Options = {
		bytes:false,paths:false,json:false,raw:false,pairs:false,shell:false,tree:true,ascii:false,noheadings:false,nodeps:false,
		all:false,noempty:false,includes:[],excludes:[],columns:[],sort:ColumnId.COL_MAJMIN,treeId:ColumnId.COL_NAME,
	};
	let outarg: string | undefined;
	let forceTree = false;
	const operands: string[] = [];
	const seen = new Set<string>();
	const err = (message: string): LsblkResult => ({ stdout:'',stderr:'lsblk: ' + message + '\n',status:1 });
	const column = (name: string): ColumnId => {
		const id = column_name_to_id(name);
		if (id < 0) throw new Error('unknown column: ' + name);
		return id;
	};
	try {
		const args: [string, string?][] = [];
		for (let i = 0; i < argv.length; i++) {
			const arg = argv[i];
			if (arg === '--') { operands.push(...argv.slice(i + 1)); break; }
			if (arg.startsWith('--')) {
				const [name, ...rest] = arg.slice(2).split('=');
				const opt = longopts[name];
				if (!opt) return err("unrecognized option '" + arg + "'");
				const val = rest.length ? rest.join('=') : requiresArg.has(opt) ? argv[++i] : undefined;
				args.push([opt,val]);
			} else if (arg.startsWith('-') && arg.length > 1) {
				for (let j = 1; j < arg.length; j++) {
					const opt = arg[j];
					const val = requiresArg.has(opt) ? (arg.slice(j + 1) || argv[++i]) : opt === 'T' && arg.length > j + 1 ? arg.slice(j + 1).replace(/^=/,'') : undefined;
					args.push([opt,val]);
					if (requiresArg.has(opt) || val !== undefined) break;
				}
			} else operands.push(arg);
		}
		for (const [opt, val] of args) {
			if (requiresArg.has(opt) && val === undefined) return err('option requires an argument: ' + opt);
			seen.add(opt);
			if (presets[opt]) { for (const name of presets[opt]) add_uniq_column(opts.columns,column(name)); continue; }
			switch (opt) {
				case 'A': opts.noempty = true; break;
				case 'a': opts.all = true; break;
				case 'b': opts.bytes = true; break;
				case 'd': opts.nodeps = true; break;
				case 'e': opts.excludes = parse_excludes(val!); break;
				case 'J': opts.json = true; break;
				case 'l': opts.tree = false; break;
				case 'n': opts.noheadings = true; break;
				case 'o': outarg = val; break;
				case 'O': opts.columns = infos.map((_, i) => i); break;
				case 'p': opts.paths = true; break;
				case 'P': opts.pairs = true; opts.tree = false; break;
				case 'y': opts.shell = true; break;
				case 'i': opts.ascii = true; break;
				case 'I': opts.includes = parse_includes(val!); break;
				case 'r': opts.raw = true; opts.tree = false; break;
				case 'T': forceTree = true; if (val) opts.treeId = column(val); break;
				case 'x': opts.tree = false; opts.sort = column(val!); break;
				case 'V': return {stdout:'lsblk from util-linux 2.41.5\n',stderr:'',status:0};
				default: return err('option not yet ported: ' + opt);
			}
		}
		for (const group of ['DO','Ie','JPr','OS','Of','Om','Oo','Ot','PTlr'])
			if ([...group].filter((opt) => seen.has(opt)).length > 1) return err('mutually exclusive options: ' + [...group].filter((opt) => seen.has(opt)).join(', '));
		if (forceTree) opts.tree = true;
		if (!opts.columns.length) opts.columns = defaultColumns.map(column);
		if (outarg !== undefined) {
			const append = outarg.startsWith('+');
			if (!append) opts.columns = [];
			for (const name of (append ? outarg.slice(1) : outarg).split(',')) add_column(opts.columns,column(name));
		}
		if (!opts.columns.includes(opts.treeId) && !forceTree) opts.tree = false;
		if (!opts.all && !opts.excludes.length && !opts.includes.length) opts.excludes = [1];
	} catch (error) { return err((error as Error).message); }

	const devices = registry.list();
	const table = new Map<string, PartitionTable | null>();
	const partitionCols = new Set([ColumnId.COL_PTUUID,ColumnId.COL_PTTYPE,ColumnId.COL_PARTTYPE,ColumnId.COL_PARTLABEL,ColumnId.COL_PARTUUID,ColumnId.COL_PARTFLAGS]);
	if (opts.columns.some((id) => partitionCols.has(id)) || partitionCols.has(opts.sort))
		for (const dev of devices.filter((d) => !d.parent)) table.set(dev.path, await probePartitionTable(registry.get(dev.path)));

	let missing = 0;
	let stderr = '';
	const selected = new Set<string>();
	for (const path of operands) {
		const dev = devices.find((d) => d.path === path);
		if (!dev) { missing++; stderr += 'lsblk: ' + path + ': not a block device\n'; continue; }
		selected.add(path);
		if (!opts.nodeps) for (const child of devices.filter((d) => d.parent === path)) selected.add(child.path);
	}
	const byPath = new Map(devices.map((dev) => [dev.path,dev]));
	const visible = devices.filter((dev) => {
		if (operands.length && !selected.has(dev.path)) return false;
		if (!operands.length && opts.nodeps && dev.parent) return false;
		const disk = dev.parent ? byPath.get(dev.parent)! : dev;
		if (is_maj_excluded(opts.excludes,disk.major) || !is_maj_included(opts.includes,disk.major)) return false;
		return dev.size || (!opts.noempty && opts.all);
	});
	const filesystems = new Map<string, ProbeTags | null>();
	const filesystemCols = new Set([ColumnId.COL_FSTYPE,ColumnId.COL_FSVERSION,ColumnId.COL_LABEL,ColumnId.COL_UUID]);
	if (opts.columns.some((id) => filesystemCols.has(id)) || filesystemCols.has(opts.sort))
		for (const dev of visible) filesystems.set(dev.path, await probeFilesystem(registry.get(dev.path)));
	const rows = visible.map((dev): Row => {
		const parent = dev.parent ? byPath.get(dev.parent) : undefined;
		return {dev,parent,children:[],cells:opts.columns.map((id) => device_get_data(registry,dev,parent,id,opts,table,filesystems))};
	});
	const compare = (a: Row,b: Row): number => {
		if (opts.sort === ColumnId.COL_MAJMIN) return a.dev.major-b.dev.major || a.dev.minor-b.dev.minor;
		if (opts.sort === ColumnId.COL_SIZE) return a.dev.size-b.dev.size;
		const av = device_get_data(registry,a.dev,a.parent,opts.sort,opts,table,filesystems);
		const bv = device_get_data(registry,b.dev,b.parent,opts.sort,opts,table,filesystems);
		if (typeof av === 'number' && typeof bv === 'number') return av-bv;
		return asText(av).localeCompare(asText(bv),'en');
	};
	rows.sort(compare);
	const rowByPath = new Map(rows.map((row) => [row.dev.path,row]));
	const roots: Row[] = [];
	for (const row of rows) {
		const parent = row.parent && rowByPath.get(row.parent.path);
		if ((opts.tree || opts.raw || opts.pairs) && parent) parent.children.push(row);
		else roots.push(row);
	}
	const status = missing ? missing === operands.length ? LSBLK_EXIT_ALLFAILED : LSBLK_EXIT_SOMEOK : 0;
	return {stdout:render(roots,opts),stderr,status};
};
