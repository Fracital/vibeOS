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

const {
	parseWindowsThemeIni,
	parseMsstylesPe,
	applyCustomWindowsTheme,
	decodeWindowsIniText,
	parseColorizationColor,
	parseRgbTriplet,
} = await import('./winThemeLoader.ts');

function encodeUtf16Le(text, withBom = false) {
	const offset = withBom ? 2 : 0;
	const out = new Uint8Array(offset + text.length * 2);
	if (withBom) {
		out[0] = 0xff;
		out[1] = 0xfe;
	}
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		out[offset + i * 2] = code & 0xff;
		out[offset + i * 2 + 1] = (code >>> 8) & 0xff;
	}
	return out;
}

// Builds a minimal valid 1x1 or WxH 24-bit BI_RGB DIB payload (without BITMAPFILEHEADER).
function buildMinimalDib(width, height) {
	const stride = (width * 3 + 3) & ~3;
	const pixelBytes = stride * height;
	const buf = new Uint8Array(40 + pixelBytes);
	const view = new DataView(buf.buffer);
	view.setUint32(0, 40, true); // biSize
	view.setInt32(4, width, true);
	view.setInt32(8, height, true);
	view.setUint16(12, 1, true); // biPlanes
	view.setUint16(14, 24, true); // biBitCount
	view.setUint32(16, 0, true); // BI_RGB
	view.setUint32(20, pixelBytes, true);
	buf[40] = 0xe3; // B
	buf[41] = 0x54; // G
	buf[42] = 0x00; // R
	return buf;
}

// Builds a minimal PNG header + IHDR chunk sufficient for dimension detection.
function buildMinimalPng(width, height) {
	const buf = new Uint8Array(33);
	const magic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	buf.set(magic, 0);
	const view = new DataView(buf.buffer);
	view.setUint32(8, 13, false); // IHDR length
	buf[12] = 0x49; // 'I'
	buf[13] = 0x48; // 'H'
	buf[14] = 0x44; // 'D'
	buf[15] = 0x52; // 'R'
	view.setUint32(16, width, false);
	view.setUint32(20, height, false);
	buf[24] = 8; // bit depth
	buf[25] = 6; // RGBA
	return buf;
}

