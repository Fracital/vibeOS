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

const fe = await import('./fontEngine.ts');
const { GdiEngine } = await import('./x86hle/gdi.ts');
await fe.initFontEngine();

function realize(era, faceName, height, weight = 400, extra = {}) {
	const ctx = new fe.FontContext();
	ctx.setEra(era);
	return ctx.realize({ height, weight, faceName, ...extra });
}

// [era, face, lfHeight, weight, text, face id, width, advances, tmHeight, tmAscent, tmDescent,
//  tmInternalLeading, tmExternalLeading, tmAveCharWidth]
const KNOWN = [
	['win31', 'System', 0, 700, 'Hello, World!', 'system-bold', 85, '10,8,4,4,8,4,4,14,8,5,4,8,4', 16, 13, 3, 3, 0, 7],
	['win9x', 'MS Sans Serif', -11, 400, 'Hello, World!', 'ms-sans-serif-regular', 61, '8,6,2,2,6,3,3,11,6,3,2,6,3', 13, 11, 2, 2, 0, 5],
	['win31', 'Fixedsys', 0, 400, 'C:\\WINDOWS', 'fixedsys-regular', 80, '8,8,8,8,8,8,8,8,8,8', 15, 12, 3, 3, 0, 8],
	['win31', 'Terminal', 12, 400, 'Hello', 'terminal-regular', 40, '8,8,8,8,8', 12, 10, 2, 0, 0, 8],
	['win2k', 'Tahoma', -11, 400, 'Hello, World!', 'tahoma-regular', 62, '7,6,2,2,6,4,3,10,6,4,2,6,4', 13, 11, 2, 2, 0, 5],
	['win2k', 'Tahoma', -11, 700, 'Hello, World!', 'tahoma-bold', 74, '8,7,3,3,7,5,3,11,7,5,3,7,5', 13, 11, 2, 2, 0, 6],
	['win2k', 'Arial', -13, 400, 'The quick brown fox', 'arial-regular', 114, '8,7,7,4,7,7,3,6,6,4,7,4,7,9,7,4,4,7,6', 15, 12, 3, 2, 0, 6],
	['win2k', 'Times New Roman', -16, 400, 'The quick brown fox', 'times-new-roman-regular', 134, '10,8,7,4,8,8,4,7,8,4,8,5,8,12,8,4,5,8,8', 17, 14, 3, 1, 1, 6],
	['win2k', 'Courier New', -13, 400, 'Hello', 'courier-new-regular', 40, '8,8,8,8,8', 15, 11, 4, 2, 0, 8],
	['winxp', 'Trebuchet MS', -13, 700, 'My Computer', 'trebuchet-ms-bold', 78, '10,7,3,7,8,11,8,7,5,7,5', 15, 12, 3, 2, 0, 6],
	['winxp', 'Lucida Console', -13, 400, 'Hello', 'lucida-console-regular', 40, '8,8,8,8,8', 13, 10, 3, 0, 0, 8],
	['win7', 'Segoe UI', -12, 400, 'Hello, World!', 'segoe-ui-regular', 69, '9,6,3,3,7,3,3,11,7,4,3,7,3', 16, 13, 3, 4, 0, 6],
	['win7', 'Calibri', -15, 400, 'Hello, World!', 'calibri-regular', 79, '9,7,3,3,8,4,3,13,8,5,3,8,5', 18, 14, 4, 3, 0, 8],
	['win7', 'Consolas', -15, 400, 'Hello', 'consolas-regular', 40, '8,8,8,8,8', 20, 16, 4, 5, 0, 8],
];

test('era fonts measure known strings with the Windows metrics', () => {
	for (const [era, face, h, w, text, id, width, advances, tmH, asc, desc, il, el, avg] of KNOWN) {
		const f = realize(era, face, h, w);
		const label = `${era} ${face} ${h}`;
		assert.equal(f.face.id, id, label);
		const m = f.measure(text);
		assert.equal(m.width, width, label);
		assert.equal(m.advances.join(','), advances, label);
		assert.equal(f.tm.tmHeight, tmH, label);
		assert.equal(f.tm.tmAscent, asc, label);
		assert.equal(f.tm.tmDescent, desc, label);
		assert.equal(f.tm.tmInternalLeading, il, label);
		assert.equal(f.tm.tmExternalLeading, el, label);
		assert.equal(f.tm.tmAveCharWidth, avg, label);
	}
});

