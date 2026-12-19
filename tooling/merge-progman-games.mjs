#!/usr/bin/env -S node --experimental-transform-types
// Merges duplicate Program Manager "vibeOS Games" (VGAMES.GRP) into "Games" (GAMES.GRP)
// inside classic Windows VDS1 snapshots (win30, win31) and reports winnt35 status.
// Rewrites PROGMAN.INI ([Groups] and Order=) to drop VGAMES.GRP, recomputes PMCC
// checksums, updates FAT16 directory entries and FAT1/FAT2 chains, and preserves
// all existing icon bitmaps and command lines.
//
// Usage:
//   node --experimental-transform-types tooling/merge-progman-games.mjs [--dry-run] [win30|win31|all]

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import zlib from 'node:zlib';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { parseCatalogExtentMap } = await import('../src/dos/catalogExtentBlockDevice.ts');

const VPACK_DIR = '/home/dev/.cache/vibeos-vpack';

const SNAP_CONFIGS = {
	win30: {
		vext: 'win30',
		dataStart: 190,
		spc: 4,
		fat1: 64,
		fat2: 127,
		// Prefer the richer 14-item VGAMES.GRP image if it exists in dirty sectors
		// (contains Hover!, SkiFree, NetHack, BOWEP, Reversi in addition to the 9 in LBA 15230).
		preferFallbackVgamesLba: 15030,
	},
	win31: {
		vext: 'win31',
		dataStart: 226,
		spc: 4,
		fat1: 64,
		fat2: 129,
		preferFallbackVgamesLba: null,
	},
};

function openVextReader(vextName, dirty) {
	const vextPath = `${VPACK_DIR}/pages.eli.gift_vibedos_catalogs_extents_${vextName}.vext.br`;
	if (!existsSync(vextPath)) {
		throw new Error(`Missing cached vext file: ${vextPath}`);
	}
	const map = parseCatalogExtentMap(zlib.brotliDecompressSync(readFileSync(vextPath)));
	const packCache = new Map();
	const nExt = map.extents.length / 4;

	function loadPack(packId) {
		if (packCache.has(packId)) return packCache.get(packId);
		const url = map.packUrls[packId];
		const cacheName = url.replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9._-]/g, '_');
		const p = `${VPACK_DIR}/${cacheName}`;
		const buf = existsSync(p) ? zlib.brotliDecompressSync(readFileSync(p)) : null;
		packCache.set(packId, buf);
		return buf;
	}

	return function readSector(lba) {
		if (dirty.has(lba)) return Buffer.from(dirty.get(lba));
		let lo = 0;
		let hi = nExt - 1;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			const b = mid << 2;
			const st = map.extents[b];
			const cnt = map.extents[b + 1];
			if (lba < st) hi = mid - 1;
			else if (lba >= st + cnt) lo = mid + 1;
			else {
				const pk = loadPack(map.extents[b + 2]);
				if (!pk) return Buffer.alloc(512);
				const off = map.extents[b + 3] + (lba - st) * 512;
				return Buffer.from(pk.subarray(off, off + 512));
			}
		}
		return Buffer.alloc(512);
	};
}

function fatChain(readSec, fat1, startCluster, maxClusters = 64) {
	const out = [];
	const seen = new Set();
	let cl = startCluster;
	while (cl >= 2 && cl < 0xfff8 && !seen.has(cl) && out.length < maxClusters) {
		seen.add(cl);
		out.push(cl);
		const off = cl * 2;
		const sec = readSec(fat1 + Math.floor(off / 512));
		cl = sec.readUInt16LE(off % 512);
	}
	return out;
}

function readChainBytes(readSec, cfg, chain, size) {
	const parts = [];
	for (const cl of chain) {
		const baseLba = cfg.dataStart + (cl - 2) * cfg.spc;
		for (let i = 0; i < cfg.spc; i++) {
			parts.push(readSec(baseLba + i));
		}
	}
	return Buffer.concat(parts).subarray(0, size);
}

