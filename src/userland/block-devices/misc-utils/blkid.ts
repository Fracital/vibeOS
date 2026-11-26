// util-linux 2.41.5 misc-utils/blkid.c
// Copyright (C) 2001 Andreas Dilger
// This file may be redistributed under the terms of the GNU Lesser General Public License.
// Initial source translation: image probes and full/value/device/export/json output.
import type { BlockDevice, BlockRegistry } from '../blockRegistry';
import { probeFilesystem, type ProbeTags } from '../filesystemProbe';
import { probePartitionTable } from '../partitionProbe';
import { parseSize } from '../commandTypes';
import { fsError } from '../../../dom/guestFs';

const BLKID_EXIT_NOTFOUND = 2;
const BLKID_EXIT_OTHER = 4;
type Output = 'full' | 'value' | 'device' | 'export' | 'json';
interface Control {
	output: Output;
	raw_chars: boolean;
	lowprobe: boolean;
	no_part_details: boolean;
	show: string[];
}
export interface BlkidResult { stdout: string; stderr: string; status: number; }

const safe_print = (ctl: Control, text: string, esc: string): string => {
	if (ctl.raw_chars) return text;
	let out = '';
	for (let ch of new TextEncoder().encode(text)) {
		if (ch >= 128) { out += 'M-'; ch -= 128; }
		if (ch < 32 || ch === 127) { out += '^'; ch ^= 0x40; }
		else if (esc.includes(String.fromCharCode(ch))) out += '\\';
		out += String.fromCharCode(ch);
	}
	return out;
};

const print_tags = (ctl: Control, devname: string, values: ProbeTags): string => {
	const tags = values.filter(([name]) => !ctl.show.length || ctl.show.includes(name));
	if (ctl.output === 'device') return values.length ? devname + '\n' : '';
	if (ctl.output === 'json') {
		return '{\n' + tags.map(([name,value]) => '   ' + JSON.stringify(name.toLowerCase()) + ': ' + JSON.stringify(value)).join(',\n') + '\n}\n';
	}
	if (!tags.length) return ctl.lowprobe && values.length && ctl.output === 'full' ? '\n' : '';
	if (ctl.output === 'value') return tags.map(([,value]) => value + '\n').join('');
	if (ctl.output === 'export') return 'DEVNAME=' + devname + '\n' + tags.map(([name,value]) => name + '=' + safe_print(ctl,value,' \\"\'$`<>') + '\n').join('');
	return devname + ':' + tags.map(([name,value]) => ' ' + name + '="' + safe_print(ctl,value,'"\\') + '"').join('') + '\n';
};

type ProbeFilter = { values: string[]; negate: boolean };
const matches = (filter: ProbeFilter, value: string): boolean => filter.values.includes(value) !== filter.negate;
const list_to_filter = (value: string): ProbeFilter => {
	const negate = value.startsWith('no');
	return {values: (negate ? value.slice(2) : value).split(','), negate};
};

// blkid_probe_set_device(): restrict all probe reads to the selected range.
const probeRange = (device: BlockDevice, offset: number, size: number): BlockDevice | null => {
	if (offset > device.info.size || size > device.info.size - offset) return null;
	const length = size || device.info.size - offset;
	return {
		info: {...device.info, size:length, readOnly:true},
		read: (at,count) => at >= length ? Promise.resolve(new Uint8Array()) : device.read(offset+at,Math.min(count,length-at)),
		write: async () => { throw fsError('EROFS','probe',device.info.path); },
		flush: async () => {},
	};
};

export const probeTags = async (device: BlockDevice, low: boolean, types?: ProbeFilter, usage?: ProbeFilter): Promise<ProbeTags> => {
	let tags = await probeFilesystem(device, low) ?? [];
	if (types && !matches(types,tags.find(([k]) => k === 'TYPE')?.[1] ?? '')) tags = [];
	if (usage && !matches(usage,tags.find(([k]) => k === 'USAGE')?.[1] ?? '')) tags = [];
	const table = await probePartitionTable(device);
	if (table) {
		if (table.id) tags.push(['PTUUID',table.id]);
		tags.push(['PTTYPE',table.type]);
	}
	return tags;
};

const longopts: Record<string,string> = {
	'cache-file':'c','no-encoding':'d','no-part-details':'D','garbage-collect':'g','output':'o','list-filesystems':'k','match-tag':'s',
	'match-token':'t','list-one':'l','label':'L','uuid':'U','probe':'p','hint':'H','info':'i','size':'S','offset':'O','usages':'u',
	'match-types':'n','version':'V','help':'h',
};

