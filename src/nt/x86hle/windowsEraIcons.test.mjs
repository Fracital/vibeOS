import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { getWindowsEraIcon } = await import('./kernelDesktop.ts');
const { extractWinIconGroups, pickWinIconImage, decodeWinIconImage } = await import('./peIconExtractor.ts');

const publicDir = join(import.meta.dirname, '../../../public');

// every member of WindowsEraIconRole
const ROLES = [
	'computer', 'network', 'recycle-bin', 'folder', 'folder-open', 'folder-documents', 'file-manager',
	'progman', 'progman-group', 'control-panel', 'printer', 'clipboard', 'terminal', 'notepad', 'write',
	'paint', 'calc', 'calendar', 'cardfile', 'clock', 'charmap', 'games', 'solitaire', 'minesweeper',
	'hearts', 'skifree', 'regedit', 'taskmgr', 'setup', 'browser', 'media', 'volume', 'help', 'run',
	'shutdown', 'info', 'executable', 'document', 'drive', 'start-flag', 'accessories', 'system-tools',
	'theme', 'desktop',
];

test('classic era icons resolve to extracted PNGs at the requested native size', () => {
	for (const era of ['win31', 'win95', 'win98', 'winme', 'winnt4', 'win2k']) {
		for (const role of ROLES) {
			for (const size of [16, 32]) {
				const url = getWindowsEraIcon(era, role, size);
				assert.ok(url.startsWith(`/icons/windows-real/${era}/`), `${era} ${role} -> ${url}`);
				const file = join(publicDir, url);
				assert.ok(existsSync(file), `${era} ${role} ${size}: missing ${url}`);
				const png = readFileSync(file);
				assert.equal(png.toString('latin1', 1, 4), 'PNG');
				const width = png.readUInt32BE(16);
				const expected = era === 'win31' ? 32 : role === 'start-flag' ? 16 : size;
				assert.equal(width, expected, `${url} is ${width}px`);
			}
		}
	}
});

// 32x32 4 bpp icon: BITMAPINFOHEADER (height doubled for the AND mask), 16-entry palette,
// XOR rows bottom-up, then the AND mask; the top-left pixel is masked, the rest index 1
function makeIconDib(invertTopLeft = false) {
	const dib = new Uint8Array(40 + 64 + 512 + 128);
	const view = new DataView(dib.buffer);
	view.setUint32(0, 40, true);
	view.setInt32(4, 32, true);
	view.setInt32(8, 64, true);
	view.setUint16(12, 1, true);
	view.setUint16(14, 4, true);
	dib.set([0, 0, 0x80, 0], 40 + 4);
	dib.fill(0x11, 104, 104 + 512);
	if (!invertTopLeft) dib[104 + 31 * 16] = 0x01;
	dib[104 + 512 + 31 * 4] = 0x80;
	return dib;
}

test('decodeWinIconImage keeps palette colors exact and turns the AND mask into alpha 0', () => {
	const img = decodeWinIconImage(makeIconDib(), 7, 16);
	assert.equal(img.width, 32);
	assert.equal(img.bitCount, 4);
	assert.equal(img.colorCount, 16);
	assert.deepEqual([...img.rgba.subarray(0, 4)], [0, 0, 0, 0]);
	assert.deepEqual([...img.rgba.subarray(4, 8)], [128, 0, 0, 255]);
	assert.equal(img.invertedPixels, 0);
	assert.equal(decodeWinIconImage(makeIconDib(true), 7, 16).invertedPixels, 1);
});

test('extractWinIconGroups reads NE RT_GROUP_ICON in table order and prefers the 16-color image', () => {
	// minimal NE module: MZ stub, NE header, resource table with one RT_GROUP_ICON and
	// two RT_ICON images (8-color EGA and 16-color VGA) at the same size and depth
	const ega = makeIconDib(true);
	const vga = makeIconDib(false);
	const grp = new Uint8Array(6 + 2 * 14);
	const gv = new DataView(grp.buffer);
	gv.setUint16(2, 1, true);
	gv.setUint16(4, 2, true);
	for (const [i, [colors, id]] of [[8, 1], [16, 2]].entries()) {
		grp.set([32, 32, colors, 0], 6 + i * 14);
		gv.setUint16(6 + i * 14 + 4, 1, true);
		gv.setUint16(6 + i * 14 + 6, 4, true);
		gv.setUint32(6 + i * 14 + 8, ega.length, true);
		gv.setUint16(6 + i * 14 + 12, id, true);
	}
	const ne = 0x40;
	const rsrc = ne + 0x40;
	const tableLen = 2 + (8 + 12) * 2 + 2;
	const dataStart = 0x200;
	const bytes = new Uint8Array(dataStart + 0x400 + 0x400 + 0x200);
	const v = new DataView(bytes.buffer);
	bytes.set([0x4d, 0x5a]);
	v.setUint32(0x3c, ne, true);
	bytes.set([0x4e, 0x45], ne);
	v.setUint16(ne + 0x24, rsrc - ne, true);
	for (const off of [0x26, 0x28, 0x2a, 0x04]) v.setUint16(ne + off, rsrc - ne + tableLen, true);
	v.setUint16(ne + 0x2c, 0, true);
	v.setUint16(rsrc, 9, true);
	let p = rsrc + 2;
	const entries = [
		[0x8003, [[dataStart >> 9, 0x8001, ega], [(dataStart + 0x400) >> 9, 0x8002, vga]]],
		[0x800e, [[(dataStart + 0x800) >> 9, 0x8001, grp]]],
	];
	for (const [type, list] of entries) {
		v.setUint16(p, type, true);
		v.setUint16(p + 2, list.length, true);
		p += 8;
		for (const [off, id, data] of list) {
			v.setUint16(p, off, true);
			v.setUint16(p + 2, Math.ceil(data.length / 512), true);
			v.setUint16(p + 6, id, true);
			bytes.set(data, off << 9);
			p += 12;
		}
	}
	const groups = extractWinIconGroups(bytes);
	assert.equal(groups.length, 1);
	assert.equal(groups[0].index, 0);
	assert.equal(groups[0].images.length, 2);
	const picked = pickWinIconImage(groups[0], 32, 4);
	assert.equal(picked.colorCount, 16);
	assert.equal(picked.resourceId, 2);
});