function writeChainBytes(dirty, cfg, chain, data) {
	let pos = 0;
	for (const cl of chain) {
		const baseLba = cfg.dataStart + (cl - 2) * cfg.spc;
		for (let i = 0; i < cfg.spc; i++) {
			const sec = Buffer.alloc(512);
			if (pos < data.length) {
				const take = Math.min(512, data.length - pos);
				data.copy(sec, 0, pos, pos + take);
				pos += take;
			}
			dirty.set(baseLba + i, sec);
		}
	}
}

function setFat16Entry(dirty, readSec, fatLba, cluster, value) {
	const off = cluster * 2;
	const lba = fatLba + Math.floor(off / 512);
	const sec = dirty.has(lba) ? Buffer.from(dirty.get(lba)) : readSec(lba);
	sec.writeUInt16LE(value & 0xffff, off % 512);
	dirty.set(lba, sec);
}

function readCString(buf, off) {
	if (!off || off >= buf.length) return '';
	const nul = buf.indexOf(0, off);
	return buf.subarray(off, nul > off ? nul : buf.length).toString('latin1');
}

function computePmccChecksum(buf) {
	let sum = 0;
	for (let i = 0; i + 1 < buf.length; i += 2) {
		if (i === 4) continue;
		sum = (sum + buf.readUInt16LE(i)) & 0xffff;
	}
	if (buf.length & 1) {
		sum = (sum + buf[buf.length - 1]) & 0xffff;
	}
	return (-sum) & 0xffff;
}

function parsePmcc(buf) {
	if (!buf || buf.length < 0x22 || buf.subarray(0, 4).toString('ascii') !== 'PMCC') {
		return null;
	}
	const cItems = buf.readUInt16LE(0x20);
	const items = [];
	for (let i = 0; i < cItems; i++) {
		const pItem = buf.readUInt16LE(0x22 + i * 2);
		if (!pItem || pItem + 0x18 > buf.length) continue;
		const iIcon = buf.readUInt16LE(pItem + 0x04);
		const cbResource = buf.readUInt16LE(pItem + 0x06);
		const cbANDPlane = buf.readUInt16LE(pItem + 0x08);
		const cbXORPlane = buf.readUInt16LE(pItem + 0x0a);
		const pHeader = buf.readUInt16LE(pItem + 0x0c);
		const pANDPlane = buf.readUInt16LE(pItem + 0x0e);
		const pXORPlane = buf.readUInt16LE(pItem + 0x10);
		const name = readCString(buf, buf.readUInt16LE(pItem + 0x12));
		const cmd = readCString(buf, buf.readUInt16LE(pItem + 0x14));
		const iconPath = readCString(buf, buf.readUInt16LE(pItem + 0x16));
		if (!name && !cmd) continue;
		items.push({
			x: buf.readInt16LE(pItem + 0x00),
			y: buf.readInt16LE(pItem + 0x02),
			iIcon,
			header: pHeader && cbResource ? buf.subarray(pHeader, pHeader + cbResource) : Buffer.alloc(0),
			andPlane: pANDPlane && cbANDPlane ? buf.subarray(pANDPlane, pANDPlane + cbANDPlane) : Buffer.alloc(0),
			xorPlane: pXORPlane && cbXORPlane ? buf.subarray(pXORPlane, pXORPlane + cbXORPlane) : Buffer.alloc(0),
			name,
			cmd,
			iconPath,
		});
	}
	return {
		header: Buffer.from(buf.subarray(0, 0x20)),
		name: readCString(buf, buf.readUInt16LE(0x16)),
		items,
	};
}