// Constructs a synthetic valid PE32 binary with a .rsrc section containing
// arbitrary 3-level resources (type -> name -> lang -> data).
function buildSyntheticPe32WithResources(resources) {
	// Group resources by type, then by name.
	const typeMap = new Map();
	for (const r of resources) {
		const typeKey = typeof r.type === 'string' ? `S:${r.type}` : `N:${r.type}`;
		if (!typeMap.has(typeKey)) {
			typeMap.set(typeKey, { key: r.type, names: new Map() });
		}
		const tEntry = typeMap.get(typeKey);
		const nameKey = typeof r.name === 'string' ? `S:${r.name}` : `N:${r.name}`;
		if (!tEntry.names.has(nameKey)) {
			tEntry.names.set(nameKey, { key: r.name, langs: [] });
		}
		tEntry.names.get(nameKey).langs.push({ lang: r.lang ?? 0x0409, data: r.data });
	}

	const rsrcRva = 0x1000;
	const rsrcRawOffset = 0x200;

	// Allocate .rsrc bytes in a growable staging buffer (64 KiB is plenty for tests).
	const rsrcBuf = new Uint8Array(65536);
	const rsrcView = new DataView(rsrcBuf.buffer);
	let cursor = 0;

	function alloc(size) {
		cursor = (cursor + 3) & ~3;
		const off = cursor;
		cursor += size;
		return off;
	}

	function writeDirString(str) {
		const off = alloc(2 + str.length * 2);
		rsrcView.setUint16(off, str.length, true);
		for (let i = 0; i < str.length; i++) {
			rsrcView.setUint16(off + 2 + i * 2, str.charCodeAt(i), true);
		}
		return off;
	}

	function writeDirectory(items, writeChild) {
		const named = items.filter((it) => typeof it.key === 'string');
		const ids = items.filter((it) => typeof it.key === 'number');
		const ordered = [...named, ...ids];
		const dirOff = alloc(16 + ordered.length * 8);
		rsrcView.setUint16(dirOff + 12, named.length, true);
		rsrcView.setUint16(dirOff + 14, ids.length, true);

		for (let i = 0; i < ordered.length; i++) {
			const item = ordered[i];
			const entryOff = dirOff + 16 + i * 8;
			if (typeof item.key === 'string') {
				const strOff = writeDirString(item.key);
				rsrcView.setUint32(entryOff, (0x8000_0000 | strOff) >>> 0, true);
			} else {
				rsrcView.setUint32(entryOff, item.key >>> 0, true);
			}
			const childVal = writeChild(item);
			rsrcView.setUint32(entryOff + 4, childVal >>> 0, true);
		}
		return dirOff;
	}

	const types = Array.from(typeMap.values());
	writeDirectory(types, (tItem) => {
		const names = Array.from(tItem.names.values());
		const nameDirOff = writeDirectory(names, (nItem) => {
			const langItems = nItem.langs.map((l) => ({ key: l.lang, data: l.data }));
			const langDirOff = writeDirectory(langItems, (lItem) => {
				const dataEntryOff = alloc(16);
				const payloadOff = alloc(lItem.data.byteLength);
				rsrcBuf.set(lItem.data, payloadOff);
				rsrcView.setUint32(dataEntryOff + 0, (rsrcRva + payloadOff) >>> 0, true);
				rsrcView.setUint32(dataEntryOff + 4, lItem.data.byteLength >>> 0, true);
				rsrcView.setUint32(dataEntryOff + 8, 1200, true); // UTF-16 codepage
				rsrcView.setUint32(dataEntryOff + 12, 0, true);
				return dataEntryOff;
			});
			return (0x8000_0000 | langDirOff) >>> 0;
		});
		return (0x8000_0000 | nameDirOff) >>> 0;
	});

	const rsrcSize = (cursor + 0x1ff) & ~0x1ff;
	const totalFileSize = rsrcRawOffset + rsrcSize;
	const pe = new Uint8Array(totalFileSize);
	const view = new DataView(pe.buffer);

	// DOS header
	pe[0] = 0x4d; // 'M'
	pe[1] = 0x5a; // 'Z'
	const peOffset = 0x80;
	view.setUint32(0x3c, peOffset, true);

	// PE signature
	pe[peOffset + 0] = 0x50; // 'P'
	pe[peOffset + 1] = 0x45; // 'E'
	pe[peOffset + 2] = 0x00;
	pe[peOffset + 3] = 0x00;

	// COFF header (20 bytes)
	const coff = peOffset + 4;
	view.setUint16(coff + 0, 0x014c, true); // IMAGE_FILE_MACHINE_I386
	view.setUint16(coff + 2, 1, true); // NumberOfSections
	view.setUint16(coff + 16, 224, true); // SizeOfOptionalHeader (PE32)
	view.setUint16(coff + 18, 0x2102, true); // DLL | 32BIT | EXECUTABLE

	// Optional header PE32 (224 bytes)
	const opt = coff + 20;
	view.setUint16(opt + 0, 0x010b, true); // PE32 magic
	view.setUint32(opt + 28, 0x1000_0000, true); // ImageBase
	view.setUint32(opt + 32, 0x1000, true); // SectionAlignment
	view.setUint32(opt + 36, 0x200, true); // FileAlignment
	view.setUint32(opt + 56, ((rsrcRva + rsrcSize + 0xfff) & ~0xfff) >>> 0, true); // SizeOfImage
	view.setUint32(opt + 60, rsrcRawOffset, true); // SizeOfHeaders
	view.setUint32(opt + 92, 16, true); // NumberOfRvaAndSizes

	// DataDirectory[2] = IMAGE_DIRECTORY_ENTRY_RESOURCE
	const ddRsrc = opt + 96 + 2 * 8;
	view.setUint32(ddRsrc + 0, rsrcRva, true);
	view.setUint32(ddRsrc + 4, cursor, true);

	// Section header #0: .rsrc
	const sec = opt + 224;
	const secName = '.rsrc';
	for (let i = 0; i < secName.length; i++) {
		pe[sec + i] = secName.charCodeAt(i);
	}
	view.setUint32(sec + 8, cursor, true); // VirtualSize
	view.setUint32(sec + 12, rsrcRva, true); // VirtualAddress
	view.setUint32(sec + 16, rsrcSize, true); // SizeOfRawData
	view.setUint32(sec + 20, rsrcRawOffset, true); // PointerToRawData
	view.setUint32(sec + 36, 0x4000_0040, true); // INITIALIZED_DATA | MEM_READ

	pe.set(rsrcBuf.subarray(0, rsrcSize), rsrcRawOffset);
	return pe;
}

