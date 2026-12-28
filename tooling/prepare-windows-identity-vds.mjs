#!/usr/bin/env -S node --experimental-transform-types
// Stages a self-contained Windows identity/theme/shortcuts/bloat-cleanup executable (w19c_apply)
// into a VDS1 snapshot's IDE dirty-sector overlay by overwriting an unused non-resident
// carrier file on C:\ (leaving NTFS metadata untouched and never modifying base .vpack disks).
//
// Usage:
//   node --experimental-transform-types tooling/prepare-windows-identity-vds.mjs <tiny7|tiny81|tiny10|tiny11> [--out PATH]

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync, closeSync } from 'node:fs';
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

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { CatalogExtentBlockDevice } = await import('../src/dos/catalogExtentBlockDevice.ts');
const ntfs = await import('../src/dos/ntfsExtentMap.ts');

const TARGETS = {
	tiny7: {
		vext: 'win7',
		arch: 'x86',
		carrier: '\\ProgramData\\Microsoft\\Windows NT\\MSScan\\WelcomeScan.jpg',
		wallpaper: join(root, 'public/icons/windows-real/wallpapers/win7-img0.jpg'),
		statePrefix: 'tiny7-',
	},
	tiny81: {
		vext: 'win81',
		arch: 'x64',
		carrier: '\\Windows\\System32\\CompatTel\\hwcompat64.txt',
		wallpaper: join(root, 'public/icons/windows-real/wallpapers/win81-img0.jpg'),
		statePrefix: 'tiny81-',
	},
	tiny10: {
		vext: 'win10',
		arch: 'x86',
		carrier: '\\ProgramData\\SoftwareDistribution\\DataStore\\Logs\\edbtmp.log',
		wallpaper: join(root, 'public/icons/windows-real/wallpapers/win10-img0.jpg'),
		statePrefix: 'tiny10-',
	},
	tiny11: {
		vext: 'win11',
		arch: 'x64',
		carrier: '\\Windows\\System32\\Narrator.exe',
		wallpaper: join(root, 'public/icons/windows-real/wallpapers/win11-img0.jpg'),
		statePrefix: 'tiny11-',
	},
};

const argv = process.argv.slice(2);
const preset = argv.find((a) => !a.startsWith('-'));
const outIdx = argv.indexOf('--out');
const customOut = outIdx >= 0 ? argv[outIdx + 1] : null;
if (!preset || !TARGETS[preset]) {
	console.error('Usage: prepare-windows-identity-vds.mjs <tiny7|tiny81|tiny10|tiny11> [--out PATH]');
	process.exit(1);
}
const cfg = TARGETS[preset];

// 1. Prepare avatar variants, app .ico icons, and resized wallpaper in /tmp/w21c-assets
const assetsDir = '/tmp/w21c-assets';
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
im.save(os.path.join(out, 'avatar.png'))
for sz in (32, 40, 48, 192, 200):
    im.resize((sz, sz), Image.LANCZOS).save(os.path.join(out, f'avatar-{sz}.png'))
# 24-bit BMP on clean warm background matching Claude avatar
bg = Image.new('RGB', (128, 128), (217, 119, 87))
im128 = im.resize((128, 128), Image.LANCZOS)
bg.paste(im128, mask=im128.split()[3])
bg.save(os.path.join(out, 'avatar.bmp'), format='BMP')

for ico_name, png_path in json.loads(icons_json).items():
    ico_im = Image.open(png_path).convert('RGBA')
    ico_im.save(os.path.join(out, ico_name), format='ICO', sizes=[(16, 16), (32, 32), (48, 48)])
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
	...Object.keys(iconSources).map((name) => [name, readFileSync(join(assetsDir, name))]),
];

if (cfg.wallpaper) {
	const wpOut = join(assetsDir, `${preset}-wallpaper.jpg`);
	execFileSync('python3', [
		'-c',
		`
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
im.thumbnail((1280, 800), Image.LANCZOS)
im.save(sys.argv[2], format='JPEG', quality=88, optimize=True)
`,
		cfg.wallpaper,
		wpOut,
	]);
	entries.push(['wallpaper.jpg', readFileSync(wpOut)]);
}

// 2. Compile w19c_apply.c fresh (always rebuild so edits take effect)
const exePath = `/tmp/w21c_apply_${cfg.arch}.exe`;
const cc = cfg.arch === 'x64' ? 'x86_64-w64-mingw32-gcc' : 'i686-w64-mingw32-gcc';
execFileSync(cc, [
	'-O2', '-s', '-Wall', '-Wextra', '-mwindows', '-static-libgcc',
	join(root, 'tooling/w19c_apply.c'), '-o', exePath,
	'-lnetapi32', '-ladvapi32', '-lshell32', '-luser32', '-lole32', '-luuid',
]);
const exeBytes = readFileSync(exePath);

