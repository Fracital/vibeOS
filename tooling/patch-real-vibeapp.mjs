#!/usr/bin/env node
// Compiles tooling/vibeapp_real.c into a compact 3584-byte Win32 GUI PE32
// launcher (pure in-guest CreateProcessA, zero CPUID 0x40000099, zero MessageBoxA)
// and replaces any placeholder or legacy host-bounce vibeapp.exe in-place
// inside a VDS1 snapshot (.vds or .vds.br), updating deviceDirtySectors,
// NTFS MFT / FAT directory sizes, and any RAM-cached copies.
//
// Usage:
//   node tooling/patch-real-vibeapp.mjs <input.vds|input.vds.br> [--out <path>] [--audit-only] [--quality <1-11>]

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC_C = resolve(__dirname, 'vibeapp_real.c');
const LD_SCRIPT = resolve(__dirname, 'vibeapp_real.ld');
const CACHE_TMP_DIR = '/home/dev/.cache/vibebox/snapshots/ephemeral';

const SUITE_NEEDLES = [
	Buffer.from('vibeOS Application Suite', 'latin1'),
	Buffer.from('vibeOS Suite Application', 'latin1'),
	Buffer.from('minecraft-launcher\0', 'latin1'),
	Buffer.from('Vsupermium\0supermium_classic\0', 'latin1'),
	Buffer.from([0xb8, 0x99, 0x00, 0x00, 0x40, 0x0f, 0xa2]),
];

const VIBE_CFG_MAGIC = Buffer.from('VIBE\0\0\0\0', 'ascii');
let cachedBaseVibeapp = null;

export function compileRealVibeapp() {
	mkdirSync(CACHE_TMP_DIR, { recursive: true });
	const tmpExe = resolve(CACHE_TMP_DIR, `vibeapp_real_${process.pid}.exe`);
	try {
		execFileSync(
			'i686-w64-mingw32-gcc',
			[
				'-Oz',
				'-fomit-frame-pointer',
				'-fno-asynchronous-unwind-tables',
				'-fno-unwind-tables',
				'-fno-ident',
				'-mwindows',
				'-nostdlib',
				'-e', '_vibeapp_entry@0',
				'-s',
				'-Wl,--major-subsystem-version,3,--minor-subsystem-version,10,--major-os-version,1,--minor-os-version,0',
				'-Wl,--file-alignment=512',
				'-Wl,--section-alignment=4096',
				'-T', LD_SCRIPT,
				SRC_C,
				'-o', tmpExe,
				'-lkernel32',
			],
			{ stdio: 'pipe' }
		);
		const raw = readFileSync(tmpExe);
		if (raw.length > 3584) {
			throw new Error(`Compiled vibeapp_real.exe is ${raw.length} bytes (must be <= 3584 for in-place replacement without FCB resize)`);
		}
		// Mark .idata section writable (IMAGE_SCN_MEM_WRITE = 0x80000000) so PE loaders from Win95 through Win11 can patch IAT in-place.
		const exe = Buffer.alloc(3584);
		raw.copy(exe, 0);
		const eLfanew = exe.readUInt32LE(0x3c);
		const numSections = exe.readUInt16LE(eLfanew + 6);
		const optHdrSize = exe.readUInt16LE(eLfanew + 20);
		const secTable = eLfanew + 24 + optHdrSize;
		for (let i = 0; i < numSections; i++) {
			const off = secTable + i * 40;
			const name = exe.subarray(off, off + 8).toString('ascii').replace(/\0+$/, '');
			if (name === '.idata') {
				const ch = exe.readUInt32LE(off + 36);
				exe.writeUInt32LE((ch | 0x80000000) >>> 0, off + 36);
			}
		}
		return { exe, rawSize: raw.length };
	} finally {
		if (existsSync(tmpExe)) {
			try { unlinkSync(tmpExe); } catch {}
		}
	}
}