test('free metric clones keep the advance widths of Arial, Times New Roman, Courier New and Segoe UI', () => {
	const units = (face, ch) => {
		const f = realize('win7', face, -2048).face;
		return f.advanceUnits(f.glyphIndex(ch.charCodeAt(0)));
	};
	// published advance widths in 2048 units per em
	assert.equal(units('Arial', 'a'), 1139);
	assert.equal(units('Arial', 'W'), 1933);
	assert.equal(units('Times New Roman', 'a'), 909);
	assert.equal(units('Courier New', 'm'), 1229);
	assert.equal(units('Segoe UI', 'a'), 1042);
	assert.equal(units('Segoe UI', 'W'), 1913);
	assert.equal(units('Lucida Console', 'W'), 1234);
	assert.equal(units('Consolas', 'W'), 1126);
});

test('Marlett, Wingdings and Webdings draw every code without tofu boxes', () => {
	const ranges = {
		Marlett: [...'0123456789abcdefghijklmnopqrstuvwxy'].map((c) => c.charCodeAt(0)),
		Wingdings: Array.from({ length: 0xdf }, (_, i) => 0x21 + i),
		'Wingdings 2': Array.from({ length: 0xdf }, (_, i) => 0x21 + i),
		'Wingdings 3': Array.from({ length: 0xdf }, (_, i) => 0x21 + i),
		Webdings: Array.from({ length: 0xdf }, (_, i) => 0x21 + i),
	};
	for (const [face, codes] of Object.entries(ranges)) {
		const f = realize('win2k', face, -16);
		assert.equal(f.face.family, face);
		assert.equal(f.tm.tmCharSet, fe.SYMBOL_CHARSET, face);
		for (const code of codes) {
			const gid = f.glyphIndex(code);
			assert.notEqual(gid, 0, `${face} 0x${code.toString(16)} maps to .notdef`);
			const g = f.glyph(gid);
			assert.ok(g && g.alpha.some((a) => a > 0), `${face} 0x${code.toString(16)} renders empty`);
		}
		// W calls may pass the private-use form 0xf0xx
		assert.equal(f.glyphIndex(0xf000 | codes[0]), f.glyphIndex(codes[0]));
	}
});

test('LOGFONT names resolve per era like the Windows font mapper', () => {
	assert.equal(realize('win9x', 'MS Shell Dlg', -11).face.family, 'MS Sans Serif');
	const shellDlg2k = realize('win2k', 'MS Shell Dlg', -11);
	assert.equal(shellDlg2k.face.family, 'MS Sans Serif');
	assert.equal(shellDlg2k.faceName, 'Microsoft Sans Serif');
	assert.equal(realize('win2k', 'MS Shell Dlg 2', -11).face.family, 'Tahoma');
	assert.equal(realize('win9x', 'MS Shell Dlg 2', -11).face.family, 'MS Sans Serif');
	assert.equal(realize('winxp', 'Segoe UI', -12).face.family, 'Tahoma');
	assert.equal(realize('win2k', 'Consolas', -13).face.family, 'Lucida Console');
	assert.equal(realize('win7', 'Segoe UI Semibold', -12).face.id, 'segoe-ui-semibold');
	assert.equal(realize('win2k', '', -13, 400, { pitchAndFamily: 0x31 }).face.family, 'Courier New');
	assert.equal(realize('win31', '', 0).face.family, 'System');
	// no bold Marlett exists: emboldening is simulated and widens each advance
	const marlett = realize('win2k', 'Marlett', -13, 700);
	assert.equal(marlett.boldSim, 1);
});

test('aliased text below 15 ppem on 2000/XP, smoothed text from Windows 7 on', () => {
	assert.equal(realize('win2k', 'Tahoma', -11).mono, true);
	assert.equal(realize('winxp', 'Tahoma', -16).mono, false);
	assert.equal(realize('win9x', 'Arial', -24).mono, true);
	assert.equal(realize('win7', 'Segoe UI', -12).mono, false);
	assert.equal(realize('win7', 'MS Sans Serif', -11).mono, true);
	assert.equal(realize('win7', 'Segoe UI', -12, 400, { quality: 3 }).mono, true);
});

test('kerning pairs come from the kern table scaled to the font size', () => {
	const pairs = realize('win2k', 'Arial', -2048).kerningPairs();
	const av = pairs.find((p) => p.first === 0x41 && p.second === 0x56);
	assert.ok(av, 'Arial has an A V pair');
	assert.ok(av.amount < 0);
	assert.equal(realize('win2k', 'Tahoma', -11).kerningPairs().length, 0);
});

