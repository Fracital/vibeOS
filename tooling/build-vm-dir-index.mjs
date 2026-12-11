#!/usr/bin/env node
// Builds public/catalogs/vm-dir-index.json.br: a compact pre-baked directory
// tree index for all cataloged Windows/DOS editions and local preset disk
// images so /mnt/vm/<vmId>/... directory browsing and stat() are <1 ms with
// zero .vpack.br or disk chunk network fetches.
//
// Usage:
//   node tooling/build-vm-dir-index.mjs [--out public/catalogs/vm-dir-index.json.br] [--no-network]

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
	const idx = args.indexOf(flag);
	if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
	return fallback;
};
const NO_NETWORK = args.includes('--no-network');
const OUT_PATH = path.resolve(ROOT, getArg('--out', 'public/catalogs/vm-dir-index.json.br'));
const CATALOG_INDEX_PATH = path.join(ROOT, 'public/catalogs/index.json.br');
const PE_STUBS_PATH = path.join(ROOT, 'public/catalogs/pe-stubs.json.br');
const V86_IMAGES_DIR = path.join(ROOT, 'scripts/v86/images');

const SCHEMA_VERSION = 1;

// Map VM preset IDs and common short aliases to canonical OS keys in `oses`.
const VM_ID_ALIASES = {
	'vibedos-win101': 'win101',
	'windows1': 'win101',
	'vibedos-win203': 'win2',
	'vibedos-win20': 'win2',
	'win203': 'win2',
	'win20': 'win2',
	'windows2': 'win2',
	'vibedos-win30': 'win30',
	'windows30': 'win30',
	'vibedos-win31': 'win31',
	'windows31': 'win31',
	'vibedos-winnt31': 'winnt31',
	'windowsnt3': 'winnt31',
	'vibedos-winnt35': 'winnt351',
	'vibedos-winnt351': 'winnt351',
	'winnt35': 'winnt351',
	'windowsnt35': 'winnt351',
	'vibedos-winnt4': 'winnt4',
	'windowsnt4': 'winnt4',
	'vibedos-win95': 'win95',
	'windows95': 'win95',
	'vibedos-win98': 'win98',
	'windows98': 'win98',
	'vibedos-winme': 'winme',
	'windows-me': 'winme',
	'vibedos-win2k': 'win2k',
	'vibedos-win2k-smp': 'win2k',
	'win2k-smp': 'win2k',
	'windows2000': 'win2k',
	'vibedos-winxp': 'winxp',
	'windowsxp': 'winxp',
	'sandboxp': 'winxp',
	'vibedos-tiny7': 'win7',
	'tiny7': 'win7',
	'vibedos-tiny81': 'win81',
	'tiny81': 'win81',
	'vibedos-tiny10': 'win10',
	'tiny10': 'win10',
	'vibedos-tiny11': 'win11',
	'tiny11': 'win11',
	'vibedos-msdos622': 'msdos',
	'msdos622': 'msdos',
	'vibedos-msdos': 'msdos4',
	'vibedos-drdos': 'drdos9',
	'drdos': 'drdos9',
	'vibedos-freedos': 'freedos',
	'vibedos-kolibri': 'kolibri',
};

// Local FAT12 preset floppy images under scripts/v86/images/.
const LOCAL_FAT12_IMAGES = [
	{ osId: 'win101', osName: 'Windows 1.01', file: 'windows101.img' },
	{ osId: 'msdos4', osName: 'MS-DOS 4.01', file: 'msdos4.img' },
	{ osId: 'freedos', osName: 'FreeDOS 7.22', file: 'freedos722.img' },
	{ osId: 'kolibri', osName: 'KolibriOS', file: 'kolibri.img' },
];

// ---------------------------------------------------------------------------
// Directory tree builder (normalized lowercase parent keys, case-preserving names)
// ---------------------------------------------------------------------------

