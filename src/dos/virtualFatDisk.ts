// Runtime Virtual FAT12/FAT16 Disk Synthesizer.
// Builds a valid MBR + BPB/VBR + dual FAT tables + root directory + nested subdirectories
// + data clusters directly in memory from loose files or a JSON manifest, avoiding static
// multi-megabyte .img blobs that are mostly zero padding.

const SECTOR_SIZE = 512;

export type VirtualFatType = 'auto' | 'fat12' | 'fat16';

export interface VirtualFatFile {
	/** Relative path inside the FAT volume, e.g. 'README.TXT' or 'GAMES/DOOM.TXT'. */
	path: string;
	/** File content as raw bytes or UTF-8 string. */
	data: Uint8Array | string;
	/** Optional DOS file attributes (default 0x20 Archive). */
	attributes?: number;
}

export interface VirtualFatTimestamp {
	year: number;
	month: number;
	day: number;
	hour?: number;
	minute?: number;
	second?: number;
}

export interface VirtualFatOptions {
	/** Prepend a 512-byte MBR with partition 0 (default true). */
	mbr?: boolean;
	/** Force 'fat12' or 'fat16', or 'auto' based on cluster count (default 'auto'). */
	fatType?: VirtualFatType;
	/** Total disk sectors including MBR (auto-computed if omitted). */
	totalSectors?: number;
	/** Partition start LBA when mbr=true (default sectorsPerTrack). */
	partitionStartLba?: number;
	/** Sectors per cluster (power of two 1..64; default 4 for FAT12, 1 for small FAT16). */
	sectorsPerCluster?: number;
	/** Sectors per track for CHS/BPB geometry (default 63). */
	sectorsPerTrack?: number;
	/** Head count for CHS/BPB geometry (default 16). */
	heads?: number;
	/** Root directory entry count, multiple of 16 (default 128 for FAT12, 512 for FAT16). */
	rootEntries?: number;
	/** 8-character OEM identifier in BPB (default 'VIBEOS  '). */
	oemName?: string;
	/** 11-character volume label (default 'VIBEOS_DISK'). */
	volumeLabel?: string;
	/** 32-bit volume serial number (default 0x56494245). */
	volumeSerial?: number;
	/** BIOS drive number in EBPB (default 0x80). */
	driveNumber?: number;
	/** Deterministic DOS timestamp for all entries. */
	timestamp?: VirtualFatTimestamp;
}

export interface VirtualFatManifestFile {
	path: string;
	/** Inline UTF-8 text content. */
	text?: string;
	/** Inline base64-encoded binary content. */
	base64?: string;
	/** Loose file URL to fetch if neither text nor base64 is inline. */
	url?: string;
}

export interface VirtualFatManifest {
	version: 1;
	options?: VirtualFatOptions;
	files: VirtualFatManifestFile[];
}

interface DirNode {
	name: string;
	shortName: Uint8Array;
	files: Array<{ shortName: Uint8Array; data: Uint8Array; attributes: number }>;
	subdirs: Map<string, DirNode>;
	startCluster: number;
}

const textEncoder = new TextEncoder();

function encodeAsciiPadded(str: string, len: number): Uint8Array {
	const out = new Uint8Array(len);
	out.fill(0x20);
	for (let i = 0; i < Math.min(str.length, len); i++) {
		const code = str.charCodeAt(i);
		out[i] = code >= 0x20 && code <= 0x7e ? code : 0x5f;
	}
	return out;
}

function sanitizeShortToken(raw: string, maxLen: number): string {
	let out = '';
	const upper = raw.toUpperCase();
	for (let i = 0; i < upper.length && out.length < maxLen; i++) {
		const c = upper.charCodeAt(i);
		const valid =
			(c >= 0x41 && c <= 0x5a) || // A-Z
			(c >= 0x30 && c <= 0x39) || // 0-9
			c === 0x5f || // _
			c === 0x2d || // -
			c === 0x24 || // $
			c === 0x7e || // ~
			c === 0x21 || // !
			c === 0x23 || // #
			c === 0x25 || // %
			c === 0x26 || // &
			c === 0x28 || // (
			c === 0x29 || // )
			c === 0x40 || // @
			c === 0x5e; // ^
		if (valid) out += upper[i];
	}
	return out;
}

/** Encodes a filename or directory component into an 11-byte FAT 8.3 short name. */
export function encodeFatShortName(component: string): Uint8Array {
	const trimmed = component.trim();
	const dot = trimmed.lastIndexOf('.');
	const rawBase = dot > 0 ? trimmed.slice(0, dot) : trimmed;
	const rawExt = dot > 0 ? trimmed.slice(dot + 1) : '';
	const base = sanitizeShortToken(rawBase, 8) || 'FILE';
	const ext = sanitizeShortToken(rawExt, 3);
	const out = new Uint8Array(11);
	out.fill(0x20);
	for (let i = 0; i < base.length; i++) out[i] = base.charCodeAt(i);
	for (let i = 0; i < ext.length; i++) out[8 + i] = ext.charCodeAt(i);
	return out;
}

