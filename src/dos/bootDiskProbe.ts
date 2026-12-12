// Tells which loader a hard disk boots, from the MBR and the first 16 sectors of the boot
// partition, without walking a file system: the volume boot code names the file it loads.
// Windows Vista and later load BOOTMGR, NT 3.1 through XP and Server 2003 load NTLDR, DOS and
// Windows 9x load IO.SYS (or WINBOOT.SYS). The machine picks its network adapter from this
// (Vista and later get the 82540EM, everything else keeps the NE2000) and the NT direct loader
// keys off it. 17 sector reads, so a streamed disk fetches at most two chunks.

export type BootLoaderKind = 'bootmgr' | 'ntldr' | 'dos' | 'unknown';

export interface BootDiskProbe {
	loader: BootLoaderKind;
	// LBA of the boot partition's first sector (0 for a disk without a partition table)
	partitionLba: number;
	fileSystem: 'ntfs' | 'fat' | 'other';
}

export type SectorRead = (lba: number, count: number) => Uint8Array;

const VBR_SCAN_SECTORS = 16;

function hasSignature(sector: Uint8Array): boolean {
	return sector.length >= 512 && sector[510] === 0x55 && sector[511] === 0xAA;
}

function ascii(b: Uint8Array, off: number, len: number): string {
	let s = '';
	for (let i = 0; i < len && off + i < b.length; i++) s += String.fromCharCode(b[off + i]);
	return s;
}

// a volume boot record starts with a jump and carries a BIOS parameter block
function looksLikeVbr(sector: Uint8Array): boolean {
	if (!hasSignature(sector)) return false;
	if (sector[0] !== 0xEB && sector[0] !== 0xE9) return false;
	const bytesPerSector = sector[11] | (sector[12] << 8);
	return bytesPerSector === 512 || bytesPerSector === 1024 || bytesPerSector === 2048 || bytesPerSector === 4096;
}

function findBootPartition(mbr: Uint8Array): number {
	let firstUsable = -1;
	for (let i = 0; i < 4; i++) {
		const e = 446 + i * 16;
		const type = mbr[e + 4];
		const lba = (mbr[e + 8] | (mbr[e + 9] << 8) | (mbr[e + 10] << 16) | (mbr[e + 11] << 24)) >>> 0;
		if (type === 0 || lba === 0) continue;
		if (mbr[e] === 0x80) return lba;
		if (firstUsable < 0 && type !== 0x05 && type !== 0x0F && type !== 0xEE) firstUsable = lba;
	}
	return firstUsable;
}

function containsName(bytes: Uint8Array, name: string): boolean {
	const n = name.length;
	outer: for (let i = 0; i + n <= bytes.length; i++) {
		for (let j = 0; j < n; j++) {
			if (bytes[i + j] !== name.charCodeAt(j)) continue outer;
		}
		return true;
	}
	// NTFS boot code also names the loader in UTF-16LE
	outer16: for (let i = 0; i + n * 2 <= bytes.length; i++) {
		for (let j = 0; j < n; j++) {
			if (bytes[i + j * 2] !== name.charCodeAt(j) || bytes[i + j * 2 + 1] !== 0) continue outer16;
		}
		return true;
	}
	return false;
}

export function probeBootDisk(read: SectorRead): BootDiskProbe {
	const unknown: BootDiskProbe = { loader: 'unknown', partitionLba: 0, fileSystem: 'other' };
	let sector0: Uint8Array;
	try {
		sector0 = read(0, 1);
	} catch {
		return unknown;
	}
	if (!hasSignature(sector0)) return unknown;

	let partitionLba = 0;
	if (!looksLikeVbr(sector0)) {
		const lba = findBootPartition(sector0);
		if (lba <= 0) return unknown;
		partitionLba = lba;
	}

	let vbr: Uint8Array;
	try {
		vbr = read(partitionLba, VBR_SCAN_SECTORS);
	} catch {
		return { ...unknown, partitionLba };
	}
	if (!looksLikeVbr(vbr)) return { ...unknown, partitionLba };

	const oem = ascii(vbr, 3, 8);
	const fat16Type = ascii(vbr, 54, 5);
	const fat32Type = ascii(vbr, 82, 5);
	const fileSystem = oem === 'NTFS    ' ? 'ntfs' : fat16Type === 'FAT12' || fat16Type === 'FAT16' || fat32Type === 'FAT32' ? 'fat' : 'other';

	let loader: BootLoaderKind = 'unknown';
	if (containsName(vbr, 'BOOTMGR')) loader = 'bootmgr';
	else if (containsName(vbr, 'NTLDR')) loader = 'ntldr';
	else if (fileSystem === 'fat' && (containsName(vbr, 'IO      SYS') || containsName(vbr, 'WINBOOT SYS') || containsName(vbr, 'IBMBIO  COM'))) loader = 'dos';
	return { loader, partitionLba, fileSystem };
}