test('parseWindowsThemeIni parses Windows XP Luna .theme with all 31 colors and visual styles', () => {
	const xpLunaIni = `; Windows XP Luna Theme
[Theme]
DisplayName=@themeui.dll,-2014
ThemeId={6F39C8A2-4F5A-4E8D-9C1B-000000000001}

[Control Panel\\Desktop]
Wallpaper=%SystemRoot%\\Web\\Wallpaper\\Bliss.bmp
TileWallpaper=0
WallpaperStyle=2

[Control Panel\\Colors]
Scrollbar=212 208 200
Background=0 78 152
ActiveTitle=0 84 227
InactiveTitle=122 150 223
Menu=255 255 255
Window=255 255 255
WindowFrame=0 0 0
MenuText=0 0 0
WindowText=0 0 0
TitleText=255 255 255
ActiveBorder=212 208 200
InactiveBorder=212 208 200
AppWorkspace=128 128 128
Hilight=49 106 197
HilightText=255 255 255
ButtonFace=236 233 216
ButtonShadow=172 168 153
GrayText=172 168 153
ButtonText=0 0 0
InactiveTitleText=216 228 248
ButtonHilight=255 255 255
ButtonDkShadow=113 111 100
ButtonLight=241 239 226
InfoText=0 0 0
InfoWindow=255 255 225
ButtonAlternateFace=181 181 181
HotTrackingColor=0 0 128
GradientActiveTitle=61 149 255
GradientInactiveTitle=157 185 235
MenuHilight=49 106 197
MenuBar=236 233 216

[VisualStyles]
Path=%ResourceDir%\\Themes\\Luna\\Luna.msstyles
ColorStyle=NormalColor
Size=NormalSize

[Metrics]
NonclientMetrics=44 1 0 0 1 0 0 0
IconMetrics=76 0 0 0 75 0 0 0

[MasterThemeSelector]
MTSM=DABJDKT
`;

	const parsed = parseWindowsThemeIni(xpLunaIni);

	assert.equal(parsed.displayName, '@themeui.dll,-2014');
	assert.equal(parsed.themeId, '{6F39C8A2-4F5A-4E8D-9C1B-000000000001}');
	assert.equal(parsed.desktop.wallpaper, '%SystemRoot%\\Web\\Wallpaper\\Bliss.bmp');
	assert.equal(parsed.desktop.tileWallpaper, false);
	assert.equal(parsed.desktop.wallpaperStyleCode, 2);
	assert.equal(parsed.desktop.wallpaperStyle, 'stretch');

	// Verify all 31 classic colors parsed into hex and Win32 COLORREF (0x00BBGGRR)
	assert.equal(Object.keys(parsed.colors).length, 31);
	assert.equal(Object.keys(parsed.sysColors).length, 31);
	assert.equal(parsed.colors.ActiveTitle.hex, '#0054E3');
	assert.equal(parsed.colors.ActiveTitle.colorref, 0x00e35400);
	assert.equal(parsed.colors.GradientActiveTitle.hex, '#3D95FF');
	assert.equal(parsed.colors.GradientActiveTitle.colorref, 0x00ff953d);
	assert.equal(parsed.colors.ButtonFace.hex, '#ECE9D8');
	assert.equal(parsed.colors.ButtonFace.colorref, 0x00d8e9ec);
	assert.equal(parsed.colors.Background.hex, '#004E98');
	assert.equal(parsed.colors.Hilight.hex, '#316AC5');
	assert.equal(parsed.sysColors[2], 0x00e35400); // COLOR_ACTIVECAPTION
	assert.equal(parsed.sysColors[15], 0x00d8e9ec); // COLOR_BTNFACE

	assert.equal(parsed.visualStyles.path, '%ResourceDir%\\Themes\\Luna\\Luna.msstyles');
	assert.equal(parsed.visualStyles.colorStyle, 'NormalColor');
	assert.equal(parsed.visualStyles.size, 'NormalSize');
	assert.equal(parsed.detectedProfile, 'luna-blue');
	assert.equal(parsed.isDark, false);

	assert.equal(parsed.masterThemeSelector.mtsm, 'DABJDKT');
	assert.ok(parsed.metrics.nonclientMetricsBytes instanceof Uint8Array);
	assert.equal(parsed.metrics.nonclientMetricsBytes.length, 8);
	assert.equal(parsed.metrics.nonclientMetricsBytes[0], 44);
});

