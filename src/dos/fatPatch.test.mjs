import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { FatVolume, iniEnsureValue, patchWin9xHighMemory } = await import('./fatPatch.ts');

const SECTOR = 512;

function memIo(img) {
	return {
		readSectors: (lba, count) => img.slice(lba * SECTOR, (lba + count) * SECTOR),
		writeSectors: (lba, data) => img.set(data, lba * SECTOR),
	};
}

// Builds an MBR disk with one FAT12 or FAT16 partition at LBA 63 holding `files`
// ({ path: 'WINDOWS\\SYSTEM.INI', data }). Directories are created on the way; each file and
// directory gets a contiguous chain.
function buildDisk({ totalSectors, spc, fat16, files }) {
	const partLba = 63;
	const img = new Uint8Array((partLba + totalSectors) * SECTOR);
	const dv = new DataView(img.buffer);
	img[510] = 0x55;
	img[511] = 0xAA;
	img[446 + 4] = fat16 ? 0x0E : 0x01;
	dv.setUint32(446 + 8, partLba, true);
	dv.setUint32(446 + 12, totalSectors, true);
	const b = partLba * SECTOR;
	const reserved = 1;
	const rootEntries = 224;
	const clustersGuess = Math.floor(totalSectors / spc);
	const fatSectors = Math.ceil(((fat16 ? 2 : 1.5) * (clustersGuess + 2)) / SECTOR);
	img[b] = 0xEB;
	img[b + 1] = 0x3C;
	img[b + 2] = 0x90;
	dv.setUint16(b + 11, SECTOR, true);
	img[b + 13] = spc;
	dv.setUint16(b + 14, reserved, true);
	img[b + 16] = 2;
	dv.setUint16(b + 17, rootEntries, true);
	dv.setUint16(b + 19, totalSectors < 0x10000 ? totalSectors : 0, true);
	if (totalSectors >= 0x10000) dv.setUint32(b + 32, totalSectors, true);
	img[b + 21] = 0xF8;
	dv.setUint16(b + 22, fatSectors, true);
	img[b + 510] = 0x55;
	img[b + 511] = 0xAA;
	const fatLba = partLba + reserved;
	const rootLba = fatLba + 2 * fatSectors;
	const dataLba = rootLba + Math.ceil((rootEntries * 32) / SECTOR);
	const clusterBytes = spc * SECTOR;
	let nextCluster = 2;
	const setFat = (cl, v) => {
		for (let f = 0; f < 2; f++) {
			const base = (fatLba + f * fatSectors) * SECTOR;
			if (fat16) {
				dv.setUint16(base + cl * 2, v, true);
			} else {
				const o = base + cl + (cl >>> 1);
				const cur = img[o] | (img[o + 1] << 8);
				const nv = cl & 1 ? (cur & 0x000F) | ((v & 0xFFF) << 4) : (cur & 0xF000) | (v & 0xFFF);
				img[o] = nv & 0xFF;
				img[o + 1] = nv >>> 8;
			}
		}
	};
	setFat(0, fat16 ? 0xFFF8 : 0xFF8);
	setFat(1, fat16 ? 0xFFFF : 0xFFF);
	const alloc = (bytes) => {
		const n = Math.max(1, Math.ceil(bytes / clusterBytes));
		const first = nextCluster;
		for (let i = 0; i < n; i++) setFat(first + i, i + 1 < n ? first + i + 1 : fat16 ? 0xFFFF : 0xFFF);
		nextCluster += n;
		return first;
	};
	const clusterOff = (cl) => (dataLba + (cl - 2) * spc) * SECTOR;
	const dirs = new Map([['', { off: rootLba * SECTOR, used: 0 }]]);
	const addEntry = (dirKey, name83, attr, cluster, size) => {
		const d = dirs.get(dirKey);
		const o = d.off + d.used * 32;
		for (let i = 0; i < 11; i++) img[o + i] = name83.charCodeAt(i);
		img[o + 11] = attr;
		dv.setUint16(o + 26, cluster, true);
		dv.setUint32(o + 28, size, true);
		d.used++;
	};
	const short = (n) => {
		const [base, ext = ''] = n.split('.');
		return base.padEnd(8, ' ') + ext.padEnd(3, ' ');
	};
	for (const f of files) {
		const parts = f.path.split('\\');
		let key = '';
		for (let i = 0; i < parts.length - 1; i++) {
			const sub = key ? `${key}\\${parts[i]}` : parts[i];
			if (!dirs.has(sub)) {
				const cl = alloc(clusterBytes);
				addEntry(key, short(parts[i]), 0x10, cl, 0);
				dirs.set(sub, { off: clusterOff(cl), used: 0 });
			}
			key = sub;
		}
		const cl = f.data.length > 0 ? alloc(f.data.length) : 0;
		if (cl) img.set(f.data, clusterOff(cl));
		addEntry(key, short(parts[parts.length - 1]), 0x20, cl, f.data.length);
	}
	return img;
}