function buildPmcc(baseHeader, title, items, cols = 5) {
	const headerLen = 0x22 + items.length * 2;
	const chunks = [];
	const itemOffsets = [];
	let cur = headerLen;

	const pushBuf = (b) => {
		const off = cur;
		chunks.push(b);
		cur += b.length;
		return off;
	};
	const pushStr = (s) => pushBuf(Buffer.from(s + '\0', 'latin1'));

	const pTitle = pushStr(title);

	const xStart = 21;
	const yStart = 10;
	const xStep = 76;
	const yStep = 68;

	for (let i = 0; i < items.length; i++) {
		const it = items[i];
		const itemOff = cur;
		itemOffsets.push(itemOff);
		const rec = Buffer.alloc(0x18);
		chunks.push(rec);
		cur += 0x18;

		const col = i % cols;
		const row = Math.floor(i / cols);
		rec.writeInt16LE(xStart + col * xStep, 0x00);
		rec.writeInt16LE(yStart + row * yStep, 0x02);
		rec.writeUInt16LE(it.iIcon & 0xffff, 0x04);
		rec.writeUInt16LE(it.header.length, 0x06);
		rec.writeUInt16LE(it.andPlane.length, 0x08);
		rec.writeUInt16LE(it.xorPlane.length, 0x0a);

		const pHeader = it.header.length ? pushBuf(it.header) : 0;
		const pAND = it.andPlane.length ? pushBuf(it.andPlane) : 0;
		const pXOR = it.xorPlane.length ? pushBuf(it.xorPlane) : 0;
		const pName = pushStr(it.name);
		const pCmd = pushStr(it.cmd);
		const pIcon = pushStr(it.iconPath);

		rec.writeUInt16LE(pHeader, 0x0c);
		rec.writeUInt16LE(pAND, 0x0e);
		rec.writeUInt16LE(pXOR, 0x10);
		rec.writeUInt16LE(pName, 0x12);
		rec.writeUInt16LE(pCmd, 0x14);
		rec.writeUInt16LE(pIcon, 0x16);
	}

	const hdr = Buffer.alloc(headerLen);
	baseHeader.copy(hdr, 0, 0, 0x20);
	hdr.write('PMCC', 0, 'ascii');
	hdr.writeUInt16LE(0, 0x04);
	hdr.writeUInt16LE(cur, 0x06);
	hdr.writeUInt16LE(pTitle, 0x16);
	hdr.writeUInt16LE(items.length, 0x20);
	for (let i = 0; i < itemOffsets.length; i++) {
		hdr.writeUInt16LE(itemOffsets[i], 0x22 + i * 2);
	}

	const out = Buffer.concat([hdr, ...chunks]);
	out.writeUInt16LE(computePmccChecksum(out), 0x04);
	return out;
}

function normKey(it) {
	const baseExe = it.cmd.split(/[\\/]/).pop().trim().toLowerCase();
	if (baseExe === 'sol.exe') return 'sol';
	if (baseExe === 'winmine.exe') return 'winmine';
	if (baseExe === 'reversi.exe') return 'reversi';
	return it.name.trim().toLowerCase() + '|' + baseExe;
}

function rewriteProgmanIni(text, removeBasenames = new Set(['VGAMES.GRP'])) {
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.replace(/\0+$/, '').split(/\r?\n/);
	const groups = [];
	const outLines = [];
	let inGroups = false;
	const removedIndices = new Set();
	const removedEntries = [];

	for (const line of lines) {
		const trimmed = line.trim();
		if (/^\[groups\]$/i.test(trimmed)) {
			inGroups = true;
			outLines.push(line);
			continue;
		}
		if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
			if (inGroups) {
				for (let i = 0; i < groups.length; i++) {
					outLines.push(`Group${i + 1}=${groups[i].val}`);
				}
				inGroups = false;
			}
			outLines.push(line);
			continue;
		}
		if (inGroups) {
			const m = trimmed.match(/^Group(\d+)=(.+)$/i);
			if (m) {
				const num = Number(m[1]);
				const val = m[2].trim();
				const base = val.split(/[\\/]/).pop().toUpperCase();
				if (removeBasenames.has(base)) {
					removedIndices.add(num);
					removedEntries.push(`Group${num}=${base}`);
				} else {
					groups.push({ origNum: num, val });
				}
				continue;
			}
		}
		outLines.push(line);
	}
	if (inGroups) {
		for (let i = 0; i < groups.length; i++) {
			outLines.push(`Group${i + 1}=${groups[i].val}`);
		}
	}

	if (removedIndices.size > 0) {
		const remap = new Map();
		for (let i = 0; i < groups.length; i++) {
			remap.set(groups[i].origNum, i + 1);
		}
		for (let i = 0; i < outLines.length; i++) {
			const m = outLines[i].match(/^(\s*Order\s*=\s*)(.+)$/i);
			if (m) {
				const nums = m[2]
					.trim()
					.split(/\s+/)
					.map(Number)
					.filter((n) => !removedIndices.has(n) && remap.has(n))
					.map((n) => remap.get(n));
				outLines[i] = `${m[1].trimEnd()} ${nums.join(' ')}`;
			}
		}
	}

	const joined = outLines.join(eol).replace(/(\r?\n)*$/, eol);
	return { text: joined, removedEntries };
}