// 3. Locate carrier file LBAs on the NTFS volume
const cacheDir = join(os.homedir(), '.cache/vibeos-vpack');
const cachePath = (url) => join(cacheDir, url.replace(/^https?:\/\//, '').replace(/[^A-Za-z0-9._-]+/g, '_'));
const baseUrl = `https://pages.eli.gift/vibedos/catalogs/extents/${cfg.vext}.vext.br`;
const rawBr = readFileSync(cachePath(baseUrl));
const raw = rawBr[0] === 0x56 ? rawBr : zlib.brotliDecompressSync(rawBr);
const dev = CatalogExtentBlockDevice.fromExtentMapBytes(new Uint8Array(raw), { readOnly: true });
const missingPacks = new Set();
const readSectors = (lba, count) => {
	for (const id of dev.collectMissingPackIdsForRange(lba, count)) {
		const packUrl = new URL(dev.packUrls[id], baseUrl).href;
		const ppath = cachePath(packUrl);
		if (existsSync(ppath)) {
			const pb = readFileSync(ppath);
			dev.setPackData(id, packUrl.endsWith('.br') ? new Uint8Array(zlib.brotliDecompressSync(pb)) : new Uint8Array(pb), false);
		} else {
			missingPacks.add(packUrl);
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
if (!vol) {
	const missingList = [...missingPacks].slice(0, 10).join(', ');
	throw new Error(`No Windows NTFS volume found for ${cfg.vext}${missingList ? ` (missing packs: ${missingList})` : ''}`);
}

const carrier = ntfs.ntfsLookup(vol, cfg.carrier);
if (!carrier) throw new Error(`Carrier file not found: ${cfg.carrier}`);

// 4. Build padded self-extracting bundle matching carrier.size exactly
const parts = [exeBytes];
const payloadOffset = exeBytes.length;
const hdr = Buffer.alloc(12);
hdr.write('W19CPAYL', 0, 'ascii');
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
if (body.length + 16 > carrier.size) {
	throw new Error(`Payload (${body.length + 16}) exceeds carrier ${cfg.carrier} (${carrier.size})`);
}
const bundle = Buffer.alloc(carrier.size);
body.copy(bundle, 0);
bundle.writeBigUInt64LE(BigInt(payloadOffset), carrier.size - 16);
bundle.write('W19CEND!', carrier.size - 8, 'ascii');
console.log(`[${preset}] carrier=${cfg.carrier} (${carrier.size} B), bundle used=${body.length + 16} B`);

// Map bundle bytes to 512-byte sectors
const injectedSectors = new Map();
for (let off = 0; off < bundle.length; off += 512) {
	const lba = ntfs.ntfsFileOffsetToLba(vol, carrier, off);
	if (lba < 0) throw new Error(`No LBA for offset ${off} of ${cfg.carrier}`);
	const sec = Buffer.alloc(512);
	bundle.copy(sec, 0, off, Math.min(off + 512, bundle.length));
	injectedSectors.set(lba, sec.toString('base64'));
}
console.log(`[${preset}] mapped ${injectedSectors.size} sectors for carrier`);

// 5. Patch VDS1 snapshot's ide.drives[0].deviceDirtySectors
const statesDir = join(os.homedir(), '.cache/vibebox/states');
const candidates = readdirSync(statesDir)
	.filter((f) => f.startsWith(cfg.statePrefix) && f.endsWith('.vds'))
	.sort((a, b) => statSync(join(statesDir, b)).mtimeMs - statSync(join(statesDir, a)).mtimeMs);
const vdsName = candidates[0];
if (!vdsName) throw new Error(`Cached .vds not found for prefix ${cfg.statePrefix} in ${statesDir}`);
const vdsPath = join(statesDir, vdsName);
const vdsSize = statSync(vdsPath).size;
const fd = openSync(vdsPath, 'r');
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
for (const s of drive0.deviceDirtySectors) {
	byLba.set(s.lba, s);
}
for (const [lba, dataB64] of injectedSectors) {
	byLba.set(lba, { lba, dataB64 });
}
drive0.deviceDirtySectors = [...byLba.values()];

const newMetaBuf = Buffer.from(JSON.stringify(meta), 'utf8');
const newHdr = Buffer.alloc(12);
vdsHdr.copy(newHdr, 0, 0, 8);
newHdr.writeUInt32LE(newMetaBuf.length, 8);

const snapshotsDir = join(os.homedir(), '.cache/vibebox/snapshots');
mkdirSync(snapshotsDir, { recursive: true });
const outPath = customOut ? resolve(customOut) : join(snapshotsDir, `w21c-staged-${preset}.vds`);
writeFileSync(outPath, Buffer.concat([newHdr, newMetaBuf, tailBuf]));
console.log(`[${preset}] source=${vdsName} -> staged VDS1 ${outPath} (${((12 + newMetaBuf.length + tailLen) / 1e6).toFixed(1)} MB)`);