const enc = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));
const dec = (b) => String.fromCharCode(...b);

const SYSTEM_INI = '[boot]\r\nshell=Explorer.exe\r\n\r\n[386Enh]\r\nebios=*ebios\r\n\r\n[vcache]\r\n\r\n[Password Lists]\r\n';

function win98Disk(opts) {
	return buildDisk({
		...opts,
		files: [
			{ path: 'MSDOS.SYS', data: enc('[Paths]\r\nWinDir=C:\\WINDOWS\r\nWinBootDir=C:\\WINDOWS\r\n') },
			{ path: 'WINDOWS\\SYSTEM\\VMM32.VXD', data: enc('MZ') },
			{ path: 'WINDOWS\\SYSTEM.INI', data: enc(SYSTEM_INI) },
		],
	});
}

test('iniEnsureValue inserts into an existing section and keeps CRLF', () => {
	const out = iniEnsureValue(SYSTEM_INI, 'vcache', 'MaxFileCache', '262144');
	assert.match(out, /\[vcache\]\r\nMaxFileCache=262144\r\n\r\n\[Password Lists\]/);
	assert.equal(iniEnsureValue(out, 'VCACHE', 'maxfilecache', '1'), out);
	const appended = iniEnsureValue('[boot]\nx=1\n', 'vcache', 'MaxFileCache', '1');
	assert.equal(appended, '[boot]\nx=1\n\n[vcache]\nMaxFileCache=1\n');
	const enh = iniEnsureValue(SYSTEM_INI, '386Enh', 'MaxPhysPage', '40000');
	assert.match(enh, /ebios=\*ebios\r\nMaxPhysPage=40000\r\n\r\n\[vcache\]/);
});

for (const [label, geom] of [
	['FAT16', { totalSectors: 32768, spc: 4, fat16: true }],
	['FAT12', { totalSectors: 2880, spc: 1, fat16: false }],
]) {
	test(`patchWin9xHighMemory edits SYSTEM.INI on ${label}`, () => {
		const img = win98Disk(geom);
		const io = memIo(img);
		const vol = FatVolume.open(io);
		assert.equal(vol.fatType, geom.fat16 ? 16 : 12);
		assert.equal(patchWin9xHighMemory(io, 256).applied, false);
		const r = patchWin9xHighMemory(io, 3584);
		assert.equal(r.applied, true, r.reason);
		const text = dec(FatVolume.open(io).readFile('WINDOWS\\SYSTEM.INI'));
		assert.match(text, /\[vcache\]\r\nMaxFileCache=262144\r\n/);
		assert.match(text, /\[386Enh\]\r\nebios=\*ebios\r\nMaxPhysPage=40000\r\n/);
		assert.equal(patchWin9xHighMemory(io, 3584).reason, 'already set');
		// the other files are untouched
		assert.equal(dec(FatVolume.open(io).readFile('WINDOWS\\SYSTEM\\VMM32.VXD')), 'MZ');
	});
}

test('rewriteFile grows across clusters, then shrinks and frees the tail', () => {
	const img = win98Disk({ totalSectors: 2880, spc: 1, fat16: false });
	const io = memIo(img);
	const vol = FatVolume.open(io);
	const big = new Uint8Array(1800).map((_, i) => 65 + (i % 26));
	assert.equal(vol.rewriteFile('WINDOWS\\SYSTEM.INI', big), true);
	const v2 = FatVolume.open(io);
	assert.deepEqual(v2.readFile('windows\\system.ini'), big);
	const slot = v2.find('WINDOWS\\SYSTEM.INI');
	const chain = v2.chain(slot.cluster);
	assert.equal(chain.length, 4);
	assert.equal(v2.rewriteFile('WINDOWS\\SYSTEM.INI', enc('[x]\r\n')), true);
	const v3 = FatVolume.open(io);
	assert.equal(dec(v3.readFile('WINDOWS\\SYSTEM.INI')), '[x]\r\n');
	for (const cl of chain.slice(1)) assert.equal(v3.readFat(cl), 0);
});

test('patchWin9xHighMemory leaves non-9x and non-FAT disks alone', () => {
	const dos = buildDisk({
		totalSectors: 2880,
		spc: 1,
		fat16: false,
		files: [{ path: 'WINDOWS\\SYSTEM.INI', data: enc(SYSTEM_INI) }],
	});
	const before = dos.slice();
	assert.equal(patchWin9xHighMemory(memIo(dos), 2048).reason, 'not Windows 9x');
	assert.deepEqual(dos, before);
	assert.equal(patchWin9xHighMemory(memIo(new Uint8Array(64 * SECTOR)), 2048).reason, 'no FAT volume');
});
