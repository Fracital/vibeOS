#!/usr/bin/env node
// Builds, for every vibeBox preset that resumes from a saved state, the files that let the
// file manager show the VM's disk as the guest left it without decoding the state:
//
//   public/vibedos-states/sidecars/<state>.dirs.br    every directory of the boot volume as
//                                                     the guest sees it: [name, size, isDir,
//                                                     mtime seconds] per entry
//   public/vibedos-states/sidecars/<state>.icons.br   the icon of every .exe, .scr and .cpl,
//                                                     one PNG per distinct RT_ICON image
//   public/vibedos-states/sidecars/<state>.ovl.br     the sectors the guest wrote (device
//                                                     dirty, IDE and AHCI copy-on-write)
//   public/vibedos-states/sidecars/index.json         state URL -> byte length, SHA-256 and
//                                                     the files above
//
// The disk is read as the VM reads it: the base image (extent catalog packs from
// ~/.cache/vibeos-vpack, fetched when missing) with the guest's sectors from the state laid
// over it. src/dom/vmSnapshotOverlay.ts uses a sidecar only when the state's byte length
// matches, so a state rebuilt without rerunning this tool falls back to decoding the state.
//
// Usage:
//   node tooling/build-vm-state-sidecars.mjs [--only winxp,tiny7] [--cache-dir DIR]

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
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
const args = process.argv.slice(2);
const option = (flag, fallback) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback);
const cacheDir = option('--cache-dir', join(os.homedir(), '.cache/vibeos-vpack'));
const only = option('--only', '')
	.split(',')
	.map((s) => s.trim())
	.filter(Boolean);
const outDir = join(root, 'public/vibedos-states/sidecars');
mkdirSync(outDir, { recursive: true });
mkdirSync(cacheDir, { recursive: true });

const { vibeBoxStore } = await import('../src/dom/vibebox/model.ts');
const { primaryVmVolume, openVmVolumeFromDevice, isVextUrl } = await import('../src/dom/vmDiskMount.ts');
const { OverlayBlockDevice, sectorsForDrive } = await import('../src/dom/vmSnapshotOverlay.ts');
const { CatalogExtentBlockDevice } = await import('../src/dos/catalogExtentBlockDevice.ts');
const { MemoryBlockDevice } = await import('../src/storage/fs/blockDevice.ts');
const { readExeIconImage } = await import('../src/dom/vmExeIcons.ts');
const { iconImageToPng } = await import('../src/dos/hostPoolPeIcon.ts');