function normalizeSlashParts(rawPath) {
	const cleaned = String(rawPath || '')
		.replace(/\\/g, '/')
		.replace(/^[A-Za-z]:/, '');
	const parts = cleaned.split('/');
	const out = [];
	for (const part of parts) {
		if (!part || part === '.') continue;
		if (part === '..') out.pop();
		else out.push(part);
	}
	return out;
}

function createTreeBuilder(osName, fsType) {
	// Map<lowerDirKey, Map<lowerName, [name, size, isDir, mtimeSec?]>>
	const dirMap = new Map();
	dirMap.set('', new Map());

	const ensureDirPath = (parts, mtimeSec = 0) => {
		let curKey = '';
		for (const seg of parts) {
			const parentMap = dirMap.get(curKey);
			const lowerSeg = seg.toLowerCase();
			if (!parentMap.has(lowerSeg)) {
				const tuple = mtimeSec > 0 ? [seg, 0, 1, Math.trunc(mtimeSec)] : [seg, 0, 1];
				parentMap.set(lowerSeg, tuple);
			}
			curKey = curKey ? `${curKey}/${lowerSeg}` : lowerSeg;
			if (!dirMap.has(curKey)) {
				dirMap.set(curKey, new Map());
			}
		}
		return curKey;
	};

	const addDir = (relPath, mtimeSec = 0) => {
		const parts = normalizeSlashParts(relPath);
		if (parts.length === 0) return;
		ensureDirPath(parts, mtimeSec);
	};

	const addFile = (relPath, size = 0, mtimeSec = 0) => {
		const parts = normalizeSlashParts(relPath);
		if (parts.length === 0) return;
		const fileName = parts[parts.length - 1];
		const parentParts = parts.slice(0, -1);
		const parentKey = ensureDirPath(parentParts);
		const parentMap = dirMap.get(parentKey);
		const lowerName = fileName.toLowerCase();
		const existing = parentMap.get(lowerName);
		// Do not overwrite an existing directory entry with a file of the same name.
		if (existing && existing[2] === 1) return;
		const cleanSize = Math.max(0, Math.trunc(Number(size) || 0));
		const cleanMtime = Math.max(0, Math.trunc(Number(mtimeSec) || 0));
		const tuple = cleanMtime > 0 ? [fileName, cleanSize, 0, cleanMtime] : [fileName, cleanSize, 0];
		parentMap.set(lowerName, tuple);
	};

	const finalize = () => {
		const sortedKeys = [...dirMap.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
		const dirs = {};
		let fileCount = 0;
		for (const key of sortedKeys) {
			const entries = [...dirMap.get(key).values()];
			// Sort directories first, then files, alphabetically (case-insensitive).
			entries.sort((a, b) => {
				if (a[2] !== b[2]) return b[2] - a[2];
				const la = a[0].toLowerCase();
				const lb = b[0].toLowerCase();
				return la < lb ? -1 : la > lb ? 1 : 0;
			});
			for (const entry of entries) {
				if (entry[2] === 0) fileCount++;
			}
			dirs[key] = entries;
		}
		// Exclude root ("") from dirCount so dirCount matches subdirectories.
		const dirCount = Math.max(0, sortedKeys.length - 1);
		const result = { osName, dirCount, fileCount, dirs };
		if (fsType) result.fsType = fsType;
		return result;
	};

	return { addDir, addFile, finalize };
}

// ---------------------------------------------------------------------------
// Local FAT12 image extractor (for floppy presets in scripts/v86/images/)
// ---------------------------------------------------------------------------

function fatAscii(buf, start, len) {
	let out = '';
	for (let i = 0; i < len; i++) {
		const b = buf[start + i];
		if (b === 0) break;
		out += String.fromCharCode(b);
	}
	return out.trim();
}

function decodeDosDateTimeSec(date, time) {
	if (!date) return 0;
	const year = ((date >>> 9) & 0x7f) + 1980;
	const month = Math.max(1, (date >>> 5) & 0x0f) - 1;
	const day = Math.max(1, date & 0x1f);
	const hour = (time >>> 11) & 0x1f;
	const min = (time >>> 5) & 0x3f;
	const sec = (time & 0x1f) * 2;
	return Math.floor(Date.UTC(year, month, day, hour, min, sec) / 1000);
}

function decodeShortName(buf, off) {
	const base = fatAscii(buf, off, 8);
	const ext = fatAscii(buf, off + 8, 3);
	const ntFlags = buf[off + 12];
	const baseOut = (ntFlags & 0x08) !== 0 ? base.toLowerCase() : base;
	const extOut = (ntFlags & 0x10) !== 0 ? ext.toLowerCase() : ext;
	return extOut ? `${baseOut}.${extOut}` : baseOut;
}

function shortNameChecksum(buf, off) {
	let sum = 0;
	for (let i = 0; i < 11; i++) {
		sum = (((sum & 1) << 7) + (sum >>> 1) + buf[off + i]) & 0xff;
	}
	return sum;
}

function decodeLfnSegment(buf, off) {
	const positions = [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30];
	let out = '';
	for (const pos of positions) {
		const code = buf.readUInt16LE(off + pos);
		if (code === 0x0000 || code === 0xffff) break;
		out += String.fromCharCode(code);
	}
	return out;
}

function extractFat12Image(imgPath, osName) {
	const buf = fs.readFileSync(imgPath);
	if (buf.length < 512 || buf[510] !== 0x55 || buf[511] !== 0xaa) {
		return null;
	}
	const bytesPerSector = buf.readUInt16LE(11);
	const sectorsPerCluster = buf[13];
	const reservedSectors = buf.readUInt16LE(14);
	const numFats = buf[16];
	const rootEntryCount = buf.readUInt16LE(17);
	const totalSectors = buf.readUInt16LE(19) || buf.readUInt32LE(32);
	const fatSize = buf.readUInt16LE(22);
	if (
		![512, 1024, 2048, 4096].includes(bytesPerSector) ||
		sectorsPerCluster === 0 ||
		reservedSectors === 0 ||
		numFats === 0 ||
		rootEntryCount === 0 ||
		totalSectors === 0 ||
		fatSize === 0
	) {
		return null;
	}

	const rootDirSectors = Math.ceil((rootEntryCount * 32) / bytesPerSector);
	const firstDataSector = reservedSectors + numFats * fatSize + rootDirSectors;
	const dataSectors = totalSectors - firstDataSector;
	const clusterCount = Math.floor(dataSectors / sectorsPerCluster);
	if (clusterCount <= 0 || clusterCount >= 4085) return null;

	const bytesPerCluster = bytesPerSector * sectorsPerCluster;
	const fatOffset = reservedSectors * bytesPerSector;
	const fatBytes = fatSize * bytesPerSector;
	const fat = buf.subarray(fatOffset, fatOffset + fatBytes);
	const rootDirOffset = (reservedSectors + numFats * fatSize) * bytesPerSector;
	const rootDirBytes = rootDirSectors * bytesPerSector;
	const dataOffset = firstDataSector * bytesPerSector;

	const readFat12 = (cluster) => {
		const byteOff = Math.floor((cluster * 3) / 2);
		if (byteOff + 1 >= fat.length) return 0x0fff;
		const pair = fat[byteOff] | (fat[byteOff + 1] << 8);
		return (cluster & 1) === 0 ? pair & 0x0fff : (pair >>> 4) & 0x0fff;
	};

	const readClusterChain = (startCluster) => {
		const chunks = [];
		let cluster = startCluster;
		const seen = new Set();
		while (cluster >= 2 && cluster < 0x0ff8 && !seen.has(cluster)) {
			seen.add(cluster);
			const off = dataOffset + (cluster - 2) * bytesPerCluster;
			if (off >= buf.length) break;
			chunks.push(buf.subarray(off, Math.min(buf.length, off + bytesPerCluster)));
			cluster = readFat12(cluster);
		}
		return Buffer.concat(chunks);
	};

	const builder = createTreeBuilder(osName, 'fat12');
	const visitedDirClusters = new Set();

	const walkDir = (dirBuf, prefix) => {
		let lfnParts = [];
		for (let off = 0; off + 32 <= dirBuf.length; off += 32) {
			const first = dirBuf[off];
			if (first === 0x00) break;
			if (first === 0xe5) {
				lfnParts = [];
				continue;
			}
			const attr = dirBuf[off + 11];
			if ((attr & 0x0f) === 0x0f) {
				lfnParts.push({
					seq: first & 0x1f,
					text: decodeLfnSegment(dirBuf, off),
					checksum: dirBuf[off + 13],
				});
				continue;
			}
			if ((attr & 0x08) !== 0) {
				lfnParts = [];
				continue;
			}
			let name = decodeShortName(dirBuf, off);
			if (lfnParts.length > 0) {
				const csum = shortNameChecksum(dirBuf, off);
				if (lfnParts.every((p) => p.checksum === csum)) {
					lfnParts.sort((a, b) => a.seq - b.seq);
					const joined = lfnParts.map((p) => p.text).join('').trim();
					if (joined) name = joined;
				}
			}
			lfnParts = [];
			if (!name || name === '.' || name === '..') continue;

			const firstCluster = dirBuf.readUInt16LE(off + 26);
			const size = dirBuf.readUInt32LE(off + 28);
			const mtime = dirBuf.readUInt16LE(off + 22);
			const mdate = dirBuf.readUInt16LE(off + 24);
			const mtimeSec = decodeDosDateTimeSec(mdate, mtime);
			const childPath = prefix ? `${prefix}/${name}` : name;

			if ((attr & 0x10) !== 0) {
				builder.addDir(childPath, mtimeSec);
				if (firstCluster >= 2 && !visitedDirClusters.has(firstCluster)) {
					visitedDirClusters.add(firstCluster);
					walkDir(readClusterChain(firstCluster), childPath);
				}
			} else {
				builder.addFile(childPath, size, mtimeSec);
			}
		}
	};

	walkDir(buf.subarray(rootDirOffset, rootDirOffset + rootDirBytes), '');
	return builder.finalize();
}

// ---------------------------------------------------------------------------
// Main build pipeline
// ---------------------------------------------------------------------------

async function fetchBrotliJson(url) {
	const res = await fetch(url);
	if (!res.ok) {
		throw new Error(`HTTP ${res.status} fetching ${url}`);
	}
	const buf = Buffer.from(await res.arrayBuffer());
	const raw = url.endsWith('.br') ? zlib.brotliDecompressSync(buf) : buf;
	return JSON.parse(raw.toString('utf8'));
}

async function main() {
	const osBuilders = new Map();

	const getOrCreateBuilder = (osId, osName, fsType) => {
		let b = osBuilders.get(osId);
		if (!b) {
			b = createTreeBuilder(osName, fsType);
			osBuilders.set(osId, b);
		}
		return b;
	};

	// 1. Load catalog index and fetch each edition's fs-tree.json.br.
	if (fs.existsSync(CATALOG_INDEX_PATH)) {
		const catalogIdx = JSON.parse(
			zlib.brotliDecompressSync(fs.readFileSync(CATALOG_INDEX_PATH)).toString('utf8'),
		);
		const editions = catalogIdx.editions || {};
		const entries = Object.entries(editions);
		if (!NO_NETWORK) {
			console.log(`[build-vm-dir-index] Fetching fs-tree.json.br for ${entries.length} cataloged editions...`);
			await Promise.all(
				entries.map(async ([osId, ed]) => {
					const url = ed.fsTreeBrUrl || ed.fsTreeUrl;
					if (!url) return;
					try {
						const tree = await fetchBrotliJson(url);
						const fsType = ed.family === 'dos' || ed.family === 'win16' || ed.family === 'win9x' ? 'fat32' : 'ntfs';
						const builder = getOrCreateBuilder(osId, ed.osName || tree.osName || osId, fsType);
						for (const d of tree.dirs || []) {
							builder.addDir(d);
						}
						for (const f of tree.files || []) {
							if (Array.isArray(f)) {
								builder.addFile(f[0], f[1] || 0, f[2] || 0);
							} else if (typeof f === 'string') {
								builder.addFile(f, 0, 0);
							}
						}
						console.log(
							`  + ${osId.padEnd(10)} (${ed.osName || osId}): ${(tree.dirs || []).length} dirs, ${(tree.files || []).length} files`,
						);
					} catch (err) {
						console.warn(`  ! ${osId}: failed to fetch ${url}: ${err.message}`);
					}
				}),
			);
		}
	}

	// 2. Merge PE stub entries from public/catalogs/pe-stubs.json.br so every
	// stubbed PE binary is guaranteed to exist in the directory index too.
	if (fs.existsSync(PE_STUBS_PATH)) {
		const stubDoc = JSON.parse(
			zlib.brotliDecompressSync(fs.readFileSync(PE_STUBS_PATH)).toString('utf8'),
		);
		let mergedStubs = 0;
		for (const stub of stubDoc.stubs || []) {
			if (!stub.osId || stub.osId === 'local' || stub.osId === 'synthetic') continue;
			if (!stub.path) continue;
			const builder = getOrCreateBuilder(stub.osId, stub.osId);
			builder.addFile(stub.path, stub.fileSize || 0, stub.timeDateStamp || 0);
			mergedStubs++;
		}
		console.log(`[build-vm-dir-index] Merged ${mergedStubs} PE stub paths from pe-stubs.json.br`);
	}

	// 3. Extract directory trees from local preset FAT12 floppy images.
	for (const img of LOCAL_FAT12_IMAGES) {
		const fullPath = path.join(V86_IMAGES_DIR, img.file);
		if (!fs.existsSync(fullPath)) continue;
		const tree = extractFat12Image(fullPath, img.osName);
		if (!tree) {
			console.warn(`  ! ${img.osId}: could not parse FAT12 image ${img.file}`);
			continue;
		}
		osBuilders.set(img.osId, { finalize: () => tree });
		console.log(
			`  + ${img.osId.padEnd(10)} (${img.osName}, local ${img.file}): ${tree.dirCount} dirs, ${tree.fileCount} files`,
		);
	}

	// 4. Finalize document and compress with Brotli quality 11.
	const oses = {};
	let totalDirs = 0;
	let totalFiles = 0;
	const sortedOsIds = [...osBuilders.keys()].sort();
	for (const osId of sortedOsIds) {
		const finalized = osBuilders.get(osId).finalize();
		oses[osId] = finalized;
		totalDirs += finalized.dirCount;
		totalFiles += finalized.fileCount;
	}

	// Filter aliases to only point at OS keys present in `oses`.
	const aliases = {};
	for (const [alias, target] of Object.entries(VM_ID_ALIASES)) {
		if (oses[target]) {
			aliases[alias] = target;
		}
	}

	const doc = {
		schemaVersion: SCHEMA_VERSION,
		generatedAt: new Date().toISOString(),
		osCount: sortedOsIds.length,
		totalDirs,
		totalFiles,
		aliases,
		oses,
	};

	const rawJson = Buffer.from(JSON.stringify(doc), 'utf8');
	const compressed = zlib.brotliCompressSync(rawJson, {
		params: {
			[zlib.constants.BROTLI_PARAM_QUALITY]: 11,
			[zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
		},
	});

	fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
	fs.writeFileSync(OUT_PATH, compressed);

	console.log(
		`[build-vm-dir-index] Wrote ${path.relative(ROOT, OUT_PATH)}: ` +
			`${doc.osCount} OSes (${Object.keys(aliases).length} aliases), ` +
			`${totalDirs} dirs, ${totalFiles} files, ` +
			`raw ${(rawJson.length / 1024).toFixed(1)} KiB -> br ${(compressed.length / 1024).toFixed(1)} KiB ` +
			`(${((compressed.length / rawJson.length) * 100).toFixed(1)}%)`,
	);
}

main().catch((err) => {
	console.error('[build-vm-dir-index] Fatal:', err);
	process.exit(1);
});