function listProgmanGroupFiles(text) {
	const out = [];
	let inGroups = false;
	for (const line of text.replace(/\0+$/, '').split(/\r?\n/)) {
		const trimmed = line.trim();
		if (/^\[groups\]$/i.test(trimmed)) {
			inGroups = true;
			continue;
		}
		if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
			inGroups = false;
			continue;
		}
		if (!inGroups) continue;
		const m = trimmed.match(/^Group(\d+)=(.+)$/i);
		if (m) {
			const val = m[2].trim();
			const base = val.split(/[\\/]/).pop().toUpperCase();
			out.push({ num: Number(m[1]), val, base });
		}
	}
	return out;
}

function findDirEntry(dirty, targetUpper) {
	for (const [lba, sec] of [...dirty.entries()].sort((a, b) => a[0] - b[0])) {
		for (let o = 0; o + 32 <= sec.length; o += 32) {
			const f = sec[o];
			if (f === 0 || f === 0xe5) continue;
			const attr = sec[o + 11];
			if (attr === 0x0f || (attr & 0x18)) continue;
			const name = sec.subarray(o, o + 8).toString('ascii').trim();
			const ext = sec.subarray(o + 8, o + 11).toString('ascii').trim();
			const full = ext ? `${name}.${ext}` : name;
			if (full.toUpperCase() === targetUpper) {
				return {
					lba,
					off: o,
					cluster: sec.readUInt16LE(o + 26),
					size: sec.readUInt32LE(o + 28),
				};
			}
		}
	}
	return null;
}