function encodeDosTimeDate(ts?: VirtualFatTimestamp): { dosTime: number; dosDate: number } {
	const year = Math.max(1980, Math.min(2107, ts?.year ?? 2026));
	const month = Math.max(1, Math.min(12, ts?.month ?? 12));
	const day = Math.max(1, Math.min(31, ts?.day ?? 16));
	const hour = Math.max(0, Math.min(23, ts?.hour ?? 12));
	const minute = Math.max(0, Math.min(59, ts?.minute ?? 0));
	const second = Math.max(0, Math.min(59, ts?.second ?? 0));
	const dosTime = (hour << 11) | (minute << 5) | (second >> 1);
	const dosDate = ((year - 1980) << 9) | (month << 5) | day;
	return { dosTime, dosDate };
}

function lbaToChs(lba: number, heads: number, spt: number): [number, number, number] {
	const maxCyl = 1023;
	const rawCyl = Math.floor(lba / (heads * spt));
	if (rawCyl > maxCyl) {
		return [heads - 1, (spt & 0x3f) | ((maxCyl >> 2) & 0xc0), maxCyl & 0xff];
	}
	const rem = lba % (heads * spt);
	const head = Math.floor(rem / spt);
	const sec = (rem % spt) + 1;
	return [head & 0xff, (sec & 0x3f) | ((rawCyl >> 2) & 0xc0), rawCyl & 0xff];
}

function makeDirNode(name: string): DirNode {
	return {
		name,
		shortName: encodeFatShortName(name || 'ROOT'),
		files: [],
		subdirs: new Map(),
		startCluster: 0,
	};
}

function buildDirectoryTree(files: VirtualFatFile[]): DirNode {
	const root = makeDirNode('');
	for (const entry of files) {
		const norm = entry.path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
		if (!norm) continue;
		const parts = norm.split('/').filter(Boolean);
		if (parts.length === 0) continue;
		let cur = root;
		for (let i = 0; i < parts.length - 1; i++) {
			const dirSeg = parts[i];
			const key = dirSeg.toUpperCase();
			let child = cur.subdirs.get(key);
			if (!child) {
				child = makeDirNode(dirSeg);
				cur.subdirs.set(key, child);
			}
			cur = child;
		}
		const fileBytes =
			typeof entry.data === 'string' ? textEncoder.encode(entry.data) : entry.data;
		cur.files.push({
			shortName: encodeFatShortName(parts[parts.length - 1]),
			data: fileBytes,
			attributes: entry.attributes ?? 0x20,
		});
	}
	return root;
}

function estimateRequiredClusters(node: DirNode, bytesPerCluster: number, isRoot: boolean): number {
	let clusters = 0;
	if (!isRoot) {
		const entryCount = 2 + node.files.length + node.subdirs.size;
		clusters += Math.max(1, Math.ceil((entryCount * 32) / bytesPerCluster));
	}
	for (const f of node.files) {
		if (f.data.byteLength > 0) {
			clusters += Math.ceil(f.data.byteLength / bytesPerCluster);
		}
	}
	for (const sub of node.subdirs.values()) {
		clusters += estimateRequiredClusters(sub, bytesPerCluster, false);
	}
	return clusters;
}

function writeU16(buf: Uint8Array, off: number, val: number): void {
	buf[off] = val & 0xff;
	buf[off + 1] = (val >>> 8) & 0xff;
}

function writeU32(buf: Uint8Array, off: number, val: number): void {
	buf[off] = val & 0xff;
	buf[off + 1] = (val >>> 8) & 0xff;
	buf[off + 2] = (val >>> 16) & 0xff;
	buf[off + 3] = (val >>> 24) & 0xff;
}

