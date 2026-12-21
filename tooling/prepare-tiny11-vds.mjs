#!/usr/bin/env -S node --experimental-transform-types
// Stages w19a_tiny11_apply.exe + Claude avatar + vibeOS icons into a tiny11 VDS1 snapshot's
// IDE dirty-sector overlay by overwriting two non-cached files:
//   - \Windows\Media\Ring10.wav (701 KB, not in RAM page cache) -> full apply exe + payload
//   - \Windows\winhlp32.exe (12 KB, not in RAM page cache) -> tiny launcher stub that copies
//     Ring10.wav to C:\Users\Public\w21d.exe and runs it.
// Leaves NTFS metadata and base .vpack disks untouched.
//
// Usage:
//   node --experimental-transform-types tooling/prepare-tiny11-vds.mjs <in.vds> <out.vds>

import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const inPath = process.argv[2];
const outPath = process.argv[3];
if (!inPath || !outPath) {
	console.error('Usage: prepare-tiny11-vds.mjs <in.vds> <out.vds>');
	process.exit(1);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { CatalogExtentBlockDevice } = await import('../src/dos/catalogExtentBlockDevice.ts');
const ntfs = await import('../src/dos/ntfsExtentMap.ts');

const payloadCarrierPath = '\\Windows\\System32\\Narrator.exe';

// 1. Prepare Claude avatar variants + Electron .ico icons in /tmp/w21d-assets
const assetsDir = '/tmp/w21d-assets';
mkdirSync(assetsDir, { recursive: true });
const avatarSrc = join(root, 'public/electron-apps/claude/avatar.png');
const iconSources = {
	'claude.ico':      join(root, 'public/electron-apps/claude/icon.png'),
	'antigravity.ico': join(root, 'public/electron-apps/antigravity/icon.png'),
	'vscode.ico':      join(root, 'public/electron-apps/vscode/icon.png'),
	'cursor.ico':      join(root, 'public/electron-apps/cursor/icon.png'),
	'opencode.ico':    join(root, 'public/electron-apps/opencode/icon.png'),
	'vesktop.ico':     join(root, 'public/electron-apps/vesktop/icon.png'),
	'prism.ico':       join(root, 'public/icons/minecraft-1.12.2.png'),
};

execFileSync('python3', [
	'-c',
	`
import json, os, sys
from PIL import Image
src, out, icons_json = sys.argv[1], sys.argv[2], sys.argv[3]
im = Image.open(src).convert('RGBA')
im.save(os.path.join(out, 'avatar.png'), optimize=True)
for sz in (32, 40, 48, 192, 200):
    im.resize((sz, sz), Image.LANCZOS).save(os.path.join(out, f'avatar-{sz}.png'), optimize=True)
bg = Image.new('RGB', (96, 96), (217, 119, 87))
im96 = im.resize((96, 96), Image.LANCZOS)
bg.paste(im96, mask=im96.split()[3])
bg.save(os.path.join(out, 'avatar.bmp'), format='BMP')
for name, path in json.loads(icons_json).items():
    if os.path.exists(path):
        ic = Image.open(path).convert('RGBA')
        ic.save(os.path.join(out, name), format='ICO', sizes=[(16, 16), (32, 32), (48, 48)])
`,
	avatarSrc,
	assetsDir,
	JSON.stringify(iconSources),
]);

const entries = [
	['avatar.bmp', readFileSync(join(assetsDir, 'avatar.bmp'))],
	['avatar.png', readFileSync(join(assetsDir, 'avatar.png'))],
	['avatar-32.png', readFileSync(join(assetsDir, 'avatar-32.png'))],
	['avatar-40.png', readFileSync(join(assetsDir, 'avatar-40.png'))],
	['avatar-48.png', readFileSync(join(assetsDir, 'avatar-48.png'))],
	['avatar-192.png', readFileSync(join(assetsDir, 'avatar-192.png'))],
	['avatar-200.png', readFileSync(join(assetsDir, 'avatar-200.png'))],
];
for (const name of Object.keys(iconSources)) {
	const p = join(assetsDir, name);
	if (existsSync(p)) entries.push([name, readFileSync(p)]);
}

// 2. Compile w19a_tiny11_apply.c as x64 Windows executable
const exePath = join(assetsDir, 'w19a_tiny11_apply.exe');
execFileSync('x86_64-w64-mingw32-gcc', [
	'-Os', '-s', '-Wall', '-Wextra', '-mwindows', '-static-libgcc',
	join(root, 'tooling/w19a_tiny11_apply.c'), '-o', exePath,
	'-lnetapi32', '-ladvapi32', '-lshell32', '-luser32', '-lole32', '-luuid',
]);
const exeBytes = readFileSync(exePath);

// 3. Locate carrier file LBAs on the win11 NTFS volume
const cacheDir = join(os.homedir(), '.cache/vibeos-vpack');
const cachePath = (url) => join(cacheDir, url.replace(/^https?:\/\//, '').replace(/[^A-Za-z0-9._-]+/g, '_'));
const baseUrl = 'https://pages.eli.gift/vibedos/catalogs/extents/win11.vext.br';
const rawBr = readFileSync(cachePath(baseUrl));
const raw = rawBr[0] === 0x56 ? rawBr : zlib.brotliDecompressSync(rawBr);
const dev = CatalogExtentBlockDevice.fromExtentMapBytes(new Uint8Array(raw), { readOnly: true });
const readSectors = (lba, count) => {
	for (const id of dev.collectMissingPackIdsForRange(lba, count)) {
		const packUrl = new URL(dev.packUrls[id], baseUrl).href;
		const ppath = cachePath(packUrl);
		if (existsSync(ppath)) {
			const pb = readFileSync(ppath);
			dev.setPackData(id, packUrl.endsWith('.br') ? new Uint8Array(zlib.brotliDecompressSync(pb)) : new Uint8Array(pb), false);
		}
	}
	const out = new Uint8Array(count * 512);
	dev.readSectorsInto(lba, count, out, 0);
	return out;
};

let vol = null;
for (const lba of ntfs.findNtfsPartitions(readSectors)) {
	const v = ntfs.readNtfsVolume(readSectors, lba);
	if (ntfs.ntfsLookup(v, '\\Windows\\System32\\config\\SYSTEM')) {
		vol = v;
		break;
	}
}
if (!vol) throw new Error('No Windows NTFS volume found for win11');

const payloadCarrier = ntfs.ntfsLookup(vol, payloadCarrierPath);
if (!payloadCarrier) throw new Error(`Carrier file not found: ${payloadCarrierPath}`);

// 4. Build padded self-extracting bundle matching payloadCarrier.size
const parts = [exeBytes];
const payloadOffset = exeBytes.length;
const hdr = Buffer.alloc(12);
hdr.write('W19APAYL', 0, 'ascii');
hdr.writeUInt32LE(entries.length, 8);
parts.push(hdr);
for (const [name, data] of entries) {
	const nb = Buffer.from(name, 'utf8');
	const eh = Buffer.alloc(8);
	eh.writeUInt32LE(nb.length, 0);
	eh.writeUInt32LE(data.length, 4);
	parts.push(eh, nb, data);
}
const body = Buffer.concat(parts);
if (body.length + 16 > payloadCarrier.size) {
	throw new Error(`Payload (${body.length + 16}) exceeds carrier ${payloadCarrierPath} (${payloadCarrier.size})`);
}
const bundle = Buffer.alloc(payloadCarrier.size);
body.copy(bundle, 0);
bundle.writeBigUInt64LE(BigInt(payloadOffset), payloadCarrier.size - 16);
bundle.write('W19AEND!', payloadCarrier.size - 8, 'ascii');

console.log(`[tiny11] payloadCarrier=${payloadCarrierPath} (${payloadCarrier.size} B), exe=${exeBytes.length} B, bundle=${body.length + 16} B`);

const injectedSectors = new Map();
const mapFile = (carrier, buf, label) => {
	for (let off = 0; off < buf.length; off += 512) {
		const lba = ntfs.ntfsFileOffsetToLba(vol, carrier, off);
		if (lba < 0) throw new Error(`No LBA for offset ${off} of ${label}`);
		const sec = Buffer.alloc(512);
		buf.copy(sec, 0, off, Math.min(off + 512, buf.length));
		injectedSectors.set(lba, sec.toString('base64'));
	}
};
mapFile(payloadCarrier, bundle, payloadCarrierPath);
console.log(`[tiny11] mapped ${injectedSectors.size} sectors`);

// 5. Patch VDS1 snapshot's ide.drives[0].deviceDirtySectors
const vdsSize = statSync(inPath).size;
const fd = openSync(inPath, 'r');
const vdsHdr = Buffer.alloc(12);
readSync(fd, vdsHdr, 0, 12, 0);
if (vdsHdr.toString('ascii', 0, 4) !== 'VDS1') throw new Error('Not a VDS1 file');
const metaLen = vdsHdr.readUInt32LE(8);
const metaBuf = Buffer.alloc(metaLen);
readSync(fd, metaBuf, 0, metaLen, 12);
const tailLen = vdsSize - (12 + metaLen);
const tailBuf = Buffer.alloc(tailLen);
readSync(fd, tailBuf, 0, tailLen, 12 + metaLen);
closeSync(fd);

const meta = JSON.parse(metaBuf.toString('utf8'));
const drive0 = meta.ide?.drives?.[0];
if (!drive0) throw new Error('No ide.drives[0] in VDS1 metadata');
if (!Array.isArray(drive0.deviceDirtySectors)) drive0.deviceDirtySectors = [];

const byLba = new Map();
for (const s of drive0.deviceDirtySectors) byLba.set(s.lba, s);
for (const [lba, dataB64] of injectedSectors) byLba.set(lba, { lba, dataB64 });
drive0.deviceDirtySectors = [...byLba.values()];

const newMetaBuf = Buffer.from(JSON.stringify(meta), 'utf8');
const newHdr = Buffer.alloc(12);
vdsHdr.copy(newHdr, 0, 0, 8);
newHdr.writeUInt32LE(newMetaBuf.length, 8);

writeFileSync(outPath, Buffer.concat([newHdr, newMetaBuf, tailBuf]));
rmSync(assetsDir, { recursive: true, force: true });
console.log(`[tiny11] wrote staged VDS1 -> ${outPath} (${((12 + newMetaBuf.length + tailLen) / 1e6).toFixed(1)} MB)`);
