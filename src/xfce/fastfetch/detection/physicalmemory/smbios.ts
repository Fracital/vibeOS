// fastfetch 2.71.0 src/common/smbios.h and the Linux part of
// src/common/impl/smbios.c, kept with PhysicalMemory (its only translated
// user) because the port adds no files under common/. The table is a byte
// string; a header is its offset into it. Reads past the end see the NUL the
// C buffer carries after its last byte. The /dev/mem fallbacks need open,
// pread and mmap, which the Guest lacks: they stop with a PENDING error.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufClear, ffStrbufIgnCaseEqualS, ffStrbufStartsWithIgnCaseS, ffStrbufStartsWithS, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffAppendFileBuffer, ffOpenDeviceErrno } from '../../common/impl/io_unix';
import { ffParsePropLines } from '../../common/impl/properties';
import { strtol } from '../../common/libc';

export const FF_SMBIOS_TYPE_MEMORY_DEVICE = 17;
export const FF_SMBIOS_TYPE_END_OF_TABLE = 127;

export interface FFSmbiosTable { data: string; headers: (number | null)[] }

// one byte of the table, 0 past its end
export const smbiosByte = (t: FFSmbiosTable, i: number): number => (i < t.data.length ? t.data.charCodeAt(i) : 0);
export const smbiosLe16 = (t: FFSmbiosTable, i: number): number => smbiosByte(t, i) | (smbiosByte(t, i + 1) << 8);
export const smbiosLe32 = (t: FFSmbiosTable, i: number): number => (smbiosLe16(t, i) | (smbiosLe16(t, i + 2) << 16)) >>> 0;
// the C string at I
function cstrAt(t: FFSmbiosTable, i: number): string {
	let e = i;
	while (smbiosByte(t, e) !== 0) e++;
	return t.data.slice(i, e);
}

export function ffIsSmbiosValueSet(value: FFstrbuf): boolean {
	ffStrbufTrimRightSpace(value);
	if (!(value.length > 0 &&
		!ffStrbufStartsWithIgnCaseS(value, 'To be filled') &&
		!ffStrbufStartsWithIgnCaseS(value, 'To be set') &&
		!ffStrbufStartsWithIgnCaseS(value, 'OEM') &&
		!ffStrbufStartsWithIgnCaseS(value, 'O.E.M.') &&
		!ffStrbufStartsWithIgnCaseS(value, 'System Product') &&
		!ffStrbufStartsWithIgnCaseS(value, 'Unknown Product') &&
		!ffStrbufIgnCaseEqualS(value, 'None') &&
		!ffStrbufIgnCaseEqualS(value, 'System Name') &&
		!ffStrbufIgnCaseEqualS(value, 'System Version') &&
		!ffStrbufIgnCaseEqualS(value, 'System SKU#') &&
		!ffStrbufIgnCaseEqualS(value, 'Default string') &&
		!ffStrbufIgnCaseEqualS(value, 'Undefined') &&
		!ffStrbufIgnCaseEqualS(value, 'Not Specified') &&
		!ffStrbufIgnCaseEqualS(value, 'Not Applicable') &&
		!ffStrbufIgnCaseEqualS(value, 'Not Defined') &&
		!ffStrbufIgnCaseEqualS(value, 'Not Available') &&
		!ffStrbufIgnCaseEqualS(value, 'INVALID') &&
		!ffStrbufIgnCaseEqualS(value, 'Type1ProductConfigId') &&
		!ffStrbufIgnCaseEqualS(value, 'TBD by OEM') &&
		!ffStrbufIgnCaseEqualS(value, 'No Enclosure') &&
		!ffStrbufIgnCaseEqualS(value, 'Chassis Version') &&
		!ffStrbufIgnCaseEqualS(value, 'All Series') &&
		!ffStrbufIgnCaseEqualS(value, 'N/A') &&
		!ffStrbufIgnCaseEqualS(value, 'Unknown') &&
		!ffStrbufIgnCaseEqualS(value, 'Standard'))) return false;
	// some implementations write "0x0000" for an unset value, strings included
	let zero = ffStrbufStartsWithS(value, '0x0');
	if (zero) {
		for (let i = 2; i < value.length; i++) if (value.chars[i] !== '0') { zero = false; break; }
	}
	return !zero;
}
export function ffCleanUpSmbiosValue(value: FFstrbuf): void {
	if (!ffIsSmbiosValueSet(value)) ffStrbufClear(value);
}