function decodeBase64(b64: string): Uint8Array {
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

/**
 * Synthesizes a complete FAT12 or FAT16 disk image (with optional MBR) in memory
 * directly from an array of loose files.
 */
export function synthesizeVirtualFatDisk(
	files: VirtualFatFile[],
	options: VirtualFatOptions = {}
): Uint8Array {
	const hasMbr = options.mbr ?? true;
	const spt = options.sectorsPerTrack ?? 63;
	const heads = options.heads ?? 16;
	const partStart = hasMbr ? (options.partitionStartLba ?? spt) : 0;
	const root = buildDirectoryTree(files);

	// Determine FAT type and geometry.
	const requestedFat = options.fatType ?? 'auto';
	let spc = options.sectorsPerCluster ?? (requestedFat === 'fat16' ? 1 : 4);
	if (!Number.isInteger(spc) || spc < 1 || spc > 64 || (spc & (spc - 1)) !== 0) {
		throw new Error(`Invalid sectorsPerCluster: ${spc}`);
	}

	const bytesPerCluster = spc * SECTOR_SIZE;
	const neededClusters = estimateRequiredClusters(root, bytesPerCluster, true);

	let isFat16: boolean;
	if (requestedFat === 'fat16') {
		isFat16 = true;
	} else if (requestedFat === 'fat12') {
		isFat16 = false;
	} else {
		// Auto: use FAT12 when totalSectors or cluster count fits comfortably in FAT12 (< 4085 clusters).
		if (options.totalSectors !== undefined) {
			const approxDataSectors = Math.max(0, options.totalSectors - partStart - 40);
			isFat16 = Math.floor(approxDataSectors / spc) >= 4085;
		} else {
			isFat16 = neededClusters >= 4000;
		}
	}

	const rootEntries = options.rootEntries ?? (isFat16 ? 512 : 128);
	const rootSectors = Math.ceil((rootEntries * 32) / SECTOR_SIZE);
	const reservedSectors = 1;
	const numFats = 2;

	let totalSectors = options.totalSectors;
	if (totalSectors === undefined) {
		const minClusters = isFat16 ? Math.max(4096, neededClusters + 64) : Math.max(256, neededClusters + 32);
		const estFatBytes = isFat16 ? (minClusters + 2) * 2 : Math.ceil(((minClusters + 2) * 3) / 2);
		const estFatSectors = Math.ceil(estFatBytes / SECTOR_SIZE);
		const rawTotal = partStart + reservedSectors + numFats * estFatSectors + rootSectors + minClusters * spc;
		const cylSectors = Math.max(1, heads * spt);
		totalSectors = Math.ceil(rawTotal / cylSectors) * cylSectors;
	}

	const partSectors = totalSectors - partStart;
	if (partSectors <= reservedSectors + rootSectors + 4) {
		throw new Error(`Disk too small: totalSectors=${totalSectors}, partStart=${partStart}`);
	}

	// Solve for sectorsPerFat iteratively so FAT size covers all data clusters.
	let fatSectors = 1;
	let dataClusters = 0;
	for (let iter = 0; iter < 8; iter++) {
		const dataStartRel = reservedSectors + numFats * fatSectors + rootSectors;
		const dataSectors = partSectors - dataStartRel;
		if (dataSectors <= 0) {
			throw new Error(`Partition too small for FAT metadata (${partSectors} sectors)`);
		}
		dataClusters = Math.floor(dataSectors / spc);
		const requiredFatBytes = isFat16
			? (dataClusters + 2) * 2
			: Math.ceil(((dataClusters + 2) * 3) / 2);
		const nextFatSectors = Math.max(1, Math.ceil(requiredFatBytes / SECTOR_SIZE));
		if (nextFatSectors === fatSectors) break;
		fatSectors = nextFatSectors;
	}

	if (!isFat16 && dataClusters >= 4085) {
		throw new Error(`FAT12 cannot address ${dataClusters} clusters (max 4084); use fatType: 'fat16' or larger sectorsPerCluster`);
	}
	if (isFat16 && dataClusters < 4085) {
		throw new Error(`FAT16 requires at least 4085 clusters (got ${dataClusters}); increase totalSectors or lower sectorsPerCluster`);
	}
	if (neededClusters > dataClusters) {
		throw new Error(`Files require ${neededClusters} clusters, but volume only has ${dataClusters} data clusters`);
	}

	const img = new Uint8Array(totalSectors * SECTOR_SIZE);

	// 1. MBR at LBA 0
	if (hasMbr) {
		const partOff = 0x1be;
		const startChs = lbaToChs(partStart, heads, spt);
		const endChs = lbaToChs(totalSectors - 1, heads, spt);
		const partType = !isFat16 ? 0x01 : partSectors < 65536 ? 0x04 : 0x06;
		img[partOff + 0] = 0x00;
		img[partOff + 1] = startChs[0];
		img[partOff + 2] = startChs[1];
		img[partOff + 3] = startChs[2];
		img[partOff + 4] = partType;
		img[partOff + 5] = endChs[0];
		img[partOff + 6] = endChs[1];
		img[partOff + 7] = endChs[2];
		writeU32(img, partOff + 8, partStart);
		writeU32(img, partOff + 12, partSectors);
		img[0x1fe] = 0x55;
		img[0x1ff] = 0xaa;
	}

	// 2. VBR / BPB at partStart
	const vbrOff = partStart * SECTOR_SIZE;
	const oem = encodeAsciiPadded(options.oemName ?? 'VIBEOS  ', 8);
	const volLabel = encodeAsciiPadded(options.volumeLabel ?? 'VIBEOS_DISK', 11);
	const fsLabel = encodeAsciiPadded(isFat16 ? 'FAT16   ' : 'FAT12   ', 8);
	const mediaDesc = hasMbr ? 0xf8 : 0xf0;

	img[vbrOff + 0] = 0xeb;
	img[vbrOff + 1] = 0x3c;
	img[vbrOff + 2] = 0x90;
	img.set(oem, vbrOff + 3);
	writeU16(img, vbrOff + 11, SECTOR_SIZE);
	img[vbrOff + 13] = spc;
	writeU16(img, vbrOff + 14, reservedSectors);
	img[vbrOff + 16] = numFats;
	writeU16(img, vbrOff + 17, rootEntries);
	writeU16(img, vbrOff + 19, partSectors < 65536 ? partSectors : 0);
	img[vbrOff + 21] = mediaDesc;
	writeU16(img, vbrOff + 22, fatSectors);
	writeU16(img, vbrOff + 24, spt);
	writeU16(img, vbrOff + 26, heads);
	writeU32(img, vbrOff + 28, partStart);
	writeU32(img, vbrOff + 32, partSectors >= 65536 ? partSectors : 0);
	img[vbrOff + 36] = options.driveNumber ?? (hasMbr ? 0x80 : 0x00);
	img[vbrOff + 38] = 0x29;
	writeU32(img, vbrOff + 39, options.volumeSerial ?? 0x56494245);
	img.set(volLabel, vbrOff + 43);
	img.set(fsLabel, vbrOff + 54);
	img[vbrOff + 0x1fe] = 0x55;
	img[vbrOff + 0x1ff] = 0xaa;

	// 3. FAT tables
	const fat1Off = (partStart + reservedSectors) * SECTOR_SIZE;
	const fat2Off = (partStart + reservedSectors + fatSectors) * SECTOR_SIZE;
	const eoc = isFat16 ? 0xffff : 0xfff;

	const setFat = (cluster: number, value: number): void => {
		if (isFat16) {
			writeU16(img, fat1Off + cluster * 2, value & 0xffff);
			writeU16(img, fat2Off + cluster * 2, value & 0xffff);
		} else {
			const v = value & 0xfff;
			const off = Math.floor((cluster * 3) / 2);
			for (const base of [fat1Off, fat2Off]) {
				if ((cluster & 1) === 0) {
					img[base + off] = v & 0xff;
					img[base + off + 1] = (img[base + off + 1] & 0xf0) | ((v >>> 8) & 0x0f);
				} else {
					img[base + off] = (img[base + off] & 0x0f) | ((v << 4) & 0xf0);
					img[base + off + 1] = (v >>> 4) & 0xff;
				}
			}
		}
	};

	setFat(0, (isFat16 ? 0xff00 : 0xf00) | mediaDesc);
	setFat(1, eoc);

	const rootOff = (partStart + reservedSectors + numFats * fatSectors) * SECTOR_SIZE;
	const dataOff = rootOff + rootSectors * SECTOR_SIZE;
	const { dosTime, dosDate } = encodeDosTimeDate(options.timestamp);

	let nextCluster = 2;
	const allocChain = (count: number): number => {
		if (count <= 0) return 0;
		if (nextCluster + count > dataClusters + 2) {
			throw new Error(`FAT volume out of clusters (needed ${count} at cluster ${nextCluster})`);
		}
		const start = nextCluster;
		for (let i = 0; i < count; i++) {
			const c = start + i;
			setFat(c, i === count - 1 ? eoc : c + 1);
		}
		nextCluster += count;
		return start;
	};

	const writeDirEntry = (
		buf: Uint8Array,
		entOff: number,
		shortName: Uint8Array,
		attr: number,
		startCluster: number,
		size: number
	): void => {
		buf.set(shortName.subarray(0, 11), entOff);
		buf[entOff + 11] = attr;
		if ((attr & 0x08) === 0) {
			writeU16(buf, entOff + 14, dosTime);
			writeU16(buf, entOff + 16, dosDate);
			writeU16(buf, entOff + 18, dosDate);
		}
		writeU16(buf, entOff + 22, dosTime);
		writeU16(buf, entOff + 24, dosDate);
		writeU16(buf, entOff + 26, startCluster & 0xffff);
		writeU32(buf, entOff + 28, size >>> 0);
	};

	const populateDir = (node: DirNode, isRoot: boolean, parentCluster: number): void => {
		const entries: Array<{ shortName: Uint8Array; attr: number; startCluster: number; size: number }> = [];

		if (isRoot) {
			entries.push({
				shortName: volLabel,
				attr: 0x08, // Volume ID
				startCluster: 0,
				size: 0,
			});
		} else {
			entries.push({
				shortName: encodeAsciiPadded('.', 11),
				attr: 0x10,
				startCluster: node.startCluster,
				size: 0,
			});
			entries.push({
				shortName: encodeAsciiPadded('..', 11),
				attr: 0x10,
				startCluster: parentCluster,
				size: 0,
			});
		}

		// Allocate and write files in this directory.
		for (const file of node.files) {
			const size = file.data.byteLength;
			let startCluster = 0;
			if (size > 0) {
				const clustersNeeded = Math.ceil(size / bytesPerCluster);
				startCluster = allocChain(clustersNeeded);
				img.set(file.data, dataOff + (startCluster - 2) * bytesPerCluster);
			}
			entries.push({
				shortName: file.shortName,
				attr: file.attributes,
				startCluster,
				size,
			});
		}

		// Allocate cluster chains for subdirectories before recursing so their startCluster is known.
		for (const sub of node.subdirs.values()) {
			const subEntryCount = 2 + sub.files.length + sub.subdirs.size;
			const subClusters = Math.max(1, Math.ceil((subEntryCount * 32) / bytesPerCluster));
			sub.startCluster = allocChain(subClusters);
			entries.push({
				shortName: sub.shortName,
				attr: 0x10, // Directory
				startCluster: sub.startCluster,
				size: 0,
			});
		}

		if (isRoot) {
			if (entries.length > rootEntries) {
				throw new Error(`Root directory overflow: ${entries.length} entries > max ${rootEntries}`);
			}
			for (let i = 0; i < entries.length; i++) {
				const e = entries[i];
				writeDirEntry(img, rootOff + i * 32, e.shortName, e.attr, e.startCluster, e.size);
			}
		} else {
			const dirBaseOff = dataOff + (node.startCluster - 2) * bytesPerCluster;
			for (let i = 0; i < entries.length; i++) {
				const e = entries[i];
				writeDirEntry(img, dirBaseOff + i * 32, e.shortName, e.attr, e.startCluster, e.size);
			}
		}

		for (const sub of node.subdirs.values()) {
			populateDir(sub, false, isRoot ? 0 : node.startCluster);
		}
	};

	populateDir(root, true, 0);
	return img;
}

function crlf(lines: string[]): string {
	return lines.join('\r\n') + '\r\n';
}

/**
 * Synthesizes the 2.5 MiB vibeBox Guest Additions & Networking Pack (D:) FAT16 disk
 * in memory (identical layout to tooling/make-vibedos-extras.mjs) without downloading
 * public/vibedos-extras/vibeos-net-tools.img.
 */
export function synthesizeVibeNetToolsDisk(): Uint8Array {
	const files: VirtualFatFile[] = [
		{
			path: 'AUTORUN.INF',
			data: crlf([
				'[autorun]',
				'open=SETUP.BAT',
				'shellexecute=BROWSERS.HTM',
				'label=vibeBox Guest Additions',
				'action=Install vibeBox Guest Additions & Networking Pack',
				'shell\\install=Install vibeBox Guest Additions',
				'shell\\install\\command=SETUP.BAT',
				'shell\\browsers=Open Retro Browser Launchpad',
				'shell\\browsers\\command=start BROWSERS.HTM',
			]),
		},
		{
			path: 'SETUP.BAT',
			data: crlf([
				'@ECHO OFF',
				'CLS',
				'ECHO ========================================================================',
				'ECHO   vibeBox Guest Additions & Networking Pack (Drive D:)',
				'ECHO ========================================================================',
				'ECHO.',
				'ECHO Virtual Hardware Active:',
				'ECHO   * Display  : VBoxSVGA / Bochs VBE (2D/3D Accelerated)',
				'ECHO   * Network  : NE2000 ISA (0x300 IRQ 11) + RTL8029AS PCI (10.0.2.15)',
				'ECHO   * Gateway  : 10.0.2.2:8080 (TLS 1.3 Offloading HTTP Proxy)',
				'ECHO.',
				'IF EXIST D:\\PROXY.REG IF EXIST %WINDIR%\\REGEDIT.EXE (',
				'  ECHO Applying vibeBox HTTP/TLS Gateway Proxy settings (10.0.2.2:8080)...',
				'  %WINDIR%\\REGEDIT.EXE /S D:\\PROXY.REG',
				'  ECHO Proxy configured for Internet Explorer.',
				')',
				'IF EXIST D:\\PROXY.REG IF EXIST C:\\WINDOWS\\REGEDIT.EXE (',
				'  C:\\WINDOWS\\REGEDIT.EXE /S D:\\PROXY.REG',
				')',
				'ECHO.',
				'ECHO Opening vibeBox Guest Additions & Retro Browser Launchpad...',
				'IF EXIST %WINDIR%\\COMMAND\\START.EXE %WINDIR%\\COMMAND\\START.EXE D:\\BROWSERS.HTM',
				'IF NOT EXIST %WINDIR%\\COMMAND\\START.EXE START D:\\BROWSERS.HTM',
				'ECHO.',
				'ECHO Done! See D:\\README.TXT for DOS, Win 3.1, and Win95-XP instructions.',
				'PAUSE',
			]),
		},
		{
			path: 'README.TXT',
			data: crlf([
				'========================================================================',
				'  vibeDOS / vibeBox Networking & Browser Overlay Pack (Drive D:)',
				'========================================================================',
				'',
				'Virtual Hardware Provided by vibeDOS:',
				'  * Legacy ISA NE2000 : I/O 0x300, IRQ 11 (works with DOS & Win 3.1)',
				'  * PCI RTL8029AS     : PCI 10EC:8029, BAR0 0xC100, IRQ 11 (Win95-XP)',
				'  * Virtual Gateway   : 10.0.2.2 (vibeOS Virtual Network)',
				'',
				'Network Addressing (DHCP or Static):',
				'  * Guest IP          : 10.0.2.15',
				'  * Subnet Mask       : 255.255.255.0',
				'  * Default Gateway   : 10.0.2.2',
				'  * DNS Server        : 10.0.2.3 (forwarded to 1.1.1.1 via gateway)',
				'  * HTTP/HTTPS Proxy  : 10.0.2.2:8080 (TLS 1.3 offloading gateway)',
				'',
				'How the 10.0.2.2:8080 Proxy Works:',
				'  Retro browsers (Win 3.1 Netscape/Opera, Win95/98 IE, DOS Lynx) do not',
				'  support modern TLS 1.3. Set your browser HTTP Proxy to 10.0.2.2 port',
				'  8080 and browse using http:// URLs. vibeDOS automatically upgrades',
				'  requests to modern HTTPS via gateway and returns clean HTTP/1.1 HTML.',
				'  Test it by opening http://10.0.2.2:8080/ or D:\\BROWSERS.HTM.',
				'',
				'Included Files on D:\\ :',
				'  BROWSERS.HTM  - Offline browser & driver launchpad (open in browser)',
				'  AUTOEXEC.BAT  - DOS packet driver + mTCP + proxy environment snippet',
				'  MTCP.CFG      - Pre-configured mTCP config (10.0.2.15 / 10.0.2.2)',
				'  TRUMPWSK.INI  - Pre-configured Trumpet Winsock 3.0 config (Win 3.1)',
				'  WATTCP.CFG    - Pre-configured WatTCP config (Lynx / Arachne DOS)',
				'  PROXY.REG     - Double-click on Win95/98/ME/NT4/2K/XP to set IE proxy',
				'  NETTEST.BAT   - Quick DOS connectivity check script',
				'',
				'Quick Setup by OS:',
				'  [DOS 6.22 / FreeDOS]',
				'    1. Load Crynwr packet driver: NE2000.COM 0x60 11 0x300',
				'    2. SET MTCPCFG=D:\\MTCP.CFG  (and SET WATTCP.CFG=D:\\)',
				'    3. Run DHCP or use the pre-set static IP 10.0.2.15.',
				'',
				'  [Windows 3.1 / WfW 3.11]',
				'    Option A (Trumpet Winsock): Load NE2000.COM 0x60 11 0x300 before',
				'      WIN, copy D:\\TRUMPWSK.INI into your Trumpet folder, and run WIN.',
				'    Option B (WfW 3.11 TCP/IP-32): Install "Novell NE2000 Compatible"',
				'      at I/O 300h, IRQ 11, enable DHCP or set 10.0.2.15 / 10.0.2.2.',
				'    In Netscape 4.08 or Opera 3.62, set HTTP Proxy = 10.0.2.2:8080.',
				'',
				'  [Windows 95 / 98 / ME / NT4 / 2000 / XP]',
				'    * PCI Realtek RTL8029(AS) / NE2000 Compatible is detected natively.',
				'    * DHCP assigns 10.0.2.15 automatically.',
				'    * Double-click D:\\PROXY.REG to enable 10.0.2.2:8080 in IE, then',
				'      open D:\\BROWSERS.HTM to grab RetroZilla, Mypal 68, or Supermium.',
			]),
		},
		{
			path: 'AUTOEXEC.BAT',
			data: crlf([
				'@ECHO OFF',
				'REM vibeDOS Networking Startup Snippet (ISA NE2000 at 0x300, IRQ 11)',
				'REM Copy NE2000.COM (Crynwr Packet Driver) to C:\\NET\\ or D:\\',
				'IF EXIST C:\\NET\\NE2000.COM C:\\NET\\NE2000.COM 0x60 11 0x300',
				'IF EXIST D:\\NE2000.COM D:\\NE2000.COM 0x60 11 0x300',
				'SET MTCPCFG=D:\\MTCP.CFG',
				'SET WATTCP.CFG=D:\\',
				'SET HTTP_PROXY=http://10.0.2.2:8080',
				'SET HTTPS_PROXY=http://10.0.2.2:8080',
				'ECHO vibeDOS network environment configured (10.0.2.15 / Proxy 10.0.2.2:8080).',
			]),
		},
		{
			path: 'MTCP.CFG',
			data: crlf([
				'# Pre-configured mTCP settings for vibeDOS (ISA NE2000 0x300 IRQ 11)',
				'PACKETINT 0x60',
				'HOSTNAME vibedos',
				'IPADDR 10.0.2.15',
				'NETMASK 255.255.255.0',
				'GATEWAY 10.0.2.2',
				'NAMESERVER 10.0.2.3',
				'MTU 1500',
			]),
		},
		{
			path: 'TRUMPWSK.INI',
			data: crlf([
				'[Trumpet Winsock]',
				'ip=10.0.2.15',
				'netmask=255.255.255.0',
				'gateway=10.0.2.2',
				'dns=10.0.2.3',
				'domain=vibeos.local',
				'vector=60',
				'mtu=1500',
				'rwin=8192',
				'mss=1460',
				'slip-enabled=0',
				'ppp-enabled=0',
				'use-bootp=0',
				'demand-load=0',
			]),
		},
		{
			path: 'WATTCP.CFG',
			data: crlf([
				'# Pre-configured WatTCP settings for DOS Lynx / Arachne / Bobcat',
				'my_ip = 10.0.2.15',
				'netmask = 255.255.255.0',
				'gateway = 10.0.2.2',
				'nameserver = 10.0.2.3',
				'domainslist = "vibeos.local"',
			]),
		},
		{
			path: 'PROXY.REG',
			data: crlf([
				'REGEDIT4',
				'',
				'[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings]',
				'"ProxyEnable"=dword:00000001',
				'"ProxyServer"="10.0.2.2:8080"',
				'"ProxyOverride"="<local>"',
			]),
		},
		{
			path: 'NETTEST.BAT',
			data: crlf([
				'@ECHO OFF',
				'ECHO === vibeDOS Network Diagnostics ===',
				'ECHO Guest IP : 10.0.2.15',
				'ECHO Gateway  : 10.0.2.2',
				'ECHO DNS      : 10.0.2.3',
				'ECHO Proxy    : http://10.0.2.2:8080',
				'ECHO.',
				'ECHO If mTCP is installed, try:',
				'ECHO   PING 10.0.2.2',
				'ECHO   HTGET -proxy 10.0.2.2:8080 http://10.0.2.2:8080/',
				'ECHO   HTGET -proxy 10.0.2.2:8080 http://example.com/',
			]),
		},
		{
			path: 'BROWSERS.HTM',
			data: crlf([
				'<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">',
				'<html>',
				'<head>',
				'<title>vibeDOS Browser &amp; Networking Launchpad (D:\\BROWSERS.HTM)</title>',
				'</head>',
				'<body bgcolor="#f4f4f0" text="#111111" link="#0000bb" vlink="#551a8b">',
				'<h1>vibeDOS Networking &amp; Browser Launchpad</h1>',
				'<p><b>Gateway Proxy:</b> <code>10.0.2.2:8080</code> (vibeOS TLS 1.3 Offloading Gateway)<br>',
				'<b>Guest IP:</b> <code>10.0.2.15</code> | <b>Gateway:</b> <code>10.0.2.2</code> | <b>DNS:</b> <code>10.0.2.3</code></p>',
				'<hr>',
				'<h2>1. Proxy Self-Test &amp; Retro Web</h2>',
				'<ul>',
				'<li><a href="http://10.0.2.2:8080/">vibeDOS Gateway Status Page (10.0.2.2:8080)</a></li>',
				'<li><a href="http://example.com/">Example Domain (HTTPS via 10.0.2.2:8080)</a></li>',
				'<li><a href="http://frogfind.com/">FrogFind Retro Search Engine</a></li>',
				'<li><a href="http://68k.news/">68k.news Minimal News</a></li>',
				'<li><a href="http://theoldnet.com/">The Old Net</a></li>',
				'</ul>',
				'<h2>2. Curated Browsers by Windows / DOS Version</h2>',
				'<p>All links below use plain <code>http://</code> so 16-bit and early 32-bit browsers can download them live through the <code>10.0.2.2:8080</code> TLS gateway proxy.</p>',
				'<table border="1" cellpadding="6" cellspacing="0" bgcolor="#ffffff">',
				'<tr bgcolor="#dddddd"><th>OS Target</th><th>Recommended Browser / Tool</th><th>Direct Download / Project Page</th></tr>',
				'<tr><td><b>Windows XP</b></td><td><b>Supermium</b> (Modern Chromium for XP)</td><td><a href="http://github.com/win32ss/supermium/releases">github.com/win32ss/supermium/releases</a></td></tr>',
				'<tr><td><b>Windows XP / 2000</b></td><td><b>Mypal 68</b> (Firefox 68 Quantum fork)</td><td><a href="http://github.com/Feodor2/Mypal68/releases">github.com/Feodor2/Mypal68/releases</a></td></tr>',
				'<tr><td><b>Win 95 / 98 / ME / NT4</b></td><td><b>RetroZilla 2.2</b> (TLS 1.2 + Gecko)</td><td><a href="http://github.com/rn10950/RetroZilla/releases">github.com/rn10950/RetroZilla/releases</a></td></tr>',
				'<tr><td><b>Windows 3.1 / WfW 3.11</b></td><td><b>Opera 3.62</b> (16-bit Win3.1 browser)</td><td><a href="http://winworldpc.com/product/opera/3x">winworldpc.com/product/opera/3x</a></td></tr>',
				'<tr><td><b>Windows 3.1 / WfW 3.11</b></td><td><b>Netscape Navigator 4.08</b> (16-bit)</td><td><a href="http://winworldpc.com/product/netscape-navigator/4x">winworldpc.com/product/netscape-navigator/4x</a></td></tr>',
				'<tr><td><b>DOS (6.22 / FreeDOS)</b></td><td><b>mTCP</b> (DHCP, HTGET, FTP, Telnet, Ping)</td><td><a href="http://www.brutman.com/mTCP/">www.brutman.com/mTCP/</a></td></tr>',
				'<tr><td><b>DOS (6.22 / FreeDOS)</b></td><td><b>Lynx for DOS</b> (Text Web Browser)</td><td><a href="http://invisible-island.net/lynx/">invisible-island.net/lynx/</a></td></tr>',
				'<tr><td><b>DOS / Win 3.1 Driver</b></td><td><b>Crynwr NE2000.COM</b> (ISA 0x300 IRQ 11)</td><td><a href="http://crynwr.com/drivers/">crynwr.com/drivers/</a></td></tr>',
				'<tr><td><b>Win 3.1 TCP/IP Stack</b></td><td><b>Trumpet Winsock 3.0</b></td><td><a href="http://winworldpc.com/product/trumpet-winsock/30">winworldpc.com/product/trumpet-winsock/30</a></td></tr>',
				'</table>',
				'<h2>3. Quick Setup Notes</h2>',
				'<ul>',
				'<li><b>DOS:</b> Run <code>NE2000.COM 0x60 11 0x300</code>, then copy <code>D:\\MTCP.CFG</code> or <code>D:\\WATTCP.CFG</code>.</li>',
				'<li><b>Win 3.1:</b> Copy <code>D:\\TRUMPWSK.INI</code> into your Trumpet Winsock directory, then set browser HTTP proxy to <code>10.0.2.2</code> port <code>8080</code>.</li>',
				'<li><b>Win 95-XP:</b> Double-click <code>D:\\PROXY.REG</code> to configure Internet Explorer proxy automatically.</li>',
				'</ul>',
				'</body>',
				'</html>',
			]),
		},
	];

	return synthesizeVirtualFatDisk(files, {
		mbr: true,
		fatType: 'fat16',
		totalSectors: 5120, // 2.5 MiB (C=20, H=8, S=32)
		partitionStartLba: 32,
		sectorsPerCluster: 1,
		sectorsPerTrack: 32,
		heads: 8,
		rootEntries: 512,
		oemName: 'VIBEOS  ',
		volumeLabel: 'VIBEBOX_ADD',
		volumeSerial: 0x56494245,
		driveNumber: 0x81,
		timestamp: { year: 2026, month: 12, day: 10, hour: 12, minute: 0, second: 0 },
	});
}

/** Synthesizes a FAT disk directly from a parsed VirtualFatManifest. */
export async function synthesizeVirtualFatDiskFromManifest(
	manifest: VirtualFatManifest,
	fetchBytes?: (url: string) => Promise<Uint8Array>
): Promise<Uint8Array> {
	const files: VirtualFatFile[] = [];
	for (const entry of manifest.files) {
		if (typeof entry.text === 'string') {
			files.push({ path: entry.path, data: entry.text });
		} else if (typeof entry.base64 === 'string') {
			files.push({ path: entry.path, data: decodeBase64(entry.base64) });
		} else if (entry.url) {
			if (!fetchBytes) {
				throw new Error(`Manifest entry "${entry.path}" requires fetchBytes callback for ${entry.url}`);
			}
			const data = await fetchBytes(entry.url);
			files.push({ path: entry.path, data });
		} else {
			files.push({ path: entry.path, data: new Uint8Array(0) });
		}
	}
	return synthesizeVirtualFatDisk(files, manifest.options);
}

/** Maps known static extras .img URLs to their compact loose-file manifest URLs. */
export const VIRTUAL_FAT_MANIFEST_FOR_IMG_URL: Readonly<Record<string, string>> = {
	'/vibedos-disks/win101-extras.img': '/vibedos-disks/win101-extras.manifest.json',
};

/**
 * Synthesizes a formatted 1.44 MB blank FAT12 floppy matching `blank_fat12_floppy_1440()`
 * in `rust/crates/vibe-box/src/main.rs`.
 */
export function synthesizeBlankFat12Floppy1440(): Uint8Array {
	const img = new Uint8Array(1_474_560);
	const dv = new DataView(img.buffer);
	img[0] = 0xeb;
	img[1] = 0x3c;
	img[2] = 0x90;
	const oem = 'MSDOS5.0';
	for (let i = 0; i < oem.length; i++) img[3 + i] = oem.charCodeAt(i);
	dv.setUint16(11, 512, true); // bytes/sector
	img[13] = 1; // sectors/cluster
	dv.setUint16(14, 1, true); // reserved sectors
	img[16] = 2; // FAT count
	dv.setUint16(17, 224, true); // root dir entries
	dv.setUint16(19, 2880, true); // total sectors
	img[21] = 0xf0; // 1.44M media descriptor
	dv.setUint16(22, 9, true); // sectors/FAT
	dv.setUint16(24, 18, true); // sectors/track
	dv.setUint16(26, 2, true); // heads
	img[38] = 0x29; // extended boot signature
	dv.setUint32(39, 0x12345678, true);
	const label = 'FLOPPY     ';
	for (let i = 0; i < label.length; i++) img[43 + i] = label.charCodeAt(i);
	const fsType = 'FAT12   ';
	for (let i = 0; i < fsType.length; i++) img[54 + i] = fsType.charCodeAt(i);
	img[510] = 0x55;
	img[511] = 0xaa;
	for (const fatOff of [512, 512 + 9 * 512]) {
		img[fatOff] = 0xf0;
		img[fatOff + 1] = 0xff;
		img[fatOff + 2] = 0xff;
	}
	return img;
}

/**
 * Returns a synthesized disk synchronously if `url` corresponds to an in-memory built-in
 * virtual disk (such as `/vibedos-extras/vibeos-net-tools.img`), or null otherwise.
 */
export function trySynthesizeBuiltinVirtualDisk(url: string | undefined): Uint8Array | null {
	if (!url) return null;
	const clean = url.split('?')[0].toLowerCase();
	if (clean.endsWith('/vibeos-net-tools.img') || clean === 'virtual-fat://net-tools') {
		return synthesizeVibeNetToolsDisk();
	}
	if (clean === 'virtual-fat://blank-1440' || clean.endsWith('/storage.fda')) {
		return synthesizeBlankFat12Floppy1440();
	}
	return null;
}

/**
 * Resolves a static extras .img URL to its compact loose-file manifest URL if one exists,
 * or accepts a direct `.manifest.json` URL.
 */
export function virtualFatManifestUrlFor(url: string | undefined): string | null {
	if (!url) return null;
	const clean = url.split('?')[0];
	if (clean.toLowerCase().endsWith('.manifest.json')) return url;
	return VIRTUAL_FAT_MANIFEST_FOR_IMG_URL[clean] ?? null;
}
