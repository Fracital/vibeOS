#!/usr/bin/env node
// Prebakes downsampled thumbnails for Windows wallpapers and multi-res OS icons
// under public/icons/windows-real/ into public/icons/windows-real/thumbnails/
// along with a manifest.json index.
//
// Usage: node tooling/prebake-os-thumbnails.mjs

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_ROOT = path.join(ROOT, 'public/icons/windows-real');
const THUMB_ROOT = path.join(SOURCE_ROOT, 'thumbnails');
const MANIFEST_PATH = path.join(THUMB_ROOT, 'manifest.json');
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;

const SKIP_DIRS = new Set(['thumbnails', 'wallpapers', 'banners', 'win7-aero']);
const PIXEL_ART_DIRS = new Set(['win31', 'win95', 'win98', 'winme', 'winnt4', 'win2k']);

const PYTHON_WORKER = `
import json
import os
import sys
from PIL import Image, ImageOps

payload = json.loads(sys.stdin.read())
source_root = payload["sourceRoot"]
thumb_root = payload["thumbRoot"]
skip_dirs = set(payload["skipDirs"])
pixel_art_dirs = set(payload["pixelArtDirs"])

os.makedirs(thumb_root, exist_ok=True)

entries = {}
wallpaper_count = 0
icon_count = 0
total_bytes = 0

def to_posix(p):
    return p.replace(os.sep, "/")

# 1. Wallpapers -> 256x144 JPEG (quality 88)
wallpapers_dir = os.path.join(source_root, "wallpapers")
if os.path.isdir(wallpapers_dir):
    for name in sorted(os.listdir(wallpapers_dir)):
        low = name.lower()
        if not low.endswith((".jpg", ".jpeg", ".png")):
            continue
        src_path = os.path.join(wallpapers_dir, name)
        if not os.path.isfile(src_path):
            continue
        stem = os.path.splitext(name)[0]
        rel_src = f"wallpapers/{name}"
        out_name = f"{stem}-256.jpg"
        out_path = os.path.join(thumb_root, out_name)

        src_bytes = os.path.getsize(src_path)
        with Image.open(src_path) as im:
            src_w, src_h = im.size
            rgb = im.convert("RGB")
            thumb = ImageOps.fit(rgb, (256, 144), method=Image.Resampling.LANCZOS)
            thumb.save(out_path, format="JPEG", quality=88, optimize=True, progressive=True)

        out_bytes = os.path.getsize(out_path)
        total_bytes += out_bytes
        wallpaper_count += 1
        entries[rel_src] = {
            "source": f"/icons/windows-real/{rel_src}",
            "kind": "wallpaper",
            "sourceWidth": src_w,
            "sourceHeight": src_h,
            "sourceBytes": src_bytes,
            "thumbnails": {
                "256x144": {
                    "path": f"/icons/windows-real/thumbnails/{out_name}",
                    "width": 256,
                    "height": 144,
                    "bytes": out_bytes,
                    "format": "jpeg",
                    "resampling": "lanczos",
                }
            },
        }

# 2. Multi-res icons -> missing 16x16 and 32x32 PNGs
for dirpath, dirnames, filenames in sorted(os.walk(source_root)):
    rel_dir = to_posix(os.path.relpath(dirpath, source_root))
    if rel_dir == ".":
        dirnames[:] = sorted(d for d in dirnames if d not in skip_dirs)
        continue
    top_dir = rel_dir.split("/")[0]
    if top_dir in skip_dirs:
        dirnames[:] = []
        continue
    dirnames.sort()

    pngs = sorted(f for f in filenames if f.lower().endswith(".png"))
    if not pngs:
        continue

    # Group files by icon base name (strip trailing -16, -32, -48)
    groups = {}
    for fname in pngs:
        stem = fname[:-4]
        base = stem
        for suffix in ("-16", "-32", "-48"):
            if stem.endswith(suffix):
                base = stem[: -len(suffix)]
                break
        fpath = os.path.join(dirpath, fname)
        with Image.open(fpath) as im:
            w, h = im.size
        groups.setdefault(base, []).append((fname, fpath, w, h))

    is_pixel_art = top_dir in pixel_art_dirs

    for base in sorted(groups):
        items = groups[base]
        square_items = [it for it in items if it[2] == it[3]]
        if not square_items:
            continue
        present_sizes = {it[2] for it in square_items}
        # Pick the highest-resolution square source to downsample cleanly
        best = max(square_items, key=lambda it: it[2])
        best_fname, best_fpath, src_w, src_h = best

        needed = [sz for sz in (16, 32) if sz not in present_sizes and src_w > sz]
        if not needed:
            continue

        rel_src = f"{rel_dir}/{best_fname}"
        src_bytes = os.path.getsize(best_fpath)
        out_dir = os.path.join(thumb_root, rel_dir)
        os.makedirs(out_dir, exist_ok=True)

        thumbs = {}
        with Image.open(best_fpath) as im:
            rgba = im.convert("RGBA")
            for sz in needed:
                use_box = is_pixel_art and (src_w % sz == 0)
                resample = Image.Resampling.BOX if use_box else Image.Resampling.LANCZOS
                resample_name = "box" if use_box else "lanczos"
                resized = rgba.resize((sz, sz), resample=resample)
                out_name = f"{base}-{sz}.png"
                out_path = os.path.join(out_dir, out_name)
                resized.save(out_path, format="PNG", optimize=True, compress_level=9)
                out_bytes = os.path.getsize(out_path)
                total_bytes += out_bytes
                icon_count += 1
                thumbs[f"{sz}x{sz}"] = {
                    "path": f"/icons/windows-real/thumbnails/{rel_dir}/{out_name}",
                    "width": sz,
                    "height": sz,
                    "bytes": out_bytes,
                    "format": "png",
                    "resampling": resample_name,
                }

        entries[rel_src] = {
            "source": f"/icons/windows-real/{rel_src}",
            "kind": "icon",
            "sourceWidth": src_w,
            "sourceHeight": src_h,
            "sourceBytes": src_bytes,
            "thumbnails": thumbs,
        }

manifest = {
    "version": 1,
    "root": "/icons/windows-real/thumbnails",
    "count": wallpaper_count + icon_count,
    "wallpaperCount": wallpaper_count,
    "iconCount": icon_count,
    "totalBytes": total_bytes,
    "entries": entries,
}
print(json.dumps(manifest))
`;

