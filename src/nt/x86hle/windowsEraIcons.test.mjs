import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { getWindowsEraIcon } = await import('./kernelDesktop.ts');
const { extractWinIconGroups, extractPePrimaryIcon, pickWinIconImage, decodeWinIconImage } = await import('./peIconExtractor.ts');
const { readExeIconImage } = await import('../../dom/vmExeIcons.ts');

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

// Minimal PE32 binary with a single .rsrc section holding one RT_GROUP_ICON and two 32x32 4bpp
// RT_ICON images: an 8-color EGA green icon first and a 16-color VGA cyan icon second, matching
// Windows NT 3.1 / 3.51 NOTEPAD.EXE.
function makePeWithEgaAndVgaIcons() {
	const makeColored4bpp = (r, g, b) => {
		const dib = makeIconDib(false);
		// palette entry 1 (BGRX)
		dib.set([b, g, r, 0], 40 + 4);
		return dib;
	};
	const egaGreen = makeColored4bpp(0, 255, 0);
	const vgaCyan = makeColored4bpp(0, 255, 255);
	const grp = new Uint8Array(6 + 2 * 14);
	const gv = new DataView(grp.buffer);
	gv.setUint16(2, 1, true);
	gv.setUint16(4, 2, true);
	for (const [i, [colors, id, len]] of [
		[8, 2, egaGreen.length],
		[16, 3, vgaCyan.length],
	].entries()) {
		grp.set([32, 32, colors, 0], 6 + i * 14);
		gv.setUint16(6 + i * 14 + 4, 1, true);
		gv.setUint16(6 + i * 14 + 6, 4, true);
		gv.setUint32(6 + i * 14 + 8, len, true);
		gv.setUint16(6 + i * 14 + 12, id, true);
	}

	const rsrcRva = 0x1000;
	const rsrcOff = 0x200;
	const peOff = 0x80;
	const rsrc = new Uint8Array(0x1000);
	const rv = new DataView(rsrc.buffer);
	const writeDir = (off, entries) => {
		rv.setUint16(off + 14, entries.length, true);
		for (let i = 0; i < entries.length; i++) {
			rv.setUint32(off + 16 + i * 8, entries[i][0], true);
			rv.setUint32(off + 16 + i * 8 + 4, entries[i][1], true);
		}
	};
	const writeDataEntry = (off, relDataOff, size) => {
		rv.setUint32(off, rsrcRva + relDataOff, true);
		rv.setUint32(off + 4, size, true);
	};

	// Root directory (offset 0): RT_ICON (3) -> 0x40, RT_GROUP_ICON (14) -> 0x80
	writeDir(0x00, [
		[3, 0x80000040],
		[14, 0x80000080],
	]);
	// RT_ICON name dir (0x40): id 2 -> lang dir 0xc0, id 3 -> lang dir 0xe0
	writeDir(0x40, [
		[2, 0x800000c0],
		[3, 0x800000e0],
	]);
	// RT_GROUP_ICON name dir (0x80): id 1 -> lang dir 0x100
	writeDir(0x80, [[1, 0x80000100]]);
	// Language dirs -> data entries
	writeDir(0xc0, [[0x0409, 0x140]]);
	writeDir(0xe0, [[0x0409, 0x150]]);
	writeDir(0x100, [[0x0409, 0x160]]);
	// Payloads inside .rsrc
	const egaOff = 0x200;
	const vgaOff = 0x600;
	const grpOff = 0xa00;
	rsrc.set(egaGreen, egaOff);
	rsrc.set(vgaCyan, vgaOff);
	rsrc.set(grp, grpOff);
	writeDataEntry(0x140, egaOff, egaGreen.length);
	writeDataEntry(0x150, vgaOff, vgaCyan.length);
	writeDataEntry(0x160, grpOff, grp.length);

	const pe = new Uint8Array(rsrcOff + rsrc.length);
	const pv = new DataView(pe.buffer);
	pe.set([0x4d, 0x5a], 0);
	pv.setUint32(0x3c, peOff, true);
	pe.set([0x50, 0x45, 0x00, 0x00], peOff);
	pv.setUint16(peOff + 4, 0x014c, true); // i386
	pv.setUint16(peOff + 6, 1, true); // 1 section
	pv.setUint16(peOff + 20, 0xe0, true); // optional header size
	pv.setUint16(peOff + 22, 0x0102, true); // executable
	const opt = peOff + 24;
	pv.setUint16(opt, 0x010b, true); // PE32
	pv.setUint32(opt + 56, 0x2000, true); // SizeOfImage
	pv.setUint32(opt + 60, rsrcOff, true); // SizeOfHeaders
	pv.setUint32(opt + 92, 16, true); // NumberOfRvaAndSizes
	pv.setUint32(opt + 96 + 16, rsrcRva, true); // Resource dir RVA
	pv.setUint32(opt + 96 + 20, rsrc.length, true); // Resource dir size
	const sec = opt + 0xe0;
	pe.set([0x2e, 0x72, 0x73, 0x72, 0x63], sec); // ".rsrc"
	pv.setUint32(sec + 8, rsrc.length, true);
	pv.setUint32(sec + 12, rsrcRva, true);
	pv.setUint32(sec + 16, rsrc.length, true);
	pv.setUint32(sec + 20, rsrcOff, true);
	pe.set(rsrc, rsrcOff);
	return pe;
}