test('parseWindowsThemeIni parses Classic 98 .theme including UTF-16LE input and wallpaper styles', () => {
	const classic98Ini = `[theme]
displayname=Windows 98 Classic

[control panel\\desktop]
wallpaper=
tilewallpaper=1
wallpaperstyle=0

[control panel\\colors]
background=0 128 128
activetitle=0 0 128
gradientactivetitle=16 132 208
titletext=255 255 255
inactivetitle=128 128 128
gradientinactivetitle=181 181 181
inactivetitletext=212 208 200
buttonface=212 208 200
buttontext=0 0 0
window=255 255 255
windowtext=0 0 0
hilight=0 0 128
hilighttext=255 255 255
`;

	const utf16Bytes = encodeUtf16Le(classic98Ini, true);
	const parsed = parseWindowsThemeIni(utf16Bytes);

	assert.equal(parsed.displayName, 'Windows 98 Classic');
	assert.equal(parsed.desktop.tileWallpaper, true);
	assert.equal(parsed.desktop.wallpaperStyleCode, 0);
	assert.equal(parsed.desktop.wallpaperStyle, 'center');
	assert.equal(parsed.colors.Background.hex, '#008080');
	assert.equal(parsed.colors.ActiveTitle.hex, '#000080');
	assert.equal(parsed.colors.GradientActiveTitle.hex, '#1084D0');
	assert.equal(parsed.colors.ButtonFace.hex, '#D4D0C8');
	assert.equal(parsed.detectedProfile, 'classic98');
	assert.equal(parsed.isDark, false);

	// Check remaining wallpaperStyle codes (6=fit, 10=fill, 22=span)
	assert.equal(
		parseWindowsThemeIni('[Control Panel\\Desktop]\nWallpaperStyle=6').desktop.wallpaperStyle,
		'fit',
	);
	assert.equal(
		parseWindowsThemeIni('[Control Panel\\Desktop]\nWallpaperStyle=10').desktop.wallpaperStyle,
		'fill',
	);
	assert.equal(
		parseWindowsThemeIni('[Control Panel\\Desktop]\nWallpaperStyle=22').desktop.wallpaperStyle,
		'span',
	);
});

test('parseWindowsThemeIni parses Windows 7 Aero .theme with ColorizationColor=0X6B74B8FC', () => {
	const win7AeroIni = `[Theme]
DisplayName=@%SystemRoot%\\System32\\themeui.dll,-2013
ThemeId={35E248C2-58B8-4E21-98E0-1234567890AB}

[Control Panel\\Desktop]
Wallpaper=%SystemRoot%\\web\\wallpaper\\Windows\\img0.jpg
TileWallpaper=0
WallpaperStyle=10

[VisualStyles]
Path=%ResourceDir%\\Themes\\Aero\\Aero.msstyles
ColorStyle=NormalColor
Size=NormalSize
ColorizationColor=0X6B74B8FC
AutoColorization=0
Transparency=1

[MasterThemeSelector]
MTSM=DABJDKT
`;

	const parsed = parseWindowsThemeIni(win7AeroIni);

	assert.equal(parsed.detectedProfile, 'aero-glass');
	assert.equal(parsed.desktop.wallpaperStyle, 'fill');
	assert.equal(parsed.visualStyles.transparency, true);
	assert.equal(parsed.visualStyles.autoColorization, false);
	assert.ok(parsed.visualStyles.colorizationColor);
	assert.equal(parsed.visualStyles.colorizationColor.argb, 0x6b74b8fc);
	assert.equal(parsed.visualStyles.colorizationColor.alpha, 0x6b);
	assert.equal(parsed.visualStyles.colorizationColor.r, 0x74);
	assert.equal(parsed.visualStyles.colorizationColor.g, 0xb8);
	assert.equal(parsed.visualStyles.colorizationColor.b, 0xfc);
	assert.equal(parsed.visualStyles.colorizationColor.hex, '#74B8FC');
	assert.equal(parsed.visualStyles.colorizationColor.colorref, 0x00fcb874);
});