test('VFNT and TrueType export round trips keep cmap, advances and outlines', () => {
	const arial = realize('win2k', 'Arial', -13).face;
	const [copy] = fe.decodeVfnt(fe.encodeVfnt([arial]));
	assert.equal(copy.numGlyphs, arial.numGlyphs);
	assert.deepEqual([...copy.advances], [...arial.advances]);
	const g = arial.glyphIndex(0x42);
	assert.deepEqual([...copy.outline(g).xs], [...arial.outline(g).xs]);

	const ttf = fe.exportTrueType(arial);
	const [parsed] = fe.parseTrueType(ttf);
	assert.equal(parsed.family, 'Arial');
	assert.equal(parsed.metrics.upem, 2048);
	assert.equal(parsed.glyphIndex(0x42), g);
	assert.equal(parsed.advanceUnits(g), arial.advanceUnits(g));
	assert.equal(parsed.outline(g).xs.length, arial.outline(g).xs.length);
	assert.ok(parsed.kerning.size > 0);
});

test('AddFontMemResourceEx makes a private face resolvable and enumerable', () => {
	const calibri = realize('win7', 'Calibri', -15).face;
	const ctx = new fe.FontContext();
	ctx.setEra('win2k');
	assert.equal(ctx.realize({ height: -15, faceName: 'Calibri' }).face.family, 'Arial');
	const res = ctx.addFontMemResource(fe.exportTrueType(calibri));
	assert.equal(res.count, 1);
	assert.notEqual(res.handle, 0);
	const f = ctx.realize({ height: -15, faceName: 'Calibri' });
	assert.equal(f.face.family, 'Calibri');
	assert.equal(f.measure('Hello, World!').width, 79);
	assert.ok(ctx.enumerate('calibri').length >= 1);
	assert.equal(ctx.removeFontMemResource(res.handle), true);
	assert.equal(ctx.realize({ height: -15, faceName: 'Calibri' }).face.family, 'Arial');
});

test('enumeration lists the era families with raster and TrueType types', () => {
	const ctx = new fe.FontContext();
	ctx.setEra('win31');
	const names31 = new Set(ctx.enumerate().map((e) => e.family));
	assert.ok(names31.has('System') && names31.has('Arial') && names31.has('Wingdings'));
	assert.ok(!names31.has('Tahoma') && !names31.has('Segoe UI'));
	ctx.setEra('win7');
	const all = ctx.enumerate();
	const byName = new Map(all.map((e) => [e.family, e]));
	assert.equal(byName.get('Segoe UI').fontType, fe.TRUETYPE_FONTTYPE);
	assert.equal(byName.get('MS Sans Serif').fontType, fe.RASTER_FONTTYPE);
	assert.equal(ctx.enumerate('ms sans serif').length, 3);
	const elf = fe.encodeEnumLogFontEx(byName.get('Tahoma'), true);
	assert.equal(elf.length, 348);
	assert.equal(fe.encodeNewTextMetricEx(byName.get('Tahoma').font, true).length, 100);
	assert.equal(fe.encodeNewTextMetricEx(byName.get('Tahoma').font, false).length, 96);
});