function mergeClassicSnapshot(snap, cfg, dryRun) {
	const snapPath = resolve(`public/vibedos-states/${snap}.vds.br`);
	const raw = zlib.brotliDecompressSync(readFileSync(snapPath));
	const metaLen = raw.readUInt32LE(8);
	const meta = JSON.parse(raw.subarray(12, 12 + metaLen).toString('utf8'));
	const payload = Buffer.from(raw.subarray(12 + metaLen));

	const dirty = new Map();
	for (const s of meta.ide.drives[0].deviceDirtySectors) {
		dirty.set(s.lba, Buffer.from(s.dataB64, 'base64'));
	}

	const readSec = openVextReader(cfg.vext, dirty);
	const gamesEntry = findDirEntry(dirty, 'GAMES.GRP');
	const vgamesEntry = findDirEntry(dirty, 'VGAMES.GRP');
	const iniEntry = findDirEntry(dirty, 'PROGMAN.INI');

	if (!gamesEntry || !iniEntry) {
		console.log(`[${snap}] missing GAMES.GRP or PROGMAN.INI, skipping`);
		return false;
	}

	const iniChain = fatChain(readSec, cfg.fat1, iniEntry.cluster);
	const iniText = readChainBytes(readSec, cfg, iniChain, iniEntry.size).toString('latin1');

	// Identify empty .GRP files referenced in PROGMAN.INI [Groups].
	// Windows 3.1 writes cItems=1 at PMCC offset 0x20 with a null rgiItems[0]=0x0000
	// slot for an empty STARTUP.GRP, so checking parsed.items.length === 0 handles both
	// cItems===0 and all-null slot arrays.
	const removeBasenames = new Set();
	if (vgamesEntry) removeBasenames.add('VGAMES.GRP');
	const emptyPruned = [];
	for (const grpRef of listProgmanGroupFiles(iniText)) {
		if (grpRef.base === 'GAMES.GRP' || grpRef.base === 'VGAMES.GRP') continue;
		const entry = findDirEntry(dirty, grpRef.base);
		if (!entry) continue;
		const grpChain = fatChain(readSec, cfg.fat1, entry.cluster);
		const grpBuf = readChainBytes(readSec, cfg, grpChain, entry.size);
		const parsed = parsePmcc(grpBuf);
		if (!parsed) continue;
		const rawCItems = grpBuf.readUInt16LE(0x20);
		if (rawCItems === 0 || parsed.items.length === 0) {
			removeBasenames.add(grpRef.base);
			emptyPruned.push(`${grpRef.base}(raw cItems=${rawCItems}, valid=${parsed.items.length})`);
		}
	}

	let mergedBuf = null;
	let gamesChain = null;
	let vgamesChain = null;
	if (vgamesEntry) {
		gamesChain = fatChain(readSec, cfg.fat1, gamesEntry.cluster);
		vgamesChain = fatChain(readSec, cfg.fat1, vgamesEntry.cluster);
		const gamesBuf = readChainBytes(readSec, cfg, gamesChain, gamesEntry.size);
		const vgamesBuf = readChainBytes(readSec, cfg, vgamesChain, vgamesEntry.size);

		let vgames = parsePmcc(vgamesBuf);
		const games = parsePmcc(gamesBuf);
		if (!games || !vgames) {
			throw new Error(`[${snap}] failed to parse PMCC header (games=${!!games}, vgames=${!!vgames})`);
		}

		// For win30, check the richer 14-item VGAMES.GRP sector copy if it has more games.
		if (cfg.preferFallbackVgamesLba && dirty.has(cfg.preferFallbackVgamesLba)) {
			const candHdr = dirty.get(cfg.preferFallbackVgamesLba);
			if (candHdr.subarray(0, 4).toString('ascii') === 'PMCC') {
				const cb = candHdr.readUInt16LE(0x06);
				const nSec = Math.ceil(cb / 512);
				const candBuf = Buffer.concat(
					Array.from({ length: nSec }, (_, i) => readSec(cfg.preferFallbackVgamesLba + i)),
				).subarray(0, cb);
				const cand = parsePmcc(candBuf);
				if (cand && cand.name === 'vibeOS Games' && cand.items.length > vgames.items.length) {
					console.log(`[${snap}] upgrading VGAMES source from ${vgames.items.length} items to ${cand.items.length} items (LBA ${cfg.preferFallbackVgamesLba})`);
					vgames = cand;
				}
			}
		}

		const seen = new Set();
		const mergedItems = [];
		for (const it of [...games.items, ...vgames.items]) {
			const k = normKey(it);
			if (seen.has(k)) continue;
			seen.add(k);
			mergedItems.push(it);
		}

		mergedBuf = buildPmcc(vgames.header, 'Games', mergedItems, 5);
		const maxTargetBytes = vgamesChain.length * cfg.spc * 512;
		if (mergedBuf.length > maxTargetBytes) {
			throw new Error(
				`[${snap}] merged GAMES.GRP (${mergedBuf.length}B) exceeds VGAMES chain capacity (${maxTargetBytes}B)`,
			);
		}
		console.log(
			`[${snap}] merge plan: GAMES(${games.items.length}) + VGAMES(${vgames.items.length}) -> "Games"(${mergedItems.length} unique, ${mergedBuf.length}B in ${vgamesChain.length} clusters)`,
		);
		console.log(`[${snap}] items: ${mergedItems.map((it) => it.name).join(', ')}`);
	} else {
		console.log(`[${snap}] already merged (no VGAMES.GRP dir entry)`);
	}

	const { text: newIniText, removedEntries } = rewriteProgmanIni(iniText, removeBasenames);
	const newIniBuf = Buffer.from(newIniText, 'latin1');
	const iniChanged = removedEntries.length > 0;
	if (!vgamesEntry && !iniChanged) {
		console.log(`[${snap}] no empty groups to prune in PROGMAN.INI`);
		return false;
	}
	if (newIniBuf.length > iniChain.length * cfg.spc * 512) {
		throw new Error(`[${snap}] updated PROGMAN.INI exceeds cluster chain capacity`);
	}

	if (emptyPruned.length > 0) {
		console.log(`[${snap}] empty groups to prune: ${emptyPruned.join(', ')}`);
	}
	if (iniChanged) {
		console.log(
			`[${snap}] PROGMAN.INI plan: removed ${removedEntries.join(', ')} (${iniEntry.size}B -> ${newIniBuf.length}B)`,
		);
	}

	if (dryRun) return true;

	// 1. Apply VGAMES -> GAMES merge when present.
	if (vgamesEntry && mergedBuf && gamesChain && vgamesChain) {
		writeChainBytes(dirty, cfg, vgamesChain, mergedBuf);

		const gDir = Buffer.from(dirty.get(gamesEntry.lba));
		gDir.writeUInt16LE(vgamesEntry.cluster, gamesEntry.off + 26);
		gDir.writeUInt32LE(mergedBuf.length, gamesEntry.off + 28);
		dirty.set(gamesEntry.lba, gDir);

		const vDir = Buffer.from(dirty.get(vgamesEntry.lba));
		vDir[vgamesEntry.off] = 0xe5;
		dirty.set(vgamesEntry.lba, vDir);

		for (const cl of gamesChain) {
			setFat16Entry(dirty, readSec, cfg.fat1, cl, 0x0000);
			setFat16Entry(dirty, readSec, cfg.fat2, cl, 0x0000);
		}
	}

	// 2. Write updated PROGMAN.INI and update its directory entry size.
	if (iniChanged) {
		writeChainBytes(dirty, cfg, iniChain, newIniBuf);
		const iDir = Buffer.from(dirty.get(iniEntry.lba));
		iDir.writeUInt32LE(newIniBuf.length, iniEntry.off + 28);
		dirty.set(iniEntry.lba, iDir);
	}

	// 3. Save updated VDS1 snapshot.
	meta.ide.drives[0].deviceDirtySectors = [...dirty.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([lba, buf]) => ({ lba, dataB64: buf.toString('base64') }));

	const metaBuf = Buffer.from(JSON.stringify(meta), 'utf8');
	const hdr = Buffer.alloc(12);
	raw.copy(hdr, 0, 0, 8);
	hdr.writeUInt32LE(metaBuf.length, 8);
	const outRaw = Buffer.concat([hdr, metaBuf, payload]);
	const outBr = zlib.brotliCompressSync(outRaw, {
		params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 },
	});
	writeFileSync(snapPath, outBr);
	console.log(`[${snap}] wrote ${snapPath} (${outBr.length}B)`);
	return true;
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const targets = args.filter((a) => !a.startsWith('--'));
const chosen = targets.length === 0 || targets.includes('all') ? Object.keys(SNAP_CONFIGS) : targets;

for (const snap of chosen) {
	if (snap === 'winnt35') {
		console.log(
			'[winnt35] skipped binary hive rewrite: NT 3.51 stores groups as Unicode PMCC REG_BINARY cells inside NTUSER hive ("vibeOS Games" nk at LBA 2510; no separate "Games" nk in dirty sectors).',
		);
		continue;
	}
	const cfg = SNAP_CONFIGS[snap];
	if (!cfg) {
		throw new Error(`Unknown snapshot target: ${snap}`);
	}
	mergeClassicSnapshot(snap, cfg, dryRun);
}
