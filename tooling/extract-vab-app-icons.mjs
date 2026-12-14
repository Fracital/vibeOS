#!/usr/bin/env node
// Extracts 1:1 real Windows PE executables + RT_GROUP_ICON .ico blobs from ALL 104
// public/app-bundles/*.vab bundles (both direct EXEs and .vapp.br archives) and converts
// them to 48x48 RGBA PNGs in public/icons/windows-real/apps/ via Python PIL.

import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const BUNDLES_DIR = join(process.cwd(), 'public', 'app-bundles');
const ICO_TMP = '/tmp/recomp-pe/icons';
const OUT_DIR = join(process.cwd(), 'public', 'icons', 'windows-real', 'apps');
mkdirSync(ICO_TMP, { recursive: true });
mkdirSync(OUT_DIR, { recursive: true });

function maybeDecompress(buf) {
	if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return buf;
	if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
		try {
			return gunzipSync(buf);
		} catch {}
	}
	try {
		return brotliDecompressSync(buf);
	} catch {}
	return buf;
}

function extractMainIconIco(pe) {
	if (pe.length < 0x40 || pe[0] !== 0x4d || pe[1] !== 0x5a) return null;
	const peOff = pe.readUInt32LE(0x3c);
	if (peOff + 24 > pe.length || pe.subarray(peOff, peOff + 4).toString('ascii') !== 'PE\0\0') return null;
	const numSec = pe.readUInt16LE(peOff + 6);
	const optSize = pe.readUInt16LE(peOff + 20);
	const optOff = peOff + 24;
	const is64 = pe.readUInt16LE(optOff) === 0x20b;
	const ddOff = optOff + (is64 ? 112 : 96);
	if (ddOff + 24 > pe.length) return null;
	const rsrcRva = pe.readUInt32LE(ddOff + 16);
	const rsrcSize = pe.readUInt32LE(ddOff + 20);
	if (!rsrcRva || !rsrcSize) return null;

	const sections = [];
	let secOff = optOff + optSize;
	for (let i = 0; i < numSec; i++, secOff += 40) {
		if (secOff + 40 > pe.length) break;
		sections.push({
			vAddr: pe.readUInt32LE(secOff + 12),
			span: Math.max(pe.readUInt32LE(secOff + 8), pe.readUInt32LE(secOff + 16)),
			rawPtr: pe.readUInt32LE(secOff + 20),
		});
	}
	const rvaToOff = (rva) => {
		for (const s of sections) {
			if (rva >= s.vAddr && rva < s.vAddr + s.span) {
				const o = s.rawPtr + (rva - s.vAddr);
				if (o < pe.length) return o;
			}
		}
		return -1;
	};
	const rsrcBase = rvaToOff(rsrcRva);
	if (rsrcBase < 0) return null;

	const rtIcons = new Map();
	const rtGroups = [];
	const walk = (dirOff, pathIds) => {
		if (dirOff < 0 || dirOff + 16 > pe.length) return;
		const total = pe.readUInt16LE(dirOff + 12) + pe.readUInt16LE(dirOff + 14);
		let eOff = dirOff + 16;
		for (let i = 0; i < total; i++, eOff += 8) {
			if (eOff + 8 > pe.length) break;
			const nameOrId = pe.readUInt32LE(eOff);
			const dataOrSub = pe.readUInt32LE(eOff + 4);
			const key = (nameOrId & 0x80000000) ? `n_${nameOrId & 0x7fffffff}` : nameOrId;
			if (dataOrSub & 0x80000000) {
				walk(rsrcBase + (dataOrSub & 0x7fffffff), [...pathIds, key]);
			} else {
				const deOff = rsrcBase + dataOrSub;
				if (deOff + 16 > pe.length) continue;
				const dOff = rvaToOff(pe.readUInt32LE(deOff));
				const dSize = pe.readUInt32LE(deOff + 4);
				if (dOff < 0 || dOff + dSize > pe.length) continue;
				const blob = pe.subarray(dOff, dOff + dSize);
				if (pathIds[0] === 3 && typeof pathIds[1] === 'number' && !rtIcons.has(pathIds[1])) {
					rtIcons.set(pathIds[1], blob);
				} else if (pathIds[0] === 14) {
					rtGroups.push(blob);
				}
			}
		}
	};
	walk(rsrcBase, []);
	if (rtGroups.length === 0) return null;

	const g = rtGroups[0];
	if (g.length < 6) return null;
	const count = g.readUInt16LE(4);
	const entries = [];
	for (let i = 0; i < count; i++) {
		const off = 6 + i * 14;
		if (off + 14 > g.length) break;
		const bw = g[off];
		const bh = g[off + 1];
		const colors = g[off + 2];
		const planes = g.readUInt16LE(off + 4) || 1;
		const bpp = g.readUInt16LE(off + 6) || 32;
		const iconId = g.readUInt16LE(off + 12);
		const raw = rtIcons.get(iconId);
		if (!raw) continue;
		entries.push({ bw, bh, colors, planes, bpp, raw });
	}
	if (entries.length === 0) return null;

	const headerSize = 6 + entries.length * 16;
	let totalSize = headerSize;
	for (const e of entries) totalSize += e.raw.length;
	const ico = Buffer.alloc(totalSize);
	ico.writeUInt16LE(0, 0);
	ico.writeUInt16LE(1, 2);
	ico.writeUInt16LE(entries.length, 4);
	let dataOff = headerSize;
	for (let i = 0; i < entries.length; i++) {
		const e = entries[i];
		const eo = 6 + i * 16;
		ico[eo] = e.bw;
		ico[eo + 1] = e.bh;
		ico[eo + 2] = e.colors;
		ico[eo + 3] = 0;
		ico.writeUInt16LE(e.planes, eo + 4);
		ico.writeUInt16LE(e.bpp, eo + 6);
		ico.writeUInt32LE(e.raw.length, eo + 8);
		ico.writeUInt32LE(dataOff, eo + 12);
		e.raw.copy(ico, dataOff);
		dataOff += e.raw.length;
	}
	return ico;
}