// INDEX starts from 1; null for 0 or an empty string section
export function ffSmbiosLocateString(t: FFSmbiosTable, start: number, index: number): string | null {
	if (index === 0 || smbiosByte(t, start) === 0) return null;
	while (--index) start += cstrAt(t, start).length + 1;
	return cstrAt(t, start);
}

export function ffSmbiosNextEntry(t: FFSmbiosTable, header: number): number {
	let p = header + smbiosByte(t, header + 1);
	if (smbiosByte(t, p)) {
		do p += cstrAt(t, p).length + 1;
		while (smbiosByte(t, p));
	} else p++; // The terminator is always double 0 even if there is no string
	return p + 1;
}

function parseSmbiosTable(t: FFSmbiosTable, length: number): boolean {
	let endOfTable: number | null = null;
	for (let header = 0; header + 4 < length; header = ffSmbiosNextEntry(t, header)) {
		endOfTable = header;
		const type = smbiosByte(t, header), len = smbiosByte(t, header + 1);
		if (len < 4) break;
		if (smbiosLe16(t, header + 2) >= 0xff00) break;
		// a formatted section past the end means a malformed table: stop
		// before it loops forever
		if (header + len > length) break;
		if (type < FF_SMBIOS_TYPE_END_OF_TABLE) {
			if (t.headers[type] === null) t.headers[type] = header;
		} else if (type === FF_SMBIOS_TYPE_END_OF_TABLE) break;
	}
	if (endOfTable === null) return false;
	t.headers[FF_SMBIOS_TYPE_END_OF_TABLE] = endOfTable;
	return true;
}

async function fillTableBufferPlatform(ff: FF, buffer: FFstrbuf): Promise<boolean> {
	if (await ffAppendFileBuffer(ff, '/sys/firmware/dmi/tables/DMI', buffer)) return true;
	const strEntryAddress = new FFstrbuf();
	{
		const systab = new FFstrbuf();
		if (!(await ffAppendFileBuffer(ff, '/sys/firmware/efi/systab', systab))) return false;
		if (!ffParsePropLines(systab.chars, 'SMBIOS3=', strEntryAddress) && !ffParsePropLines(systab.chars, 'SMBIOS=', strEntryAddress)) return false;
	}
	const entryAddress = strtol(strEntryAddress.chars, 0, 16)[0];
	if (entryAddress === 0) return false;
	// open ("/dev/mem", O_RDONLY): a failed open ends it; reading physical
	// memory after a successful one has no Guest call (ffOpenDeviceErrno)
	await ffOpenDeviceErrno(ff, '/dev/mem');
	return false;
}

// getSmbiosTableBufferFallback: the legacy BIOS scan of /dev/mem from 0xF0000
async function fillTableBufferFallback(ff: FF, _buffer: FFstrbuf): Promise<boolean> {
	await ffOpenDeviceErrno(ff, '/dev/mem');
	return false;
}

export async function ffGetSmbiosHeaderTable(ff: FF): Promise<FFSmbiosTable | null> {
	const t = await ff.onceAsync('smbios.table', async (): Promise<FFSmbiosTable> => {
		const buffer = new FFstrbuf();
		const table: FFSmbiosTable = { data: '', headers: new Array(FF_SMBIOS_TYPE_END_OF_TABLE + 1).fill(null) };
		if (!(await fillTableBufferPlatform(ff, buffer))) {
			if (!(await fillTableBufferFallback(ff, buffer))) return table;
		}
		table.data = buffer.chars;
		if (!parseSmbiosTable(table, buffer.length)) table.data = '';
		return table;
	});
	if (t.data.length === 0) return null;
	return t;
}