test('parseWindowsThemeIni parses Windows 11 custom Dark .theme', () => {
	const win11DarkIni = `[Theme]
DisplayName=Windows 11 Midnight Dark
ThemeId={A1B2C3D4-0011-4000-8000-000000000011}

[Control Panel\\Desktop]
Wallpaper=%SystemRoot%\\web\\wallpaper\\Windows\\img19.jpg
TileWallpaper=0
WallpaperStyle=10

[Control Panel\\Colors]
Background=11 25 44
Window=31 31 31
WindowText=255 255 255
ButtonFace=43 43 43
ButtonText=255 255 255

[VisualStyles]
Path=%ResourceDir%\\Themes\\Aero\\Aero.msstyles
ColorStyle=NormalColor
Size=NormalSize
ColorizationColor=0XC460CDFF
AutoColorization=0
Transparency=1
VisualStyleVersion=10
SystemMode=Dark
AppMode=Dark

[MasterThemeSelector]
MTSM=RJSPBS
`;

	const parsed = parseWindowsThemeIni(win11DarkIni);

	assert.equal(parsed.displayName, 'Windows 11 Midnight Dark');
	assert.equal(parsed.detectedProfile, 'mica-11');
	assert.equal(parsed.isDark, true);
	assert.equal(parsed.visualStyles.visualStyleVersion, 10);
	assert.equal(parsed.visualStyles.systemMode, 'Dark');
	assert.equal(parsed.visualStyles.appMode, 'Dark');
	assert.equal(parsed.visualStyles.colorizationColor?.hex, '#60CDFF');
	assert.equal(parsed.colors.Window.hex, '#1F1F1F');
	assert.equal(parsed.colors.ButtonFace.hex, '#2B2B2B');
});

test('parseMsstylesPe extracts TEXTFILE [SysMetrics] INI, BITMAP, and PNG sprites from synthetic PE32 .msstyles', () => {
	const normalBlueIni = `[Documentation]
DisplayName = Luna Blue Custom
Author = Test Suite

[SysMetrics]
ActiveCaption = 0 84 227
GradientActiveCaption = 61 149 255
InactiveCaption = 122 150 223
GradientInactiveCaption = 157 185 235
CaptionText = 255 255 255
BtnFace = 236 233 216
BtnText = 0 0 0
Window = 255 255 255
WindowText = 0 0 0
Highlight = 49 106 197
HighlightText = 255 255 255
Background = 0 78 152
CaptionFont = Trebuchet MS, 10, bold
CaptionBarHeight = 25
`;

	const dibBytes = buildMinimalDib(16, 16);
	const pngBytes = buildMinimalPng(24, 24);

	const peBytes = buildSyntheticPe32WithResources([
		{
			type: 'TEXTFILE',
			name: 'NORMALBLUE_INI',
			lang: 0x0409,
			data: encodeUtf16Le(normalBlueIni, true),
		},
		{
			type: 2, // RT_BITMAP
			name: 'BLUE_CLOSEBUTTON_BMP',
			lang: 0x0409,
			data: dibBytes,
		},
		{
			type: 'IMAGE',
			name: 101,
			lang: 0x0409,
			data: pngBytes,
		},
	]);

	const parsed = parseMsstylesPe(peBytes);

	assert.equal(parsed.isValidPe, true);
	assert.equal(parsed.resourceCount, 3);
	assert.equal(parsed.detectedProfile, 'luna-blue');
	assert.equal(parsed.colorSchemes.length, 1);
	assert.equal(parsed.colorSchemes[0].name, 'NORMALBLUE_INI');

	// Verify [SysMetrics] colors, fonts, and numbers
	assert.equal(parsed.sysMetrics.colors.ActiveCaption.hex, '#0054E3');
	assert.equal(parsed.sysMetrics.colors.GradientActiveCaption.hex, '#3D95FF');
	assert.equal(parsed.sysMetrics.colors.BtnFace.hex, '#ECE9D8');
	assert.equal(parsed.sysMetrics.colors.Highlight.hex, '#316AC5');
	assert.equal(parsed.sysMetrics.fonts.CaptionFont.family, 'Trebuchet MS');
	assert.equal(parsed.sysMetrics.fonts.CaptionFont.sizePt, 10);
	assert.equal(parsed.sysMetrics.fonts.CaptionFont.bold, true);
	assert.equal(parsed.sysMetrics.numbers.captionbarheight, 25);
	assert.equal(parsed.baseMetricsHints.titlebarHeight, 25);

	// Verify embedded BITMAP and PNG sprites
	assert.equal(parsed.sprites.length, 2);
	const bmpSprite = parsed.sprites.find((s) => s.format === 'bitmap');
	const pngSprite = parsed.sprites.find((s) => s.format === 'png');
	assert.ok(bmpSprite);
	assert.equal(bmpSprite.width, 16);
	assert.equal(bmpSprite.height, 16);
	assert.ok(bmpSprite.dataUrl?.startsWith('data:image/bmp;base64,'));

	assert.ok(pngSprite);
	assert.equal(pngSprite.width, 24);
	assert.equal(pngSprite.height, 24);
	assert.ok(pngSprite.dataUrl?.startsWith('data:image/png;base64,'));

	// Invalid bytes return isValidPe = false
	const invalid = parseMsstylesPe(new Uint8Array([1, 2, 3, 4]));
	assert.equal(invalid.isValidPe, false);
	assert.equal(invalid.detectedProfile, 'classic95');
});