export function buildRealVibeappForId(appId = '') {
	const id = String(appId || '').trim();
	if (id.length > 122) {
		throw new Error(`Invalid appId for vibeapp_real.exe (max 122 chars): ${JSON.stringify(appId)}`);
	}
	if (!cachedBaseVibeapp) {
		const { exe, rawSize } = compileRealVibeapp();
		const cfgOff = exe.indexOf(VIBE_CFG_MAGIC);
		if (cfgOff === -1 || exe.indexOf(VIBE_CFG_MAGIC, cfgOff + 4) !== -1) {
			throw new Error('Could not locate unique VIBE config block in compiled vibeapp_real.exe');
		}
		cachedBaseVibeapp = { exe, rawSize, cfgOff };
	}
	const out = Buffer.from(cachedBaseVibeapp.exe);
	out.fill(0, cachedBaseVibeapp.cfgOff + 4, cachedBaseVibeapp.cfgOff + 128);
	if (id.length > 0) {
		out.write(id, cachedBaseVibeapp.cfgOff + 4, 'ascii');
	}
	return out;
}

function patchNtfsMftVibeappSize(buf, newSize) {
	const u16Name = Buffer.from('vibeapp.exe', 'utf16le');
	let patched = 0;
	let pos = 0;
	while ((pos = buf.indexOf(u16Name, pos)) !== -1) {
		// Walk back to the enclosing 1024-byte "FILE" MFT record header
		let recStart = -1;
		for (let probe = pos; probe >= Math.max(0, pos - 768); probe--) {
			if (
				buf[probe] === 0x46 && // 'F'
				buf[probe + 1] === 0x49 && // 'I'
				buf[probe + 2] === 0x4c && // 'L'
				buf[probe + 3] === 0x45 && // 'E'
				probe + 1024 <= buf.length
			) {
				recStart = probe;
				break;
			}
		}
		if (recStart !== -1) {
			let off = recStart + buf.readUInt16LE(recStart + 20);
			const end = recStart + 1024;
			while (off + 64 <= end) {
				const type = buf.readUInt32LE(off);
				if (type === 0xffffffff || type === 0) break;
				const len = buf.readUInt32LE(off + 4);
				const nonRes = buf[off + 8];
				if (type === 0x80 && nonRes === 1) {
					const allocSize = Number(buf.readBigUInt64LE(off + 40));
					const realSize = Number(buf.readBigUInt64LE(off + 48));
					if (allocSize >= newSize && realSize !== newSize && realSize <= allocSize) {
						buf.writeBigUInt64LE(BigInt(newSize), off + 48);
						buf.writeBigUInt64LE(BigInt(newSize), off + 56);
						patched++;
					}
				}
				if (len === 0) break;
				off += len;
			}
		}
		pos += u16Name.length;
	}
	return patched;
}

function patchFatVibeappSize(buf, newSize) {
	const fat83 = Buffer.from('VIBEAPP EXE', 'ascii');
	let patched = 0;
	let pos = 0;
	while ((pos = buf.indexOf(fat83, pos)) !== -1) {
		if (pos + 32 <= buf.length) {
			const curSize = buf.readUInt32LE(pos + 28);
			if (curSize > 0 && curSize <= 65536 && curSize !== newSize) {
				buf.writeUInt32LE(newSize, pos + 28);
				patched++;
			}
		}
		pos += fat83.length;
	}
	return patched;
}

function countSuiteStrings(buf) {
	let total = 0;
	for (const needle of SUITE_NEEDLES) {
		let idx = 0;
		while ((idx = buf.indexOf(needle, idx)) !== -1) {
			total++;
			idx += needle.length;
		}
	}
	return total;
}