function main() {
	if (!fs.existsSync(SOURCE_ROOT)) {
		throw new Error(`Source directory not found: ${SOURCE_ROOT}`);
	}

	// Clean previous output so stale thumbnails do not linger
	if (fs.existsSync(THUMB_ROOT)) {
		fs.rmSync(THUMB_ROOT, { recursive: true, force: true });
	}
	fs.mkdirSync(THUMB_ROOT, { recursive: true });

	const raw = execFileSync('python3', ['-c', PYTHON_WORKER], {
		input: JSON.stringify({
			sourceRoot: SOURCE_ROOT,
			thumbRoot: THUMB_ROOT,
			skipDirs: [...SKIP_DIRS],
			pixelArtDirs: [...PIXEL_ART_DIRS],
		}),
		encoding: 'utf8',
		maxBuffer: 16 * 1024 * 1024,
	});

	const manifest = JSON.parse(raw);
	const manifestJson = JSON.stringify(manifest, null, 2) + '\n';
	fs.writeFileSync(MANIFEST_PATH, manifestJson, 'utf8');

	const manifestBytes = Buffer.byteLength(manifestJson, 'utf8');
	const grandTotalBytes = manifest.totalBytes + manifestBytes;

	if (grandTotalBytes > MAX_TOTAL_BYTES) {
		throw new Error(
			`Prebaked thumbnails exceed 2 MiB budget: ${grandTotalBytes} bytes (limit ${MAX_TOTAL_BYTES})`,
		);
	}

	console.log(
		`Prebaked ${manifest.count} thumbnails (${manifest.wallpaperCount} wallpapers, ${manifest.iconCount} icons) into ${path.relative(ROOT, THUMB_ROOT)}`,
	);
	console.log(
		`Thumbnail bytes: ${manifest.totalBytes} B (${(manifest.totalBytes / 1024).toFixed(1)} KiB), manifest: ${manifestBytes} B, total: ${grandTotalBytes} B (${(grandTotalBytes / 1024).toFixed(1)} KiB)`,
	);
}

main();
