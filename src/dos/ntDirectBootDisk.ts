// Feeds the direct NT loader (ntDirectBoot.ts) from the machine's boot disk: finds the system
// root on the NTFS boot partition that bootDiskProbe.ts reported as an NTLDR volume, reads
// ntoskrnl.exe, hal.dll, kdcom.dll, bootvid.dll, the SYSTEM hive and the NLS tables, and enters
// KiSystemStartup with them. Opt in only (VibeDosMachine callers pass the flag): the loader block
// it builds has no ARC disk signatures, no NTDETECT configuration tree and no boot driver list,
// so a real kernel stops before it can mount the boot volume. BOOTMGR disks (64-bit winload
// layouts) and FAT system partitions stay on the BIOS path.

import { probeBootDisk, type BootDiskProbe } from './bootDiskProbe';
import { bootNtKernelDirect, type NtDirectBootResult } from './ntDirectBoot';
import { ntfsLookup, ntfsReadFile, readNtfsVolume, type NtfsVolume } from './ntfsExtentMap';
import type { VibeDosMachine } from './vibeDos';

export interface NtDirectBootOutcome {
	ok: boolean;
	reason: string;
	ms: number;
	systemRoot?: string;
	result?: NtDirectBootResult;
}

const SYSTEM_ROOTS = ['\\WINDOWS', '\\WINNT'];

function readFile(vol: NtfsVolume, read: (lba: number, count: number) => Uint8Array, path: string): Uint8Array | null {
	const file = ntfsLookup(vol, path);
	if (!file) return null;
	return ntfsReadFile(vol, read, file);
}

export function ntDirectBootFromDisk(machine: VibeDosMachine): NtDirectBootOutcome {
	const t0 = performance.now();
	const fail = (reason: string): NtDirectBootOutcome => ({ ok: false, reason, ms: performance.now() - t0 });
	const dev = machine.bios.getDisk(0x80)?.blockDevice;
	if (!dev) return fail('no disk 80h');
	const read = (lba: number, count: number): Uint8Array => dev.readSectors(lba, count);
	const probe: BootDiskProbe = machine.bootProbe ?? probeBootDisk(read);
	if (probe.loader !== 'ntldr') return fail(`boot loader is ${probe.loader}, not NTLDR`);
	if (probe.fileSystem !== 'ntfs') return fail(`boot partition is ${probe.fileSystem}, not NTFS`);

	let vol: NtfsVolume;
	try {
		vol = readNtfsVolume(read, probe.partitionLba);
	} catch (e) {
		return fail(`NTFS volume at LBA ${probe.partitionLba}: ${(e as Error).message}`);
	}
	const systemRoot = SYSTEM_ROOTS.find((r) => ntfsLookup(vol, `${r}\\system32\\ntoskrnl.exe`) !== null);
	if (!systemRoot) return fail('no \\WINDOWS or \\WINNT system32\\ntoskrnl.exe');
	const sys32 = `${systemRoot}\\system32`;
	const need = (name: string): Uint8Array => {
		const bytes = readFile(vol, read, `${sys32}\\${name}`);
		if (!bytes) throw new Error(`cannot read ${sys32}\\${name}`);
		return bytes;
	};

	try {
		const module = (name: string) => ({
			name,
			fullDllPath: `\\SystemRoot\\system32\\${name}`,
			bytes: need(name),
		});
		const result = bootNtKernelDirect(machine, {
			majorVersion: 5,
			minorVersion: 1,
			ntBootPath: `${systemRoot}\\`,
			ntHalPath: `${systemRoot}\\`,
			kernel: module('ntoskrnl.exe'),
			hal: module('hal.dll'),
			extraModules: [module('kdcom.dll'), module('bootvid.dll')],
			systemHive: need('config\\SYSTEM'),
			ansiCodePage: readFile(vol, read, `${sys32}\\c_1252.nls`) ?? undefined,
			oemCodePage: readFile(vol, read, `${sys32}\\c_437.nls`) ?? undefined,
			unicodeCaseTable: readFile(vol, read, `${sys32}\\l_intl.nls`) ?? undefined,
		});
		return { ok: true, reason: 'entered KiSystemStartup', ms: performance.now() - t0, systemRoot, result };
	} catch (e) {
		return fail((e as Error).message);
	}
}
