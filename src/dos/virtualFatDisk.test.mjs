import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	encodeFatShortName,
	synthesizeVirtualFatDisk,
	synthesizeVibeNetToolsDisk,
	synthesizeVirtualFatDiskFromManifest,
	trySynthesizeBuiltinVirtualDisk,
	virtualFatManifestUrlFor,
} from './virtualFatDisk.ts';

function readU16(buf, off) {
	return buf[off] | (buf[off + 1] << 8);
}

function readU32(buf, off) {
	return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

function parseFatVolume(img) {
	assert.equal(img[0x1fe], 0x55);
	assert.equal(img[0x1ff], 0xaa);
	const partType = img[0x1be + 4];
	const partStart = readU32(img, 0x1be + 8);
	const partSectors = readU32(img, 0x1be + 12);
	const vbrOff = partStart * 512;
	assert.equal(img[vbrOff + 0x1fe], 0x55);
	assert.equal(img[vbrOff + 0x1ff], 0xaa);

	const bps = readU16(img, vbrOff + 11);
	const spc = img[vbrOff + 13];
	const rsv = readU16(img, vbrOff + 14);
	const nfats = img[vbrOff + 16];
	const rootEntries = readU16(img, vbrOff + 17);
	const spf = readU16(img, vbrOff + 22);
	const fsType = new TextDecoder().decode(img.subarray(vbrOff + 54, vbrOff + 62)).trim();
	const isFat16 = fsType === 'FAT16';

	const fat1Off = (partStart + rsv) * bps;
	const fat2Off = (partStart + rsv + spf) * bps;
	assert.deepEqual(
		img.subarray(fat1Off, fat1Off + spf * bps),
		img.subarray(fat2Off, fat2Off + spf * bps),
		'FAT1 and FAT2 must match identically'
	);

	const rootOff = (partStart + rsv + nfats * spf) * bps;
	const rootSize = rootEntries * 32;
	const dataOff = rootOff + rootSize;
	const bpc = spc * bps;

	const nextCluster = (c) => {
		if (isFat16) return readU16(img, fat1Off + c * 2);
		const off = fat1Off + Math.floor((c * 3) / 2);
		const val = readU16(img, off);
		return (c & 1) ? (val >>> 4) & 0xfff : val & 0xfff;
	};

	const eocMin = isFat16 ? 0xfff8 : 0xff8;
	const readChain = (startCluster, size) => {
		const chunks = [];
		let c = startCluster;
		const seen = new Set();
		while (c >= 2 && c < eocMin) {
			assert.ok(!seen.has(c), `FAT cycle at cluster ${c}`);
			seen.add(c);
			const off = dataOff + (c - 2) * bpc;
			chunks.push(img.subarray(off, off + bpc));
			c = nextCluster(c);
		}
		const total = chunks.reduce((a, b) => a + b.length, 0);
		const out = new Uint8Array(total);
		let pos = 0;
		for (const ch of chunks) {
			out.set(ch, pos);
			pos += ch.length;
		}
		return size !== undefined ? out.subarray(0, size) : out;
	};

	const files = new Map();
	const dirs = new Set();
	const walk = (buf, prefix) => {
		for (let off = 0; off + 32 <= buf.length; off += 32) {
			const ent = buf.subarray(off, off + 32);
			if (ent[0] === 0x00) break;
			if (ent[0] === 0xe5 || ent[11] === 0x0f || ent[11] === 0x08) continue;
			const name = new TextDecoder().decode(ent.subarray(0, 8)).trim();
			const ext = new TextDecoder().decode(ent.subarray(8, 11)).trim();
			if (name === '.' || name === '..') continue;
			const fname = ext ? `${name}.${ext}` : name;
			const attr = ent[11];
			const clus = readU16(ent, 26);
			const size = readU32(ent, 28);
			const full = prefix ? `${prefix}/${fname}` : fname;
			if (attr & 0x10) {
				dirs.add(full);
				const subBuf = readChain(clus);
				// Verify '.' and '..' entries exist in every subdirectory
				assert.equal(new TextDecoder().decode(subBuf.subarray(0, 11)).trim(), '.');
				assert.equal(new TextDecoder().decode(subBuf.subarray(32, 43)).trim(), '..');
				walk(subBuf, full);
			} else {
				files.set(full, size > 0 ? readChain(clus, size) : new Uint8Array(0));
			}
		}
	};
	walk(img.subarray(rootOff, rootOff + rootSize), '');
	return { partType, partStart, partSectors, fsType, bps, spc, spf, rootEntries, files, dirs };
}

test('encodeFatShortName formats 8.3 names cleanly', () => {
	const dec = new TextDecoder();
	assert.equal(dec.decode(encodeFatShortName('readme.txt')), 'README  TXT');
	assert.equal(dec.decode(encodeFatShortName('GAMES')), 'GAMES      ');
	assert.equal(dec.decode(encodeFatShortName('longfilename.html')), 'LONGFILEHTM');
});

test('synthesizeVibeNetToolsDisk matches public/vibedos-extras/vibeos-net-tools.img byte-for-byte', () => {
	const synth = synthesizeVibeNetToolsDisk();
	const onDisk = new Uint8Array(
		readFileSync(resolve('public/vibedos-extras/vibeos-net-tools.img'))
	);
	assert.equal(synth.byteLength, onDisk.byteLength);
	assert.deepEqual(synth, onDisk);

	const parsed = parseFatVolume(synth);
	assert.equal(parsed.fsType, 'FAT16');
	assert.equal(parsed.files.size, 10);
	assert.ok(parsed.files.has('AUTORUN.INF'));
	assert.ok(parsed.files.has('BROWSERS.HTM'));
});

test('win101-extras.manifest.json synthesizes FAT12 volume with 100% file parity to win101-extras.img', async () => {
	const manifest = JSON.parse(
		readFileSync(resolve('public/vibedos-disks/win101-extras.manifest.json'), 'utf8')
	);
	const synth = await synthesizeVirtualFatDiskFromManifest(manifest);
	const orig = new Uint8Array(
		readFileSync(resolve('public/vibedos-disks/win101-extras.img'))
	);
	assert.equal(synth.byteLength, orig.byteLength, 'exact 2,064,384-byte geometry match');

	const pSynth = parseFatVolume(synth);
	const pOrig = parseFatVolume(orig);
	assert.equal(pSynth.fsType, 'FAT12');
	assert.equal(pSynth.partType, pOrig.partType);
	assert.equal(pSynth.partStart, pOrig.partStart);
	assert.equal(pSynth.partSectors, pOrig.partSectors);
	assert.equal(pSynth.spc, pOrig.spc);
	assert.equal(pSynth.spf, pOrig.spf);
	assert.equal(pSynth.rootEntries, pOrig.rootEntries);
	assert.equal(pSynth.files.size, pOrig.files.size);
	assert.equal(pSynth.dirs.size, pOrig.dirs.size);

	for (const [path, expectedBytes] of pOrig.files.entries()) {
		const actualBytes = pSynth.files.get(path);
		assert.ok(actualBytes, `missing synthesized file ${path}`);
		assert.deepEqual(actualBytes, expectedBytes, `content mismatch for ${path}`);
	}
});

test('synthesizeVirtualFatDisk supports deeply nested directories, multi-cluster files, and empty files', () => {
	const bigBuf = new Uint8Array(9000);
	for (let i = 0; i < bigBuf.length; i++) bigBuf[i] = (i * 37 + 13) & 0xff;
	const files = [
		{ path: 'EMPTY.TXT', data: new Uint8Array(0) },
		{ path: 'A/B/C/DEEP.BIN', data: bigBuf },
	];
	// Add 25 files in one subdirectory to force multi-cluster directory allocation
	for (let i = 0; i < 25; i++) {
		files.push({ path: `MANY/F${String(i).padStart(2, '0')}.TXT`, data: `entry-${i}` });
	}
	const img = synthesizeVirtualFatDisk(files, {
		fatType: 'fat12',
		sectorsPerCluster: 1,
		volumeLabel: 'DEEP_TEST',
	});
	const parsed = parseFatVolume(img);
	assert.equal(parsed.fsType, 'FAT12');
	assert.equal(parsed.files.get('EMPTY.TXT').byteLength, 0);
	assert.deepEqual(parsed.files.get('A/B/C/DEEP.BIN'), bigBuf);
	for (let i = 0; i < 25; i++) {
		const key = `MANY/F${String(i).padStart(2, '0')}.TXT`;
		assert.equal(new TextDecoder().decode(parsed.files.get(key)), `entry-${i}`);
	}
});

test('trySynthesizeBuiltinVirtualDisk and virtualFatManifestUrlFor resolve extras disks', () => {
	const net = trySynthesizeBuiltinVirtualDisk('/vibedos-extras/vibeos-net-tools.img');
	assert.ok(net && net.byteLength === 2_621_440);
	assert.equal(trySynthesizeBuiltinVirtualDisk('/scripts/v86/images/msdos4.img'), null);
	assert.equal(
		virtualFatManifestUrlFor('/vibedos-disks/win101-extras.img'),
		'/vibedos-disks/win101-extras.manifest.json'
	);
	assert.equal(
		virtualFatManifestUrlFor('/custom/disk.manifest.json'),
		'/custom/disk.manifest.json'
	);
});