test('applyCustomWindowsTheme resolves and applies exact CSS custom properties onto rootEl', () => {
	const appliedProps = new Map();
	const appliedAttrs = new Map();
	const mockRoot = {
		style: {
			setProperty(name, value) {
				appliedProps.set(name, value);
			},
		},
		setAttribute(name, value) {
			appliedAttrs.set(name, value);
		},
	};

	const theme = parseWindowsThemeIni(`[Theme]
DisplayName=Custom Luna Olive

[Control Panel\\Colors]
ActiveTitle=139 161 105
GradientActiveTitle=179 199 146
TitleText=255 255 255
ButtonFace=236 233 216
Window=255 255 255
Background=59 90 40
Hilight=147 160 112

[VisualStyles]
Path=%ResourceDir%\\Themes\\Luna\\Luna.msstyles
ColorStyle=HomeStead
Size=NormalSize
`);

	const msstylesPe = buildSyntheticPe32WithResources([
		{
			type: 'TEXTFILE',
			name: 'HOMESTEAD_INI',
			data: encodeUtf16Le('[SysMetrics]\nCaptionFont = Trebuchet MS, 10, bold\nBtnFace = 236 233 216\n', false),
		},
	]);
	const msstyles = parseMsstylesPe(msstylesPe);
	assert.equal(msstyles.detectedProfile, 'luna-olive');

	const vars = applyCustomWindowsTheme(mockRoot, theme, msstyles);

	assert.equal(vars['--w32-dwm-accent'], '#8BA169');
	assert.equal(vars['--w32-dwm-title-bg'], '#8BA169');
	assert.equal(vars['--w32-dwm-title-bg2'], '#B3C792');
	assert.equal(vars['--w32-dwm-title-fg'], '#FFFFFF');
	assert.equal(vars['--w32-dwm-face'], '#ECE9D8');
	assert.equal(vars['--w32-dwm-window-bg'], '#FFFFFF');
	assert.equal(vars['--w32-dwm-desktop-bg'], '#3B5A28');
	assert.equal(vars['--w32-dwm-highlight'], '#93A070');
	assert.equal(vars['--w32-dwm-font'], '"Trebuchet MS", sans-serif');
	assert.equal(vars['--w32-dwm-profile'], 'luna-olive');

	// Confirm every variable was written to rootEl.style
	for (const [k, v] of Object.entries(vars)) {
		assert.equal(appliedProps.get(k), v);
	}
	assert.equal(appliedAttrs.get('data-dwm-profile'), 'luna-olive');

	// Verify Aero ColorizationColor overrides --w32-dwm-accent and --w32-dwm-title-bg
	const aeroTheme = parseWindowsThemeIni(`[VisualStyles]
Path=%ResourceDir%\\Themes\\Aero\\Aero.msstyles
ColorizationColor=0X6B74B8FC
Transparency=1
`);
	const aeroVars = applyCustomWindowsTheme(null, aeroTheme);
	assert.equal(aeroVars['--w32-dwm-accent'], '#74B8FC');
	assert.equal(aeroVars['--w32-dwm-title-bg'], '#74B8FC');
	assert.equal(aeroVars['--w32-dwm-profile'], 'aero-glass');
});

test('helper decoders handle BOM-less UTF-16LE, RGB triplets, and ColorizationColor', () => {
	const rawUtf16 = encodeUtf16Le('[Theme]\nDisplayName=NoBom\n', false);
	assert.equal(decodeWindowsIniText(rawUtf16), '[Theme]\nDisplayName=NoBom\n');

	const rgb = parseRgbTriplet(' 10, 20, 30 ');
	assert.ok(rgb);
	assert.equal(rgb.hex, '#0A141E');
	assert.equal(rgb.colorref, 0x001e140a);

	const col = parseColorizationColor('0xC40078D7');
	assert.ok(col);
	assert.equal(col.hex, '#0078D7');
	assert.equal(col.alpha, 0xc4);
});
