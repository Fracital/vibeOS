#!/usr/bin/env -S node --experimental-transform-types
// Cold-boot disk manifest recorder for vibeBox presets streamed from extent
// maps (.vext.br). Boots the preset headless on VibeDosMachine from its
// extent map (packs come through a local cache, so the guest never waits on
// the network), logs every sector the guest reads until a graphical desktop
// is up and stays unchanged, then maps the reads to guest files through the
// FAT or NTFS volume on the disk. Output:
//   public/catalogs/boot-manifests/<preset>.json.br  files (path, size,
//     first-read time, order), raw read extents, packs in first-use order
//   public/catalogs/vm-working-sets.json  the "cold" pack list the bridge
//     prefetches in parallel at VM start (vmBootPrefetch.ts)
//
//   node --experimental-transform-types tooling/record-vm-boot-manifest.mjs --os winxp
//     [--max-insns 40g] [--time-limit 900] [--cache-dir ~/.cache/vibeos-vpack]
//     [--stable 30] [--png /tmp/winxp-desktop.png] [--no-write]
//
// --os takes a vibeBox preset key with or without "vibedos-" (winxp, tiny10).
// Desktop: a graphical frame of at least 640x350 that stays identical for
// --stable samples taken every 2M guest instructions. The final frame is
// written to --png for a visual check of the taskbar.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.endsWith('.css')) return { url: 'data:text/javascript,', shortCircuit: true };
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
		return next(specifier, context);
	},
});

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { VibeDosMachine } = await import('../src/dos/vibeDos.ts');
const { WispNetworkStack } = await import('../src/dos/wispNet.ts');
const { CatalogExtentBlockDevice, parseCatalogExtentMap } = await import('../src/dos/catalogExtentBlockDevice.ts');
const { vibeBoxStore } = await import('../src/dom/vibebox/model.ts');

const args = process.argv.slice(2);
const option = (name, fallback) => {
	const at = args.indexOf(name);
	return at >= 0 ? args[at + 1] : fallback;
};
const count = (raw, fallback) => {
	if (!raw) return fallback;
	const m = String(raw).replace(/_/g, '').match(/^(\d+(?:\.\d+)?)([kmg])?$/i);
	if (!m) return fallback;
	return Math.floor(Number(m[1]) * ({ k: 1e3, m: 1e6, g: 1e9 }[(m[2] || '').toLowerCase()] ?? 1));
};
const osArg = option('--os', 'winxp');
const maxInsns = count(option('--max-insns'), 60e9);
const timeLimitMs = Number(option('--time-limit', '900')) * 1000;
const stableNeeded = Number(option('--stable', '30'));
const cacheDir = option('--cache-dir', join(os.homedir(), '.cache/vibeos-vpack'));
const pngOut = option('--png', join(os.tmpdir(), `boot-manifest-${osArg}.png`));
const write = !args.includes('--no-write');

const vm = vibeBoxStore.resolveVm(osArg);
if (!vm) throw Error(`no vibeBox preset for ${osArg}`);
const presetKey = vm.presetKey ?? vm.id;
const slot = vm.storage.hda;
if (slot?.source !== 'remote' || !/\.vext(\.br)?$/.test(slot.url ?? '')) throw Error(`${presetKey} has no streamed extent map on hda`);
const extentMapUrl = slot.url;