function patchSnapshot(inputPath, opts) {
	const rawFile = readFileSync(inputPath);
	const isBr = inputPath.endsWith('.br');
	const raw = isBr ? zlib.brotliDecompressSync(rawFile) : rawFile;
	if (raw.subarray(0, 4).toString('ascii') !== 'VDS1') {
		throw new Error(`Not a VDS1 snapshot: ${inputPath}`);
	}
	const metaLen = raw.readUInt32LE(8);
	const meta = JSON.parse(raw.subarray(12, 12 + metaLen).toString('utf8'));
	const payload = Buffer.from(raw.subarray(12 + metaLen));

	const sectors = meta.ide?.drives?.[0]?.deviceDirtySectors;
	if (!Array.isArray(sectors)) {
		console.log(`${inputPath}: no ide.drives[0].deviceDirtySectors`);
		return { patched: false };
	}

	const dirty = new Map();
	for (const s of sectors) {
		dirty.set(s.lba, Buffer.from(s.dataB64, 'base64'));
	}

	// Find every placeholder/legacy PE32 vibeapp.exe on disk (ignore Win16 NE binaries)
	const placeholderStarts = new Set();
	for (const [lba, sec] of dirty) {
		const hit = SUITE_NEEDLES.some((n) => sec.includes(n));
		if (!hit) continue;
		// Walk backward up to 16 sectors to locate PE32 MZ header
		let mzLba = -1;
		for (let probe = lba; probe >= lba - 16; probe--) {
			const pb = dirty.get(probe);
			if (pb && pb[0] === 0x4d && pb[1] === 0x5a) {
				const lfanew = pb.readUInt32LE(0x3c);
				if (lfanew >= 0x40 && lfanew + 4 <= 512 && pb[lfanew] === 0x50 && pb[lfanew + 1] === 0x45 && pb[lfanew + 2] === 0 && pb[lfanew + 3] === 0) {
					mzLba = probe;
					break;
				}
			}
		}
		if (mzLba !== -1) {
			// Skip already-upgraded vibeapp_real.exe binaries containing a VIBE config block (e.g. game-minecraft-launcher)
			const pb5 = dirty.get(mzLba + 5);
			const isUpgradedVibe = pb5 && pb5.includes(Buffer.from('VIBE', 'ascii'));
			if (!isUpgradedVibe) {
				placeholderStarts.add(mzLba);
			}
		}
	}

	const ramSuiteBefore = countSuiteStrings(payload);
	if (opts.auditOnly) {
		console.log(
			`[AUDIT] ${inputPath}: diskPlaceholders=${placeholderStarts.size} (lbas=${[...placeholderStarts].join(',') || 'none'}) ramSuiteHits=${ramSuiteBefore}`
		);
		return { patched: false, diskPlaceholders: placeholderStarts.size, ramSuiteBefore };
	}

	if (placeholderStarts.size === 0 && ramSuiteBefore === 0) {
		console.log(`[SKIP] ${inputPath}: already clean (0 placeholder vibeapp.exe, 0 RAM suite strings)`);
		return { patched: false };
	}

	const { exe, rawSize } = compileRealVibeapp();
	const oldHeaders = [];

	// 1. Replace placeholder vibeapp.exe sectors on disk (7 sectors = 3584 bytes, exact in-place match)
	let diskReplaced = 0;
	for (const startLba of placeholderStarts) {
		const oldSec0 = dirty.get(startLba);
		if (oldSec0) oldHeaders.push(Buffer.from(oldSec0.subarray(0, 256)));
		for (let i = 0; i < 7; i++) {
			const sec = Buffer.alloc(512);
			exe.copy(sec, 0, i * 512, (i + 1) * 512);
			dirty.set(startLba + i, sec);
		}
		diskReplaced++;
	}

	// 2. Update NTFS MFT and FAT directory file sizes for vibeapp.exe on disk
	let mftDiskPatched = 0;
	let fatDiskPatched = 0;
	const u16Name = Buffer.from('vibeapp.exe', 'utf16le');
	for (const [lba, sec] of dirty) {
		if (sec[0] === 0x46 && sec[1] === 0x49 && sec[2] === 0x4c && sec[3] === 0x45) {
			const next = dirty.get(lba + 1);
			if (next) {
				const rec = Buffer.concat([sec, next]);
				if (rec.includes(u16Name)) {
					const n = patchNtfsMftVibeappSize(rec, rawSize);
					if (n > 0) {
						dirty.set(lba, Buffer.from(rec.subarray(0, 512)));
						dirty.set(lba + 1, Buffer.from(rec.subarray(512, 1024)));
						mftDiskPatched += n;
					}
				}
			}
		}
		fatDiskPatched += patchFatVibeappSize(sec, rawSize);
	}

	// 3. Update RAM-cached MFT/FAT entries and RAM-cached vibeapp.exe pages in VDS1 payload
	const mftRamPatched = patchNtfsMftVibeappSize(payload, rawSize);
	const fatRamPatched = patchFatVibeappSize(payload, rawSize);

	let ramPagesReplaced = 0;
	const replacedOffsets = new Set();
	for (const needle of SUITE_NEEDLES) {
		let idx = 0;
		while ((idx = payload.indexOf(needle, idx)) !== -1) {
			// Walk back within 4096 bytes to find the MZ header of the cached PE image
			let mzOff = -1;
			for (let probe = idx; probe >= Math.max(0, idx - 3584); probe--) {
				if (
					payload[probe] === 0x4d &&
					payload[probe + 1] === 0x5a &&
					probe + 0x40 <= payload.length &&
					payload.readUInt32LE(probe + 0x3c) < 512 &&
					probe + payload.readUInt32LE(probe + 0x3c) + 2 <= payload.length &&
					payload[probe + payload.readUInt32LE(probe + 0x3c)] === 0x50 &&
					payload[probe + payload.readUInt32LE(probe + 0x3c) + 1] === 0x45
				) {
					mzOff = probe;
					break;
				}
			}
			if (mzOff !== -1 && mzOff + 3584 <= payload.length && !replacedOffsets.has(mzOff)) {
				exe.copy(payload, mzOff, 0, 3584);
				replacedOffsets.add(mzOff);
				ramPagesReplaced++;
			}
			idx += needle.length;
		}
	}
	for (const hdr of oldHeaders) {
		let idx = 0;
		while ((idx = payload.indexOf(hdr, idx)) !== -1) {
			if (idx + 3584 <= payload.length && !replacedOffsets.has(idx)) {
				exe.copy(payload, idx, 0, 3584);
				replacedOffsets.add(idx);
				ramPagesReplaced++;
			}
			idx += 256;
		}
	}

	const ramSuiteAfter = countSuiteStrings(payload);
	let diskSuiteAfter = 0;
	for (const [, sec] of dirty) diskSuiteAfter += countSuiteStrings(sec);

	// 4. Rebuild VDS1 buffer and write output
	meta.ide.drives[0].deviceDirtySectors = [...dirty.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([lba, sec]) => ({ lba, dataB64: sec.toString('base64') }));

	const metaBuf = Buffer.from(JSON.stringify(meta), 'utf8');
	const header = Buffer.alloc(12);
	header.write('VDS1', 0, 4, 'ascii');
	header.writeUInt32LE(1, 4);
	header.writeUInt32LE(metaBuf.length, 8);
	const outVds = Buffer.concat([header, metaBuf, payload]);

	const outPath = opts.out || inputPath;
	const outIsBr = outPath.endsWith('.br');
	const outBytes = outIsBr
		? zlib.brotliCompressSync(outVds, {
			params: { [zlib.constants.BROTLI_PARAM_QUALITY]: opts.quality },
		})
		: outVds;

	writeFileSync(outPath, outBytes);
	console.log(
		`[PATCHED] ${outPath}: exeSize=${rawSize} diskReplaced=${diskReplaced} mftDisk=${mftDiskPatched} mftRam=${mftRamPatched} fatDisk=${fatDiskPatched} fatRam=${fatRamPatched} ramPages=${ramPagesReplaced} remainingSuiteDisk=${diskSuiteAfter} remainingSuiteRam=${ramSuiteAfter} outBytes=${outBytes.length}`
	);
	return { patched: true, diskReplaced, ramPagesReplaced, diskSuiteAfter, ramSuiteAfter };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2);
	let inputPath = '';
	let out = '';
	let auditOnly = false;
	let quality = 6;
	for (let i = 0; i < args.length; i++) {
		if (args[i] === '--out' && args[i + 1]) {
			out = resolve(args[++i]);
		} else if (args[i] === '--audit-only') {
			auditOnly = true;
		} else if (args[i] === '--quality' && args[i + 1]) {
			quality = Number(args[++i]);
		} else if (!args[i].startsWith('-')) {
			inputPath = resolve(args[i]);
		}
	}
	if (!inputPath) {
		console.error('Usage: node tooling/patch-real-vibeapp.mjs <input.vds|input.vds.br> [--out <path>] [--audit-only] [--quality <1-11>]');
		process.exit(1);
	}
	patchSnapshot(inputPath, { out, auditOnly, quality });
}