test('PE icon extractors prefer 16-color VGA over 8-color EGA when both are 32x32 4bpp', async () => {
	const pe = makePeWithEgaAndVgaIcons();

	const primary = extractPePrimaryIcon(pe);
	assert.ok(primary && primary.rgba);
	assert.deepEqual([...primary.rgba.subarray(4, 8)], [0, 255, 255, 255]);

	const raw = await readExeIconImage({
		size: pe.length,
		readRange: async (off, len) => pe.subarray(off, off + len),
	});
	assert.ok(raw && raw.kind === 'dib');
	const decoded = decodeWinIconImage(raw.bytes);
	assert.ok(decoded);
	assert.deepEqual([...decoded.rgba.subarray(4, 8)], [0, 255, 255, 255]);
});

function decodeRgbaPng(png) {
	assert.equal(png.toString('latin1', 1, 4), 'PNG');
	const width = png.readUInt32BE(16);
	const height = png.readUInt32BE(20);
	const idatParts = [];
	let off = 8;
	while (off + 8 <= png.length) {
		const len = png.readUInt32BE(off);
		const type = png.toString('latin1', off + 4, off + 8);
		if (type === 'IDAT') idatParts.push(png.subarray(off + 8, off + 8 + len));
		off += 12 + len;
	}
	const raw = zlib.inflateSync(Buffer.concat(idatParts));
	const stride = 1 + width * 4;
	const rgba = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		assert.equal(raw[y * stride], 0);
		rgba.set(raw.subarray(y * stride + 1, (y + 1) * stride), y * width * 4);
	}
	return { width, height, rgba };
}

test('WinNT 3.1 and 3.51 Notepad sidecar icons use the authentic cyan/grey/white VGA palette (not EGA green)', () => {
	for (const [sidecar, exePath] of [
		['winnt31.icons.br', '/winnt/notepad.exe'],
		['winnt35.icons.br', '/winnt35/notepad.exe'],
	]) {
		const path = join(publicDir, 'vibedos-states/sidecars', sidecar);
		assert.ok(existsSync(path), `missing ${path}`);
		const pack = JSON.parse(zlib.brotliDecompressSync(readFileSync(path)).toString('utf8'));
		const idx = pack.icons[exePath];
		assert.ok(typeof idx === 'number' && idx >= 0, `${sidecar} missing ${exePath}`);
		const { width, height, rgba } = decodeRgbaPng(Buffer.from(pack.pngs[idx], 'base64'));
		assert.equal(width, 32);
		assert.equal(height, 32);
		let cyan = 0;
		let grey = 0;
		let egaGreen = 0;
		for (let i = 0; i < rgba.length; i += 4) {
			if (rgba[i + 3] === 0) continue;
			const [r, g, b] = [rgba[i], rgba[i + 1], rgba[i + 2]];
			if (r === 0 && g === 255 && b === 255) cyan++;
			if (r === g && g === b && r > 0 && r < 255) grey++;
			if (r === 0 && g === 255 && b === 0) egaGreen++;
		}
		assert.ok(cyan > 100, `${sidecar} ${exePath} should have cyan cover pixels (got ${cyan})`);
		assert.ok(grey > 50, `${sidecar} ${exePath} should have grey page/shading pixels (got ${grey})`);
		assert.equal(egaGreen, 0, `${sidecar} ${exePath} must not contain EGA green pixels (got ${egaGreen})`);
	}
});