// pack and map downloads, kept on disk between runs
mkdirSync(cacheDir, { recursive: true });
const cachePath = (url) => join(cacheDir, url.replace(/^https?:\/\//, '').replace(/[^A-Za-z0-9._-]+/g, '_'));
const download = (url) => {
	const file = cachePath(url);
	if (!existsSync(file)) {
		const tmp = `${file}.${process.pid}.tmp`;
		execFileSync('curl', ['-fsSL', '--retry', '3', '--connect-timeout', '15', '--max-time', '300', '-o', tmp, url], { stdio: ['ignore', 'ignore', 'pipe'] });
		renameSync(tmp, file);
	}
	return file;
};

const mapBytes = new Uint8Array(readFileSync(download(extentMapUrl)));
const map = parseCatalogExtentMap(mapBytes);
const packFirstUse = new Map();
let insnsNow = 0;
const tStart = performance.now();
const device = new CatalogExtentBlockDevice(map, {
	readOnly: false,
	syncPackLoader: (packId, url) => {
		if (!packFirstUse.has(packId)) packFirstUse.set(packId, { ms: Math.round(performance.now() - tStart), insns: insnsNow });
		return new Uint8Array(readFileSync(download(url)));
	},
});

// every guest read: [lba, count, ms, insns]
const reads = [];
const tracked = {
	get sizeBytes() {
		return device.sizeBytes;
	},
	readOnly: false,
	readSectors(lba, n) {
		reads.push([lba, n, Math.round(performance.now() - tStart), insnsNow]);
		return device.readSectors(lba, n);
	},
	readSectorsInto(lba, n, dest, off) {
		reads.push([lba, n, Math.round(performance.now() - tStart), insnsNow]);
		return device.readSectorsInto(lba, n, dest, off);
	},
	writeSectors(lba, data) {
		device.writeSectors(lba, data);
	},
	exportDirtySectors: () => device.exportDirtySectors(),
	importDirtySectors: (s) => device.importDirtySectors(s),
	clearDirtySectors: () => device.clearDirtySectors(),
};

const frameStats = (frame) => {
	const rgba = frame.rgba;
	let nonBlack = 0;
	let hash = 0x811c9dc5;
	for (let i = 0; i < rgba.length; i += 4) {
		if (rgba[i] || rgba[i + 1] || rgba[i + 2]) nonBlack++;
		if ((i & 63) === 0) {
			hash = Math.imul(hash ^ rgba[i], 0x01000193) >>> 0;
			hash = Math.imul(hash ^ rgba[i + 1], 0x01000193) >>> 0;
			hash = Math.imul(hash ^ rgba[i + 2], 0x01000193) >>> 0;
		}
	}
	return { width: frame.width, height: frame.height, nonBlack: nonBlack / Math.max(1, frame.width * frame.height), hash };
};

const encodePng = (frame) => {
	const { width, height, rgba } = frame;
	const raw = Buffer.alloc(height * (1 + width * 3));
	for (let y = 0; y < height; y++) {
		const row = y * (1 + width * 3);
		for (let x = 0; x < width; x++) {
			const s = (y * width + x) * 4;
			raw[row + 1 + x * 3] = rgba[s];
			raw[row + 2 + x * 3] = rgba[s + 1];
			raw[row + 3 + x * 3] = rgba[s + 2];
		}
	}
	const crcTable = Array.from({ length: 256 }, (_, n) => {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c >>> 0;
	});
	const chunk = (type, data) => {
		const head = Buffer.alloc(4);
		head.writeUInt32BE(data.length);
		const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
		let c = 0xffffffff;
		for (const b of body) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
		return Buffer.concat([head, body, crc]);
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
};

// boot
const machine = new VibeDosMachine({ memoryMb: vm.memoryMb, cpuCount: Math.max(1, vm.cpuCount ?? 1) });
const deadNet = new WispNetworkStack(machine.nic, {
	webSocketFactory: () => ({ binaryType: 'arraybuffer', readyState: 3, onopen: null, onmessage: null, onerror: null, onclose: null, send() {}, close() {} }),
});
if (!machine.bootDiskImage(tracked, 0x80)) throw Error(`${presetKey}: no 0x55AA boot sector`);
console.log(`${presetKey}: cold boot, ${vm.memoryMb} MB, ${vm.cpuCount} CPU, ${map.packUrls.length} packs in ${extentMapUrl}`);

let lastHash = -1;
let stable = 0;
let stableSince = null;
let desktop = null;
let lastReport = performance.now();
let stop = 'max-insns';
while (insnsNow < maxInsns) {
	const res = machine.stepFrame(100_000);
	insnsNow += res.executed > 0 ? res.executed : 100_000;
	if (res.terminated) {
		stop = 'terminated';
		break;
	}
	const now = performance.now();
	if (now - tStart > timeLimitMs) {
		stop = 'time-limit';
		break;
	}
	if (insnsNow % 2_000_000 < 100_000) {
		const graphics = machine.svga.isEnabled() || (machine.vga.mode !== 0x03 && machine.vga.mode !== 0x02 && machine.vga.mode !== 0x07);
		const stats = frameStats(machine.renderFrame());
		if (graphics && stats.width >= 640 && stats.height >= 350 && stats.nonBlack >= 0.1) {
			if (stats.hash === lastHash) {
				if (++stable >= stableNeeded) {
					desktop = stableSince;
					stop = 'desktop';
					break;
				}
			} else {
				lastHash = stats.hash;
				stable = 0;
				stableSince = { ms: Math.round(now - tStart), insns: insnsNow, reads: reads.length };
			}
		} else {
			lastHash = -1;
			stable = 0;
		}
	}
	if (now - lastReport > 10000) {
		lastReport = now;
		const size = machine.getScreenSize();
		console.log(`  ${(insnsNow / 1e9).toFixed(2)}G insns ${((now - tStart) / 1000).toFixed(0)} s ${size.width}x${size.height} reads ${reads.length} packs ${packFirstUse.size} stable ${stable}`);
	}
}
deadNet.close();
const finalFrame = machine.renderFrame();
writeFileSync(pngOut, encodePng(finalFrame));
const elapsed = Math.round(performance.now() - tStart);
console.log(`${presetKey}: stop=${stop} after ${(insnsNow / 1e9).toFixed(2)}G insns, ${(elapsed / 1000).toFixed(1)} s; desktop ${desktop ? `${desktop.ms} ms, ${(desktop.insns / 1e9).toFixed(2)}G insns` : 'NOT reached'}; frame ${pngOut}`);

// reads up to the desktop (all of them when it never stabilized)
const bootReads = desktop ? reads.slice(0, desktop.reads) : reads;

// coalesced read extents in first-read order: [lba, count, firstMs]
const extents = (() => {
	const byStart = new Map();
	const sorted = bootReads.map((r) => [...r]).sort((a, b) => a[0] - b[0] || a[2] - b[2]);
	const merged = [];
	for (const [lba, n, ms] of sorted) {
		const last = merged[merged.length - 1];
		if (last && lba <= last[0] + last[1]) {
			last[1] = Math.max(last[1], lba + n - last[0]);
			last[2] = Math.min(last[2], ms);
		} else merged.push([lba, n, ms]);
	}
	void byStart;
	return merged.sort((a, b) => a[2] - b[2] || a[0] - b[0]);
})();

// volume layout: MBR partition, then FAT or NTFS
const sector = (lba, n = 1) => device.readSectors(lba, n);
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const findVolume = () => {
	const mbr = sector(0);
	const looksLikeVbr = (b) => (b[0] === 0xeb || b[0] === 0xe9) && u16(b, 11) >= 512;
	if (looksLikeVbr(mbr) && !(mbr[0x1be + 4] && u32(mbr, 0x1be + 8))) return 0;
	for (let i = 0; i < 4; i++) {
		const e = 0x1be + i * 16;
		const type = mbr[e + 4];
		const start = u32(mbr, e + 8);
		if (type && start && looksLikeVbr(sector(start))) return start;
	}
	return null;
};

// files: { path, size, runs: [[lba, count]] }; metadata areas carry a "$" path
const walkFat = (vbrLba, vbr) => {
	const bps = u16(vbr, 11);
	const spc = vbr[13];
	const reserved = u16(vbr, 14);
	const nfats = vbr[16];
	const rootEntries = u16(vbr, 17);
	const total = u16(vbr, 19) || u32(vbr, 32);
	const fatSize = u16(vbr, 22) || u32(vbr, 36);
	const spb = bps / 512;
	const rootSectors = Math.ceil((rootEntries * 32) / bps);
	const firstData = reserved + nfats * fatSize + rootSectors;
	const clusters = Math.floor((total - firstData) / spc);
	const kind = rootEntries === 0 ? 32 : clusters < 4085 ? 12 : 16;
	const fat = device.readSectors(vbrLba + reserved * spb, fatSize * spb);
	const next = (c) => {
		if (kind === 32) return u32(fat, c * 4) & 0x0fffffff;
		if (kind === 16) return u16(fat, c * 2);
		const v = u16(fat, Math.floor((c * 3) / 2));
		return c & 1 ? v >> 4 : v & 0xfff;
	};
	const eoc = kind === 32 ? 0x0ffffff8 : kind === 16 ? 0xfff8 : 0xff8;
	const clusterLba = (c) => vbrLba + (firstData + (c - 2) * spc) * spb;
	const chain = (c) => {
		const runs = [];
		const seen = new Set();
		while (c >= 2 && c < eoc && !seen.has(c) && seen.size < 1 << 22) {
			seen.add(c);
			const lba = clusterLba(c);
			const last = runs[runs.length - 1];
			if (last && last[0] + last[1] === lba) last[1] += spc * spb;
			else runs.push([lba, spc * spb]);
			c = next(c);
		}
		return runs;
	};
	const files = [
		{ path: '$boot', size: reserved * bps, runs: [[vbrLba, reserved * spb]] },
		{ path: '$fat', size: nfats * fatSize * bps, runs: [[vbrLba + reserved * spb, nfats * fatSize * spb]] },
	];
	const readRuns = (runs) => Buffer.concat(runs.map(([l, n]) => device.readSectors(l, n)));
	const walk = (dirBytes, prefix, depth) => {
		let lfn = '';
		for (let o = 0; o + 32 <= dirBytes.length; o += 32) {
			const first = dirBytes[o];
			if (first === 0) break;
			if (first === 0xe5) {
				lfn = '';
				continue;
			}
			const attr = dirBytes[o + 11];
			if (attr === 0x0f) {
				let part = '';
				for (const off of [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30]) {
					const ch = u16(dirBytes, o + off);
					if (ch === 0 || ch === 0xffff) break;
					part += String.fromCharCode(ch);
				}
				lfn = first & 0x40 ? part : part + lfn;
				continue;
			}
			if (attr & 0x08) {
				lfn = '';
				continue;
			}
			const base = Buffer.from(dirBytes.subarray(o, o + 8)).toString('latin1').trimEnd();
			const ext = Buffer.from(dirBytes.subarray(o + 8, o + 11)).toString('latin1').trimEnd();
			const short = ext ? `${base}.${ext}` : base;
			const name = lfn || short;
			lfn = '';
			if (short === '.' || short === '..') continue;
			const cluster = (kind === 32 ? u16(dirBytes, o + 20) << 16 : 0) | u16(dirBytes, o + 26);
			const size = u32(dirBytes, o + 28);
			const path = `${prefix}/${name}`;
			const runs = chain(cluster);
			if (attr & 0x10) {
				files.push({ path: path + '/', size: 0, runs });
				if (depth < 32) walk(readRuns(runs), path, depth + 1);
			} else files.push({ path, size, runs });
		}
	};
	if (kind === 32) {
		const rootRuns = chain(u32(vbr, 44));
		files.push({ path: '/', size: 0, runs: rootRuns });
		walk(readRuns(rootRuns), '', 0);
	} else {
		const rootLba = vbrLba + (reserved + nfats * fatSize) * spb;
		files.push({ path: '/', size: rootEntries * 32, runs: [[rootLba, rootSectors * spb]] });
		walk(device.readSectors(rootLba, rootSectors * spb), '', 0);
	}
	return { fsType: `fat${kind}`, files };
};

const walkNtfs = (vbrLba, vbr) => {
	const bps = u16(vbr, 11);
	const spc = vbr[13];
	const clusterBytes = bps * spc;
	const spcl = clusterBytes / 512;
	const mftLcn = Number(vbr.readBigUInt64LE ? vbr.readBigUInt64LE(48) : Buffer.from(vbr).readBigUInt64LE(48));
	const raw = vbr[64] > 127 ? vbr[64] - 256 : vbr[64];
	const recordSize = raw < 0 ? 2 ** -raw : raw * clusterBytes;
	const lcnLba = (lcn) => vbrLba + lcn * spcl;
	const fixup = (rec) => {
		const usaOff = u16(rec, 4);
		const usaCount = u16(rec, 6);
		for (let i = 1; i < usaCount; i++) {
			const end = i * 512 - 2;
			if (end + 1 >= rec.length) break;
			rec[end] = rec[usaOff + i * 2];
			rec[end + 1] = rec[usaOff + i * 2 + 1];
		}
		return rec;
	};
	const decodeRuns = (b, off, end) => {
		const runs = [];
		let lcn = 0;
		while (off < end && b[off]) {
			const h = b[off];
			const ls = h & 15;
			const os = h >> 4;
			let len = 0;
			for (let i = 0; i < ls; i++) len += b[off + 1 + i] * 2 ** (8 * i);
			if (os) {
				let delta = 0;
				for (let i = 0; i < os; i++) delta += b[off + 1 + ls + i] * 2 ** (8 * i);
				if (b[off + ls + os] & 0x80) delta -= 2 ** (8 * os);
				lcn += delta;
				runs.push([lcnLba(lcn), len * spcl]);
			}
			off += 1 + ls + os;
		}
		return runs;
	};
	const parse = (rec) => {
		if (u32(rec, 0) !== 0x454c4946) return null;
		const flags = u16(rec, 22);
		if (!(flags & 1)) return null;
		let off = u16(rec, 20);
		const names = [];
		let data = null;
		let size = 0;
		while (off + 8 < rec.length) {
			const type = u32(rec, off);
			if (type === 0xffffffff) break;
			const len = u32(rec, off + 4);
			if (len === 0 || off + len > rec.length) break;
			const nonRes = rec[off + 8];
			const nameLen = rec[off + 9];
			if (type === 0x30 && !nonRes) {
				const v = off + u16(rec, off + 20);
				const parent = u32(rec, v) + u16(rec, v + 4) * 2 ** 32;
				const n = rec[v + 64];
				const ns = rec[v + 65];
				let s = '';
				for (let i = 0; i < n; i++) s += String.fromCharCode(u16(rec, v + 66 + i * 2));
				names.push({ parent, name: s, ns });
			} else if (type === 0x80 && nameLen === 0) {
				if (nonRes) {
					const lowVcn = Number(Buffer.from(rec.subarray(off + 16, off + 24)).readBigUInt64LE(0));
					const runs = decodeRuns(rec, off + u16(rec, off + 32), off + len);
					if (lowVcn === 0) size = Number(Buffer.from(rec.subarray(off + 48, off + 56)).readBigUInt64LE(0));
					data = (data ?? []).concat(runs);
				} else {
					size = u32(rec, off + 16);
					data = data ?? [];
				}
			}
			off += len;
		}
		const best = names.find((n) => n.ns === 1 || n.ns === 3) ?? names.find((n) => n.ns === 0) ?? names[0];
		return { dir: Boolean(flags & 2), name: best?.name ?? null, parent: best?.parent ?? null, size, runs: data ?? [] };
	};
	const mft0 = fixup(Buffer.from(device.readSectors(lcnLba(mftLcn), recordSize / 512)));
	const mftSelf = parse(mft0);
	const mftRuns = mftSelf.runs;
	const totalRecords = Math.floor(mftSelf.size / recordSize);
	const records = new Map();
	const sectorsPerRecord = recordSize / 512;
	let index = 0;
	for (const [lba, n] of mftRuns) {
		for (let s = 0; s < n && index < totalRecords; s += sectorsPerRecord, index++) {
			const rec = fixup(Buffer.from(device.readSectors(lba + s, sectorsPerRecord)));
			const p = parse(rec);
			if (p) records.set(index, { ...p, recLba: lba + s });
		}
	}
	const pathOf = (id, depth = 0) => {
		if (id === 5) return '';
		const r = records.get(id);
		if (!r || r.name === null || depth > 64) return `/$orphan${id}`;
		return `${pathOf(r.parent, depth + 1)}/${r.name}`;
	};
	const files = [{ path: '$boot', size: 8192, runs: [[vbrLba, 16]] }];
	for (const [id, r] of records) {
		const path = id < 16 ? `/${r.name ?? '$mft' + id}` : pathOf(id) + (r.dir ? '/' : '');
		// resident data and the record itself live in the MFT
		files.push({ path, size: r.size, runs: [[r.recLba, sectorsPerRecord], ...r.runs] });
	}
	return { fsType: 'ntfs', files };
};

const volumeLba = findVolume();
let layout = { fsType: 'unknown', files: [] };
if (volumeLba !== null) {
	const vbr = Buffer.from(sector(volumeLba));
	try {
		layout = vbr.toString('latin1', 3, 7) === 'NTFS' ? walkNtfs(volumeLba, vbr) : walkFat(volumeLba, vbr);
	} catch (err) {
		console.log(`  volume walk failed: ${err.message}`);
	}
}
console.log(`  volume at LBA ${volumeLba}: ${layout.fsType}, ${layout.files.length} entries`);

// sector -> file through a sorted run table
const runTable = [];
layout.files.forEach((f, i) => {
	for (const [lba, n] of f.runs) runTable.push([lba, n, i]);
});
runTable.sort((a, b) => a[0] - b[0]);
const runStarts = runTable.map((r) => r[0]);
const filesAt = (lba, n) => {
	const out = new Set();
	let lo = 0;
	let hi = runStarts.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (runStarts[mid] <= lba) lo = mid + 1;
		else hi = mid;
	}
	// runs of fragmented files overlap rarely; scan back a little for long runs
	for (let i = Math.max(0, lo - 64); i < runTable.length && runTable[i][0] < lba + n; i++) {
		const [s, c, f] = runTable[i];
		if (s + c > lba) out.add(f);
	}
	return out;
};
const touched = new Map();
let unmapped = 0;
let order = 0;
for (const [lba, n, ms, insns] of bootReads) {
	const hits = filesAt(lba, n);
	if (hits.size === 0) unmapped += n;
	for (const f of hits) {
		const t = touched.get(f);
		if (t) t.sectors += n;
		else touched.set(f, { ms, insns, order: order++, sectors: n });
	}
}
const fileRows = [...touched.entries()]
	.sort((a, b) => a[1].order - b[1].order)
	.map(([f, t]) => [layout.files[f].path, layout.files[f].size, t.ms, Math.round(t.insns / 1e6), t.order, t.sectors * 512]);

// packs in first-use order with their compressed sizes
const packOrder = [...packFirstUse.entries()].sort((a, b) => a[1].ms - b[1].ms);
const packRel = (url) => {
	const b = new URL(extentMapUrl);
	const t = new URL(url);
	if (b.origin !== t.origin) return url;
	const from = b.pathname.split('/').slice(0, -1);
	const to = t.pathname.split('/');
	let i = 0;
	while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
	return '../'.repeat(from.length - i) + to.slice(i).join('/');
};
const packs = packOrder.map(([id, t]) => ({ url: map.packUrls[id], rel: packRel(map.packUrls[id]), bytes: statSync(cachePath(map.packUrls[id])).size, ms: t.ms }));
const totalFileBytes = fileRows.reduce((s, r) => s + (r[0].endsWith('/') || r[0].startsWith('$') ? 0 : r[1]), 0);
const readBytes = extents.reduce((s, e) => s + e[1] * 512, 0);
const packBytes = packs.reduce((s, p) => s + p.bytes, 0);
console.log(
	`  ${fileRows.length} files and directories read (${(totalFileBytes / 1048576).toFixed(1)} MB of file data), ` +
		`${extents.length} extents, ${(readBytes / 1048576).toFixed(1)} MB read, ${(unmapped * 512 / 1048576).toFixed(1)} MB outside any file, ` +
		`${packs.length} packs ${(packBytes / 1048576).toFixed(1)} MB compressed`
);

if (write) {
	const manifest = {
		version: 1,
		preset: presetKey,
		extentMap: extentMapUrl,
		recorded: new Date().toISOString().slice(0, 10),
		recorder: 'tooling/record-vm-boot-manifest.mjs (node, local pack cache)',
		memoryMb: vm.memoryMb,
		cpuCount: vm.cpuCount,
		stop,
		desktopMs: desktop?.ms ?? null,
		desktopInsnsM: desktop ? Math.round(desktop.insns / 1e6) : null,
		volume: { lba: volumeLba, fsType: layout.fsType },
		totals: { files: fileRows.length, fileBytes: totalFileBytes, readBytes, extents: extents.length, packs: packs.length, packBytes },
		fileColumns: ['path', 'size', 'firstReadMs', 'firstReadInsnsM', 'order', 'bytesRead'],
		files: fileRows,
		extentColumns: ['lba', 'sectors', 'firstReadMs'],
		extents,
		packs: packs.map((p) => [p.rel, p.bytes, p.ms]),
	};
	const dir = join(root, 'public/catalogs/boot-manifests');
	mkdirSync(dir, { recursive: true });
	const out = join(dir, `${presetKey}.json.br`);
	writeFileSync(out, zlib.brotliCompressSync(Buffer.from(JSON.stringify(manifest)), { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }));
	console.log(`  wrote ${out} (${statSync(out).size} bytes)`);

	const setsFile = join(root, 'public/catalogs/vm-working-sets.json');
	const doc = existsSync(setsFile) ? JSON.parse(readFileSync(setsFile, 'utf8')) : { version: 1, sets: {} };
	const entry = (doc.sets[presetKey] ??= {});
	entry.extentMap = extentMapUrl;
	entry.cold = {
		recorded: manifest.recorded,
		complete: stop === 'desktop',
		packs: packs.map((p) => p.rel),
		bytes: packs.map((p) => p.bytes),
		firstUseMs: packs.map((p) => p.ms),
	};
	doc.sets = Object.fromEntries(Object.entries(doc.sets).sort(([a], [b]) => a.localeCompare(b)));
	const tmp = `${setsFile}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(doc, null, '\t') + '\n');
	renameSync(tmp, setsFile);
	console.log(`  merged cold pack list into ${setsFile}`);
}
void unlinkSync;