const manifest = {};
const files = readdirSync(BUNDLES_DIR).filter((f) => f.endsWith('.vab')).sort();
for (const file of files) {
	const raw = readFileSync(join(BUNDLES_DIR, file));
	if (raw.subarray(0, 4).toString('ascii') !== 'VAB1') continue;
	const hdrLen = raw.readUInt32LE(4);
	const hdr = JSON.parse(raw.subarray(8, 8 + hdrLen).toString('utf8'));
	const ds = 8 + hdrLen;
	const slug = hdr.key.replace(/@.*$/, '');
	if (manifest[slug]) continue;

	let exeBuf = null;
	let exeName = null;

	// 1. Check .manifest.json + .vapp.br
	const me = hdr.entries.find((e) => (e.url || '').includes('.manifest.json'));
	const ve = hdr.entries.find((e) => (e.url || '').includes('.vapp.br'));
	if (me && ve) {
		try {
			const m = JSON.parse(maybeDecompress(raw.subarray(ds + me.offset, ds + me.offset + me.size)).toString('utf8'));
			const vapp = maybeDecompress(raw.subarray(ds + ve.offset, ds + ve.offset + ve.size));
			const ver = Object.values(m.versions || {})[0];
			if (ver && Array.isArray(ver.files)) {
				const ep = (ver.entrypoint || '').toLowerCase();
				const target =
					ver.files.find((f) => (f.relPath || '').toLowerCase() === ep) ||
					ver.files.find((f) => (f.relPath || '').toLowerCase().endsWith('/' + ep) || (f.relPath || '').toLowerCase().endsWith('\\' + ep)) ||
					ver.files.find((f) => (f.relPath || '').toLowerCase().endsWith('.exe'));
				if (target && typeof target.vappOffset === 'number' && target.size > 0) {
					exeBuf = vapp.subarray(target.vappOffset, target.vappOffset + target.size);
					exeName = basename(target.relPath);
				}
			}
		} catch {}
	}

	// 2. Fallback: direct .exe entry
	if (!exeBuf) {
		for (const entry of hdr.entries) {
			const u = entry.url || entry.path || entry.name || '';
			if (!u.toLowerCase().includes('.exe')) continue;
			const dec = maybeDecompress(raw.subarray(ds + entry.offset, ds + entry.offset + entry.size));
			if (dec.length >= 0x40 && dec[0] === 0x4d && dec[1] === 0x5a) {
				exeBuf = dec;
				exeName = basename(u.split('#')[0]).replace(/\.br$/i, '');
				break;
			}
		}
	}

	if (!exeBuf) continue;
	const ico = extractMainIconIco(exeBuf);
	if (!ico) continue;
	const icoPath = join(ICO_TMP, `${slug}.ico`);
	writeFileSync(icoPath, ico);
	manifest[slug] = { bundle: hdr.key, exe: exeName, icoPath, path: `/icons/windows-real/apps/${slug}.png` };
}