const cachePath = (url) => join(cacheDir, url.replace(/^https?:\/\//, '').replace(/[^A-Za-z0-9._-]+/g, '_'));
const absUrl = (url) => (url.startsWith('/') ? `https://pages.eli.gift${url}` : url);

async function fetchCached(url) {
	if (url.startsWith('/')) {
		const local = join(root, 'public', url);
		if (existsSync(local)) return new Uint8Array(readFileSync(local));
	}
	const full = absUrl(url);
	const path = cachePath(full);
	if (existsSync(path)) return new Uint8Array(readFileSync(path));
	const res = await fetch(full);
	if (!res.ok) throw new Error(`HTTP ${res.status} ${full}`);
	const bytes = new Uint8Array(await res.arrayBuffer());
	writeFileSync(path, bytes);
	return bytes;
}

const brotli = (bytes) =>
	zlib.brotliCompressSync(bytes, {
		params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 24 },
	});

// an extent catalog read through node's native Brotli, keeping at most 48 decoded packs
async function extentDevice(url) {
	let raw = await fetchCached(url);
	if (!(raw[0] === 0x56 && raw[1] === 0x45 && raw[2] === 0x58 && raw[3] === 0x54)) raw = new Uint8Array(zlib.brotliDecompressSync(raw));
	const dev = CatalogExtentBlockDevice.fromExtentMapBytes(raw, { readOnly: true });
	const loaded = [];
	return {
		get size() {
			return dev.sizeBytes;
		},
		sectorSize: dev.sectorSize,
		async read(offset, length) {
			if (length <= 0 || offset >= dev.sizeBytes) return new Uint8Array(0);
			const len = Math.min(length, dev.sizeBytes - offset);
			const sec = dev.sectorSize;
			const lba = Math.floor(offset / sec);
			const count = Math.ceil((offset + len) / sec) - lba;
			for (const id of dev.collectMissingPackIdsForRange(lba, count)) {
				const packUrl = new URL(dev.packUrls[id], absUrl(url)).href;
				const bytes = await fetchCached(packUrl);
				dev.setPackData(id, packUrl.endsWith('.br') ? new Uint8Array(zlib.brotliDecompressSync(bytes)) : bytes, false);
				loaded.push(id);
				while (loaded.length > 48) dev.packs[loaded.shift()] = null;
			}
			const out = new Uint8Array(count * sec);
			dev.readSectorsInto(lba, count, out, 0);
			return out.subarray(offset - lba * sec, offset - lba * sec + len);
		},
	};
}

async function slotDevice(slot) {
	if (slot.url && isVextUrl(slot.url)) return extentDevice(slot.url);
	const url = slot.url ?? `/scripts/v86/images/${slot.image || slot.label}`;
	return new MemoryBlockDevice(await fetchCached(url));
}

async function walk(fs) {
	const dirs = {};
	const files = [];
	const visit = async (path, depth) => {
		let list;
		if (fs.readdirStat) {
			list = await fs.readdirStat(path);
		} else {
			list = [];
			for (const name of await fs.readdir(path)) {
				if (!name || name === '.' || name === '..') continue;
				const child = path === '/' ? `/${name}` : `${path}/${name}`;
				try {
					list.push({ name, ...(await fs.stat(child)) });
				} catch {
					list.push({ name, isFile: true, isDirectory: false, size: 0, mtimeMs: 0 });
				}
			}
		}
		list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		dirs[path] = list.map((e) => [e.name, e.isDirectory ? 0 : e.size, e.isDirectory ? 1 : 0, Math.floor((e.mtimeMs || 0) / 1000)]);
		for (const e of list) {
			const child = path === '/' ? `/${e.name}` : `${path}/${e.name}`;
			if (e.isDirectory && depth < 48) await visit(child, depth + 1).catch(() => {});
			else if (!e.isDirectory && e.size > 0 && /\.(exe|scr|cpl)$/i.test(e.name)) files.push({ path: child, size: e.size });
		}
	};
	await visit('/', 0);
	return { dirs, files };
}

const contentKey = (b) => createHash('sha1').update(b).digest('hex');

async function buildIcons(fs, files) {
	const icons = {};
	const pngs = [];
	const byImage = new Map();
	let none = 0;
	for (const f of files) {
		const source = {
			size: f.size,
			readRange: fs.readRange
				? (offset, length) => fs.readRange(f.path, offset, length)
				: async (offset, length) => (await fs.readFile(f.path)).slice(offset, offset + length),
		};
		let png = null;
		try {
			const img = await readExeIconImage(source);
			if (img) {
				const key = contentKey(img.bytes);
				if (byImage.has(key)) {
					icons[f.path.toLowerCase()] = byImage.get(key);
					continue;
				}
				png = img.kind === 'png' ? img.bytes : iconImageToPng(img.kind, img.bytes);
				if (png) {
					byImage.set(key, pngs.length);
					icons[f.path.toLowerCase()] = pngs.length;
					pngs.push(Buffer.from(png).toString('base64'));
					continue;
				}
			}
		} catch {
			// unreadable or not a PE: the file manager shows the era's program icon
		}
		icons[f.path.toLowerCase()] = -1;
		none++;
	}
	return { icons, pngs, none };
}

function encodeSectors(map, drive) {
	const lbas = [...map.keys()].sort((a, b) => a - b);
	const out = new Uint8Array(4 + lbas.length * (8 + 512));
	const view = new DataView(out.buffer);
	view.setUint32(0, lbas.length, true);
	let off = 4;
	for (const lba of lbas) {
		view.setUint32(off, drive, true);
		view.setUint32(off + 4, lba, true);
		out.set(map.get(lba), off + 8);
		off += 8 + 512;
	}
	return out;
}

const manifestPath = join(outDir, 'index.json');
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { states: {} };

const vms = vibeBoxStore.getVms().filter((vm) => vm.stateImageUrl);
const seen = new Set();
for (const vm of vms) {
	const stateUrl = vm.stateImageUrl;
	const name = stateUrl.split('/').pop().replace(/\.vds(\.br)?$/, '');
	if (seen.has(stateUrl) || (only.length && !only.includes(name))) continue;
	seen.add(stateUrl);
	const volume = primaryVmVolume(vm);
	const slot = vm.storage[volume.slotKind];
	if (!slot) continue;
	const drive = volume.slotKind === 'fda' ? 0x00 : 0x80;
	const t0 = performance.now();
	try {
		const stateRaw = await fetchCached(stateUrl);
		const state = stateRaw[0] === 0x56 && stateRaw[1] === 0x44 ? stateRaw : new Uint8Array(zlib.brotliDecompressSync(stateRaw));
		const metaLen = state[8] | (state[9] << 8) | (state[10] << 16) | (state[11] * 0x1000000);
		const meta = JSON.parse(Buffer.from(state.subarray(12, 12 + metaLen)).toString('utf8'));
		const sectors = sectorsForDrive(meta, drive);
		let dev = await slotDevice(slot);
		if (sectors.size) dev = new OverlayBlockDevice(dev, sectors);
		const opened = await openVmVolumeFromDevice(dev, volume.partitionIndex);
		const { dirs, files } = await walk(opened.fs);
		const tWalk = performance.now();
		const { icons, pngs, none } = await buildIcons(opened.fs, files);
		const dirsBytes = brotli(Buffer.from(JSON.stringify({ fsType: opened.fs.fsType, dirs })));
		const iconsBytes = brotli(Buffer.from(JSON.stringify({ icons, pngs })));
		const ovlBytes = brotli(encodeSectors(sectors, drive));
		writeFileSync(join(outDir, `${name}.dirs.br`), dirsBytes);
		writeFileSync(join(outDir, `${name}.icons.br`), iconsBytes);
		writeFileSync(join(outDir, `${name}.ovl.br`), ovlBytes);
		manifest.states[stateUrl] = {
			bytes: stateRaw.length,
			sha256: createHash('sha256').update(stateRaw).digest('hex'),
			drive,
			dirs: `${name}.dirs.br`,
			icons: `${name}.icons.br`,
			overlay: `${name}.ovl.br`,
			sectors: sectors.size,
		};
		writeFileSync(manifestPath, JSON.stringify(manifest, null, '\t') + '\n');
		console.log(
			`${name}: ${Object.keys(dirs).length} dirs, ${files.length} programs (${pngs.length} distinct icons, ${none} without), ` +
				`${sectors.size} sectors; dirs ${(dirsBytes.length / 1024).toFixed(0)} KB, icons ${(iconsBytes.length / 1024).toFixed(0)} KB, ` +
				`overlay ${(ovlBytes.length / 1024).toFixed(0)} KB; walk ${((tWalk - t0) / 1000).toFixed(1)} s, icons ${((performance.now() - tWalk) / 1000).toFixed(1)} s`,
		);
	} catch (err) {
		console.log(`${name}: skipped, ${err instanceof Error ? err.message : err}`);
	}
}
