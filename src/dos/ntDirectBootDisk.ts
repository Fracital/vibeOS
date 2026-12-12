// Front end of the TypeScript NT loader (ntDirectBoot.ts) for a machine's boot disk: on a disk
// whose boot sector loads NTLDR it reads BOOT.INI from the FAT or NTFS boot partition, takes the
// default entry (system root, options, /KERNEL= and /HAL=), reads the kernel, the HAL, the SYSTEM
// hive, the NLS tables, the OEM HAL font and every boot driver with the DLLs they import, and
// starts the kernel. Nothing from NTLDR, NTDETECT or the boot sector runs, so no loader text
// ever reaches the screen. Disks it cannot take (BOOTMGR, a /3GB entry, a file it cannot find)
// return ok=false with the reason, and the caller keeps the BIOS boot it already set up.

import { probeBootDisk, type BootDiskProbe } from './bootDiskProbe';
import { FatVolume } from './fatPatch';
import { BootHive, findBootDrivers, findNlsFileNames, selectControlSet } from './ntBootHive';
import { bootNtKernelDirect, peOsVersion, type NtDirectBootResult, type NtLoaderFile } from './ntDirectBoot';
import { readBiosDisks } from './ntDetect';
import { ntfsLookup, ntfsReadFile, readNtfsVolume, type NtfsFile, type NtfsVolume } from './ntfsExtentMap';
import type { VibeDosMachine } from './vibeDos';

export interface NtDirectBootOutcome {
	ok: boolean;
	reason: string;
	ms: number;
	systemRoot?: string;
	ntVersion?: string;
	result?: NtDirectBootResult;
}

type ReadFile = (path: string) => Uint8Array | null;

// NT releases this loader has booted to the desktop headless (kernel, HAL, boot drivers and
// logon all came up); others keep the BIOS path until they are verified
export const VERIFIED_NT_VERSIONS = new Set(['4.0', '5.1']);

export interface NtDirectBootOptions {
	// boot NT releases outside VERIFIED_NT_VERSIONS too (test harnesses)
	anyVersion?: boolean;
}

export interface BootIniEntry {
	arcPath: string;
	systemRoot: string;
	options: string;
}

export function parseBootIni(text: string): BootIniEntry | null {
	let section = '';
	let def = '';
	const entries: BootIniEntry[] = [];
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (line.length === 0 || line.startsWith(';')) continue;
		if (line.startsWith('[')) {
			section = line.toLowerCase();
			continue;
		}
		if (section === '[boot loader]') {
			const m = /^default\s*=\s*(.+)$/i.exec(line);
			if (m) def = m[1].trim();
		} else if (section === '[operating systems]') {
			const m = /^([^=\s]+)\s*=\s*("[^"]*"|\S+)\s*(.*)$/.exec(line);
			if (!m) continue;
			const target = m[1];
			const slash = target.indexOf('\\');
			if (slash < 0) continue;
			entries.push({ arcPath: target.slice(0, slash), systemRoot: target.slice(slash), options: m[3].trim() });
		}
	}
	const wanted = def.toLowerCase();
	return entries.find((e) => `${e.arcPath}${e.systemRoot}`.toLowerCase() === wanted) ?? entries[0] ?? null;
}