// Convert all extracted .ico -> ALL native icon sizes (16, 24, 32, 48) + default best PNG via PIL
const py = `
import json, os
from PIL import Image
m = json.loads(${JSON.stringify(JSON.stringify(manifest))})
ok = {}
TARGET_SIZES = (16, 24, 32, 48)
for slug, info in m.items():
    try:
        im = Image.open(info['icoPath'])
        avail = sorted(getattr(im, 'info', {}).get('sizes', set()))
        saved_sizes = {}
        for sz in TARGET_SIZES:
            # Pick exact native size from ICO if present, else closest larger size
            if (sz, sz) in avail:
                im.size = (sz, sz)
                sub = im.copy().convert('RGBA')
            else:
                larger = [s for s in avail if s[0] >= sz]
                pick = larger[0] if larger else (avail[-1] if avail else None)
                if pick:
                    im.size = pick
                sub = im.copy().convert('RGBA')
                if sub.width != sz or sub.height != sz:
                    sub = sub.resize((sz, sz), Image.Resampling.LANCZOS)
            out_sz = os.path.join(${JSON.stringify(OUT_DIR)}, f"{slug}-{sz}.png")
            sub.save(out_sz, 'PNG')
            saved_sizes[str(sz)] = f"/icons/windows-real/apps/{slug}-{sz}.png"
        # Also write default <slug>.png at 48x48 (or native 48/32)
        im_best = Image.open(os.path.join(${JSON.stringify(OUT_DIR)}, f"{slug}-48.png"))
        im_best.save(os.path.join(${JSON.stringify(OUT_DIR)}, f"{slug}.png"), 'PNG')
        ok[slug] = {
            'bundle': info['bundle'],
            'exe': info['exe'],
            'nativeSizes': [f"{w}x{h}" for (w, h) in avail],
            'path': info['path'],
            'sizes': saved_sizes,
        }
    except Exception:
        pass
with open(os.path.join(${JSON.stringify(OUT_DIR)}, 'manifest.json'), 'w') as f:
    json.dump(ok, f, indent=2)
total_pngs = len(ok) * (len(TARGET_SIZES) + 1)
print(f"Extracted {len(ok)} apps x {len(TARGET_SIZES)+1} sizes = {total_pngs} real 1:1 PE app PNGs into public/icons/windows-real/apps/")
for k in sorted(ok):
    if any(x in k for x in ('notepadpp','dev-cpp','idafree','winrar','everything','pinball','sol','winmine','freecell','mspaint','wordpad','regedit','taskmgr','calc')):
        print(f"  {k:24s} native={','.join(ok[k]['nativeSizes'][:6])}")
`;
const out = execFileSync('python3', ['-c', py], { encoding: 'utf8' });
console.log(out.trim());