test('GDI text calls run through the engine', () => {
	const gdi = new GdiEngine();
	gdi.setCompatProfile('win2k');
	const hdc = gdi.createCompatibleDc(0);
	gdi.selectObject(hdc, gdi.createCompatibleBitmap(hdc, 200, 40));
	gdi.selectObject(hdc, gdi.createFont(-11, 0, 400, false, false, 'Tahoma'));
	assert.deepEqual(gdi.getTextExtent(hdc, 'Hello, World!'), { cx: 62, cy: 13 });
	assert.deepEqual(gdi.getCharWidths(hdc, 0x41, 0x43), [7, 6, 7]);
	assert.equal(gdi.getTextFaceName(hdc), 'Tahoma');
	const abc = gdi.getCharAbcWidths(hdc, [0x41], false)[0];
	assert.equal(abc.a + abc.b + abc.c, 7);

	gdi.getDc(hdc).textColor = 0x0000ff;
	gdi.textOut(hdc, 0, 0, 'Hi');
	let ink = 0;
	let maxX = 0;
	for (let y = 0; y < 13; y++) {
		for (let x = 0; x < 40; x++) {
			if (gdi.getPixel(hdc, x, y) === 0x0000ff) {
				ink++;
				maxX = Math.max(maxX, x);
			}
		}
	}
	assert.ok(ink > 10, `expected glyph ink, got ${ink}`);
	assert.ok(maxX < 11, 'Hi stays inside its advance');

	const otm = gdi.getOutlineTextMetricsBytes(hdc, true);
	assert.equal(new DataView(otm.buffer).getUint32(0, true), otm.length);
	assert.equal(new DataView(otm.buffer).getUint32(96, true), 2048);
	const gm = gdi.getGlyphOutline(hdc, 0x41, fe.GGO_METRICS, false, null);
	assert.equal(gm.cellIncX, 7);
	assert.ok(gm.blackBoxX >= 5 && gm.blackBoxY >= 7);
	const bmp = gdi.getGlyphOutline(hdc, 0x41, fe.GGO_BITMAP, false, null);
	assert.equal(bmp.data.length, 4 * bmp.blackBoxY);
	const native = gdi.getGlyphOutline(hdc, 0x41, fe.GGO_NATIVE, false, null);
	assert.equal(new DataView(native.data.buffer).getUint32(4, true), 24);

	gdi.selectObject(hdc, gdi.createFont(-11, 0, 400, false, false, 'MS Sans Serif'));
	assert.equal(gdi.getOutlineTextMetricsBytes(hdc, true), null);
});

test('12px mono GGO_BITMAP glyphs keep continuous vertical stems and bars', () => {
	const gdi = new GdiEngine();
	gdi.setCompatProfile('winxp');
	const hdc = gdi.createCompatibleDc(0);
	gdi.selectObject(hdc, gdi.createFont(-12, 0, 400, false, false, 'Tahoma'));

	const bitmapRows = (ch) => {
		const res = gdi.getGlyphOutline(hdc, ch.charCodeAt(0), fe.GGO_BITMAP, false, null);
		assert.ok(res && res.data.length > 0, `expected GGO_BITMAP data for '${ch}'`);
		const stride = ((res.blackBoxX + 31) >> 5) * 4;
		const rows = [];
		for (let y = 0; y < res.blackBoxY; y++) {
			let row = '';
			for (let x = 0; x < res.blackBoxX; x++) {
				row += (res.data[y * stride + (x >> 3)] & (0x80 >> (x & 7))) ? '#' : '.';
			}
			rows.push(row);
		}
		return rows;
	};

	const colSolid = (rows, x, yStart = 0, yEnd = rows.length - 1) => {
		for (let y = yStart; y <= yEnd; y++) {
			if (rows[y][x] !== '#') return false;
		}
		return true;
	};

	const lRows = bitmapRows('l');
	assert.ok(lRows.length >= 9, `unexpected 'l' height ${lRows.length}`);
	assert.ok(colSolid(lRows, 0), `'l' vertical stem broken:\n${lRows.join('\n')}`);

	const iRows = bitmapRows('i');
	assert.ok(iRows.length >= 8, `unexpected 'i' height ${iRows.length}`);
	assert.equal(iRows[0][0], '#', `'i' dot missing:\n${iRows.join('\n')}`);
	assert.ok(colSolid(iRows, 0, 2), `'i' vertical stem broken:\n${iRows.join('\n')}`);

	const IRows = bitmapRows('I');
	assert.ok(IRows.length >= 8, `unexpected 'I' height ${IRows.length}`);
	const iMid = Math.floor(IRows[0].length / 2);
	assert.ok(colSolid(IRows, iMid), `'I' vertical stem broken:\n${IRows.join('\n')}`);

	const KRows = bitmapRows('K');
	assert.ok(KRows.length >= 8, `unexpected 'K' height ${KRows.length}`);
	assert.ok(colSolid(KRows, 0), `'K' vertical stem broken:\n${KRows.join('\n')}`);

	const FRows = bitmapRows('F');
	assert.ok(FRows.length >= 8, `unexpected 'F' height ${FRows.length}`);
	assert.ok(colSolid(FRows, 0), `'F' vertical stem broken:\n${FRows.join('\n')}`);
	assert.ok(!FRows[0].includes('.'), `'F' top bar broken:\n${FRows.join('\n')}`);
});