export const runBlkid = async (registry: BlockRegistry, argv: readonly string[]): Promise<BlkidResult> => {
	const ctl: Control = {output:'full',raw_chars:false,lowprobe:false,no_part_details:false,show:[]};
	let stdout = '', stderr = '', status = BLKID_EXIT_NOTFOUND;
	const result = (code = status): BlkidResult => ({stdout,stderr,status:code});
	const fail = (message: string, code = BLKID_EXIT_OTHER) => { stderr += 'blkid: ' + message + '\n'; return result(code); };
	const devices: string[] = [];
	let search: [string,string] | undefined;
	let lookup = false, evaluate = false;
	let types: ProbeFilter | undefined;
	let usage: ProbeFilter | undefined;
	let offset = 0, size = 0;
	const argumentsRequired = 'cHosStOULunw';
	const opts: [string,string][] = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--') { devices.push(...argv.slice(i+1)); break; }
		if (arg.startsWith('--')) {
			const equals = arg.indexOf('='), name = arg.slice(2,equals < 0 ? undefined : equals);
			const opt = longopts[name];
			if (!opt) return fail("unrecognized option '" + arg + "'",1);
			const value = argumentsRequired.includes(opt) ? (equals < 0 ? argv[++i] : arg.slice(equals+1)) : '';
			if (value === undefined) return fail("option '--" + name + "' requires an argument",1);
			opts.push([opt,value]);
		} else if (arg.startsWith('-') && arg.length > 1) {
			for (let j = 1; j < arg.length; j++) {
				const opt = arg[j];
				if (argumentsRequired.includes(opt)) {
					const value = arg.slice(j+1) || argv[++i];
					if (value === undefined) return fail("option requires an argument -- '" + opt + "'",1);
					opts.push([opt,value]); break;
				}
				opts.push([opt,'']);
			}
		} else devices.push(arg);
	}
	for (const [opt,value] of opts) {
		switch(opt) {
			case 'c': if (value !== '/dev/null') return fail('cache files are not yet supported'); break;
			case 'd': ctl.raw_chars = true; break;
			case 'D': ctl.no_part_details = true; break;
			case 'p': ctl.lowprobe = true; break;
			case 's': ctl.show.push(value); break;
			case 'l': lookup = true; break;
			case 'L': case 'U': search = [opt === 'L' ? 'LABEL' : 'UUID',value]; evaluate = true; break;
			case 't': {
				if (search) return fail('Can only search for one NAME=value pair');
				const pos = value.indexOf('=');
				if (pos < 1) return fail('-t needs NAME=value pair');
				search = [value.slice(0,pos),value.slice(pos+1)]; break;
			}
			case 'o':
				if (!['full','value','device','export','json'].includes(value)) return fail('unsupported output format ' + value);
				ctl.output = value as Output; break;
			case 'n':
				types = list_to_filter(value);
				if (!types.values[0]) return fail('invalid argument: ' + value);
				break;
			case 'u': {
				usage = list_to_filter(value);
				const invalid = usage.values.find(v => !['filesystem','raid','crypto','other'].includes(v));
				if (invalid !== undefined) return fail("unknown keyword in -u <list> argument: '" + invalid + "'");
				break;
			}
			case 'O': case 'S': {
				let bytes: number;
				try { bytes = parseSize(value); } catch { return fail("invalid " + (opt === 'O' ? 'offset' : 'size') + " argument: '" + value + "': Invalid argument"); }
				if (opt === 'O') offset = bytes; else size = bytes;
				break;
			}
			case 'v': case 'V': stdout = 'blkid from util-linux 2.41.5  (libblkid 2.41.5, 16-Jun-2026)\n'; return result(0);
			case 'w': break;
			default: return fail('option not yet implemented: -' + opt);
		}
	}
	if (types && usage) return fail('mutually exclusive arguments: --match-types --usages');
	if (ctl.lowprobe && !devices.length) return fail('The low-level probing mode requires a device');
	if (lookup && !search) return fail('The lookup option requires a search type specified using -t');
	const known = new Set(registry.list().map(info => info.path));
	const paths = devices.length ? devices.filter(path => known.has(path)) : [...known];
	for (const path of paths) {
		let values: ProbeTags;
		try {
			const raw = registry.get(path);
			const device = ctl.lowprobe ? probeRange(raw,offset,size) : raw;
			if (!device) return result(BLKID_EXIT_NOTFOUND);
			values = await probeTags(device,ctl.lowprobe,ctl.lowprobe ? types : undefined,ctl.lowprobe ? usage : undefined);
		}
		catch { if (ctl.lowprobe) return result(BLKID_EXIT_NOTFOUND); else continue; }
		if (search && !values.some(([k,v]) => k === search![0] && v === search![1])) continue;
		if (evaluate && values.length) { stdout += path + '\n'; return result(0); }
		if (values.length) status = 0;
		if (values.length || (ctl.lowprobe && ctl.output === 'json')) {
			if (stdout && ctl.output === 'export') stdout += '\n';
			stdout += print_tags(ctl,path,values);
		}
		if (ctl.lowprobe && !values.length) return result(BLKID_EXIT_NOTFOUND);
		if (lookup && values.length) break;
	}
	return result();
};