// boot.ini options in the form the kernel receives them: upper case, every slash a space
export function kernelLoadOptions(options: string): string {
	return options.toUpperCase().replace(/\//g, ' ').trim();
}

function optionValue(options: string, name: string): string | null {
	const m = new RegExp(`/${name}=(\\S+)`, 'i').exec(options);
	return m ? m[1] : null;
}

// the loader hands the kernel the raw OEM font: a .FNT file as is, or the first FONT resource
// (type 0x8008) of an NE .FON such as VGAOEM.FON
export function oemFontResource(file: Uint8Array | null): Uint8Array | null {
	if (!file || file.byteLength < 0x40) return null;
	const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
	if (dv.getUint16(0, true) !== 0x5a4d) return dv.getUint16(0, true) === 0x200 || dv.getUint16(0, true) === 0x300 ? file : null;
	const ne = dv.getUint32(0x3c, true);
	if (ne + 0x40 > file.byteLength || dv.getUint16(ne, true) !== 0x454e) return null;
	let t = ne + dv.getUint16(ne + 0x24, true);
	const end = ne + dv.getUint16(ne + 0x26, true);
	const shift = dv.getUint16(t, true);
	t += 2;
	while (t + 8 <= end) {
		const id = dv.getUint16(t, true);
		const count = dv.getUint16(t + 2, true);
		if (id === 0) return null;
		if (id === 0x8008 && count > 0) {
			const off = dv.getUint16(t + 8, true) * 2 ** shift;
			const len = dv.getUint16(t + 10, true) * 2 ** shift;
			return off < file.byteLength ? file.subarray(off, Math.min(file.byteLength, off + Math.max(len, 0x76))) : null;
		}
		t += 8 + count * 12;
	}
	return null;
}

function residentData(vol: NtfsVolume, read: (lba: number, count: number) => Uint8Array, file: NtfsFile): Uint8Array | null {
	const mft = vol.files.get(0);
	if (!mft) return null;
	const recordOffset = file.record * vol.recordBytes;
	let lba = -1;
	for (const [vcn, lcn, len] of mft.runs) {
		const start = vcn * vol.clusterBytes;
		if (recordOffset >= start && recordOffset < start + len * vol.clusterBytes && lcn >= 0) {
			lba = vol.partitionLba + (lcn * vol.clusterBytes + (recordOffset - start)) / 512;
			break;
		}
	}
	if (lba < 0) return null;
	const rec = read(lba, vol.recordBytes / 512).slice();
	const dv = new DataView(rec.buffer);
	if (dv.getUint32(0, true) !== 0x454c4946) return null;
	const usaOff = dv.getUint16(4, true);
	const usaCount = dv.getUint16(6, true);
	for (let i = 1; i < usaCount; i++) {
		const at = i * 512 - 2;
		if (at + 2 <= rec.byteLength) dv.setUint16(at, dv.getUint16(usaOff + i * 2, true), true);
	}
	let o = dv.getUint16(0x14, true);
	while (o + 8 <= rec.byteLength) {
		const type = dv.getUint32(o, true);
		if (type === 0xffffffff) break;
		const len = dv.getUint32(o + 4, true);
		if (len === 0) break;
		if (type === 0x80 && rec[o + 8] === 0 && rec[o + 9] === 0) {
			const clen = dv.getUint32(o + 0x10, true);
			const coff = dv.getUint16(o + 0x14, true);
			return rec.slice(o + coff, o + coff + clen);
		}
		o += len;
	}
	return null;
}

function openPartition(machine: VibeDosMachine, probe: BootDiskProbe): { read: ReadFile; fs: 'fat' | 'ntfs' } {
	const dev = machine.bios.getDisk(0x80)!.blockDevice;
	const read = (lba: number, count: number): Uint8Array => dev.readSectors(lba, count);
	if (probe.fileSystem === 'fat') {
		const vol = FatVolume.open({ readSectors: read, writeSectors: () => undefined });
		if (!vol) throw new Error('FAT boot partition did not mount');
		return { fs: 'fat', read: (path) => vol.readFile(path) };
	}
	if (probe.fileSystem === 'ntfs') {
		const vol = readNtfsVolume(read, probe.partitionLba);
		return {
			fs: 'ntfs',
			read: (path) => {
				const f = ntfsLookup(vol, path);
				if (!f || f.isDir) return null;
				return f.resident ? residentData(vol, read, f) : ntfsReadFile(vol, read, f);
			},
		};
	}
	throw new Error(`boot partition is ${probe.fileSystem}, not FAT or NTFS`);
}

export function ntDirectBootFromDisk(machine: VibeDosMachine, options: NtDirectBootOptions = {}): NtDirectBootOutcome {
	const t0 = performance.now();
	const fail = (reason: string): NtDirectBootOutcome => ({ ok: false, reason, ms: performance.now() - t0 });
	const disk = machine.bios.getDisk(0x80);
	if (!disk) return fail('no disk 80h');
	const probe: BootDiskProbe = machine.bootProbe ?? probeBootDisk((lba, count) => disk.blockDevice.readSectors(lba, count));
	if (probe.loader !== 'ntldr') return fail(`boot loader is ${probe.loader}, not NTLDR`);

	let lowMemory: Uint8Array | null = null;
	try {
		const part = openPartition(machine, probe);
		const iniBytes = part.read('\\BOOT.INI');
		if (!iniBytes) return fail('no BOOT.INI on the boot partition');
		const entry = parseBootIni(new TextDecoder('latin1').decode(iniBytes));
		if (!entry) return fail('BOOT.INI names no operating system');
		if (!/^multi\(0\)disk\(0\)rdisk\(0\)partition\(\d+\)$/i.test(entry.arcPath)) return fail(`boot entry ${entry.arcPath} is not on the first disk`);
		if (/\/3GB\b|\/USERVA=/i.test(entry.options)) return fail('boot entry uses /3GB, which this loader does not lay out');
		const root = entry.systemRoot.replace(/\\+$/, '');
		const sys32 = `${root}\\System32`;
		const need = (path: string): Uint8Array => {
			const b = part.read(path);
			if (!b) throw new Error(`cannot read ${path}`);
			return b;
		};

		// the PAE kernel when the entry asks for PAE, or for no-execute on a release that ships
		// ntkrnlpa.exe with NX support (XP SP2 and later; the vibeDOS CPU reports NX)
		const noExecute = optionValue(entry.options, 'NOEXECUTE');
		const wantPae = /\/PAE\b/i.test(entry.options) || (noExecute != null && noExecute.toUpperCase() !== 'ALWAYSOFF');
		const explicitKernel = optionValue(entry.options, 'KERNEL');
		const pae = !explicitKernel && wantPae && !/\/NOPAE\b/i.test(entry.options) && part.read(`${sys32}\\ntkrnlpa.exe`) !== null;
		const kernelName = explicitKernel ?? (pae ? 'ntkrnlpa.exe' : 'ntoskrnl.exe');
		const halName = optionValue(entry.options, 'HAL') ?? 'hal.dll';
		const kernelBytes = need(`${sys32}\\${kernelName}`);
		const ver = peOsVersion(kernelBytes);
		if (!ver || ver.major < 3 || ver.major > 5) return fail(`kernel version ${ver?.major}.${ver?.minor} is not NT 3 to 5`);
		if (!options.anyVersion && !VERIFIED_NT_VERSIONS.has(`${ver.major}.${ver.minor}`)) return fail(`NT ${ver.major}.${ver.minor} is not verified with this loader yet`);

		const hiveBytes = need(`${sys32}\\config\\SYSTEM`).slice();
		const hive = new BootHive(hiveBytes);
		if (hive.isDirty) return fail('SYSTEM hive needs SYSTEM.LOG replayed');
		const controlSet = selectControlSet(hive);
		const nlsNames = findNlsFileNames(hive, controlSet);
		if (!nlsNames.ansi || !nlsNames.oem || !nlsNames.caseTable) return fail('SYSTEM hive names no NLS tables');
		const bootFs = part.fs === 'fat' ? 'Fastfat' : 'Ntfs';
		const drivers = findBootDrivers(hive, controlSet, bootFs);

		const file = (name: string, fullPath: string, path: string): NtLoaderFile => ({ name, fullPath, bytes: need(path) });
		const bootDrivers = drivers.map((d) => {
			const rel = d.filePath.replace(/^\\SystemRoot\\/i, '').replace(/\0+$/, '');
			const base = rel.slice(rel.lastIndexOf('\\') + 1);
			return { entry: d, file: file(base, base, `${root}\\${rel}`) };
		});
		const resolveImport = (name: string, importerIsDriver: boolean): NtLoaderFile | null => {
			const dirs = importerIsDriver ? [`${sys32}\\DRIVERS`, sys32] : [sys32, `${sys32}\\DRIVERS`];
			for (const dir of dirs) {
				const bytes = part.read(`${dir}\\${name}`);
				if (bytes) return { name, fullPath: `${dir}\\${name}`, bytes };
			}
			return null;
		};

		// the loader writes its tables into conventional memory; a failure part way must leave
		// the boot sector, BIOS data area and stack the BIOS boot needs as they were
		lowMemory = machine.memory.ram.slice(0, 0x100000);
		const result = bootNtKernelDirect(machine, {
			ntMajor: ver.major,
			ntMinor: ver.minor,
			arcBootDevice: entry.arcPath,
			arcHalDevice: entry.arcPath,
			ntBootPath: `${root}\\`,
			ntHalPath: '\\',
			loadOptions: kernelLoadOptions(entry.options),
			kernel: { name: 'ntoskrnl.exe', fullPath: `${sys32}\\${kernelName}`, bytes: kernelBytes },
			hal: file('hal.dll', `${sys32}\\${halName}`, `${sys32}\\${halName}`),
			bootDrivers,
			resolveImport,
			systemHive: hiveBytes,
			ansiCodePage: need(`${sys32}\\${nlsNames.ansi}`),
			oemCodePage: need(`${sys32}\\${nlsNames.oem}`),
			unicodeCaseTable: need(`${sys32}\\${nlsNames.caseTable}`),
			oemFont: nlsNames.oemHalFont
				? oemFontResource(part.read(`${sys32}\\${nlsNames.oemHalFont}`) ?? part.read(`${root}\\FONTS\\${nlsNames.oemHalFont}`) ?? part.read(`${root}\\SYSTEM\\${nlsNames.oemHalFont}`))
				: null,
			infFile: ver.major >= 5 ? part.read(`${root}\\inf\\biosinfo.inf`) : null,
			driverDatabase: ver.major >= 5 ? part.read(`${root}\\AppPatch\\drvmain.sdb`) : null,
			disks: readBiosDisks(machine),
			fastDetect: /\/FASTDETECT\b/i.test(entry.options),
			pae,
		});
		return { ok: true, reason: 'entered KiSystemStartup', ms: performance.now() - t0, systemRoot: root, ntVersion: `${ver.major}.${ver.minor}`, result };
	} catch (e) {
		if (lowMemory) machine.memory.ram.set(lowMemory, 0);
		return fail((e as Error).message);
	}
}