test('win10 GDI TextOut/ExtTextOut/DrawText render grayscale antialiased UI text at 11-12px', () => {
	const countIntermediate = (surf, bgRgb, fgRgb) => {
		let bg = 0;
		let fg = 0;
		let mid = 0;
		for (let i = 0; i < surf.width * surf.height; i++) {
			const r = surf.rgba[i * 4];
			const g = surf.rgba[i * 4 + 1];
			const b = surf.rgba[i * 4 + 2];
			if (r === bgRgb[0] && g === bgRgb[1] && b === bgRgb[2]) bg++;
			else if (r === fgRgb[0] && g === fgRgb[1] && b === fgRgb[2]) fg++;
			else mid++;
		}
		return { bg, fg, mid };
	};

	const renderLabel = (profile, face, height, quality, bkMode, drawFn) => {
		const gdi = new GdiEngine();
		gdi.setCompatProfile(profile);
		const hdc = gdi.createCompatibleDc(0);
		const bmp = gdi.createCompatibleBitmap(hdc, 240, 24);
		gdi.selectObject(hdc, bmp);
		const dc = gdi.getDc(hdc);
		const surf = gdi.getObject(bmp).surface;
		const bg = [243, 243, 243];
		for (let i = 0; i < surf.width * surf.height; i++) {
			surf.rgba[i * 4] = bg[0];
			surf.rgba[i * 4 + 1] = bg[1];
			surf.rgba[i * 4 + 2] = bg[2];
			surf.rgba[i * 4 + 3] = 255;
		}
		gdi.selectObject(hdc, gdi.createFont(height, 0, 400, false, false, face, false, { quality }));
		dc.bkMode = bkMode;
		dc.bkColor = bg[0] | (bg[1] << 8) | (bg[2] << 16);
		dc.textColor = 0x000000;
		drawFn(gdi, hdc);
		return { rf: gdi.getRealizedFont(hdc), counts: countIntermediate(surf, bg, [0, 0, 0]) };
	};

	// Win10 DEFAULT_QUALITY (0), ANTIALIASED_QUALITY (4), CLEARTYPE_QUALITY (5) all antialias 11-12px text
	for (const quality of [0, 4, 5]) {
		const rText = renderLabel('win10', 'Tahoma', -11, quality, 1, (gdi, hdc) => {
			gdi.textOut(hdc, 4, 4, 'FILE HOME MODEL');
		});
		assert.equal(rText.rf.mono, false, `win10 Tahoma -11 quality=${quality} must not be mono`);
		assert.ok(rText.counts.mid > 100, `expected >100 antialiased edge pixels for quality=${quality}, got ${rText.counts.mid}`);

		const rExt = renderLabel('win10', 'Segoe UI', -12, quality, 2, (gdi, hdc) => {
			gdi.extTextOut(hdc, 4, 4, 0, null, 'Explorer Properties', null);
		});
		assert.equal(rExt.rf.mono, false, `win10 Segoe UI -12 quality=${quality} must not be mono`);
		assert.ok(rExt.counts.mid > 100, `expected >100 antialiased edge pixels in OPAQUE ExtTextOut, got ${rExt.counts.mid}`);

		const rDraw = renderLabel('win10', 'Arial', -12, quality, 1, (gdi, hdc) => {
			gdi.drawText(hdc, 'Run a command', { left: 4, top: 4, right: 236, bottom: 22 }, 0x20);
		});
		assert.equal(rDraw.rf.mono, false);
		assert.ok(rDraw.counts.mid > 100, `expected >100 antialiased edge pixels in DrawText, got ${rDraw.counts.mid}`);
	}

	// NONANTIALIASED_QUALITY (3) explicitly disables smoothing
	const rMono = renderLabel('win10', 'Tahoma', -11, 3, 1, (gdi, hdc) => {
		gdi.extTextOut(hdc, 4, 4, 0, null, 'FILE HOME MODEL', null);
	});
	assert.equal(rMono.rf.mono, true);
	assert.equal(rMono.counts.mid, 0, 'NONANTIALIASED_QUALITY must produce 0 intermediate pixels');

	// WinXP with explicit ANTIALIASED_QUALITY (4) / CLEARTYPE_QUALITY (5) also smooths <15ppem
	const rXpAa = renderLabel('winxp', 'Tahoma', -11, 4, 1, (gdi, hdc) => {
		gdi.extTextOut(hdc, 4, 4, 0, null, 'FILE HOME MODEL', null);
	});
	assert.equal(rXpAa.rf.mono, false);
	assert.ok(rXpAa.counts.mid > 100, `expected >100 antialiased pixels on winxp with ANTIALIASED_QUALITY, got ${rXpAa.counts.mid}`);
});
