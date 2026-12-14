#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const REPLAYS_DIR = path.join(REPO_ROOT, 'public', 'replays');

const VBS2_MAGIC = 0x32534256; // "VBS2" little-endian
const VBS2_VERSION = 2;
const VBS2_HEADER_SIZE = 32;
const VBS2_PAYLOAD_FIXED_SIZE = 60;
const VBS2_WINDOW_RECORD_SIZE = 30;
const VBS2_APP_RECORD_SIZE = 12;
const VBS2_HEAP_REGION_HEADER_SIZE = 20;
const VBS2_CODEC_RAW = 0;
const VBS2_CODEC_BROTLI_11 = 1;
const VBS2_FLAG_DWM_ENABLED = 1 << 0;
const VBS2_FLAG_UXTHEME_ENABLED = 1 << 1;

const VBS2_HEAP_FLAG_DIRTY = 1 << 0;
const VBS2_HEAP_FLAG_FIRST_PARTY = 1 << 1;
const VBS2_HEAP_FLAG_THIRD_PARTY = 1 << 2;
const VBS2_HEAP_FLAG_KERNEL_HEAP = 1 << 3;

const VBS2_REGION_KERNEL_REGISTRY = 0x0001;
const VBS2_REGION_SHELL_DESKTOP = 0x0002;
const VBS2_REGION_USER_ENV_IDENTITY = 0x0003;
const VBS2_REGION_APP_BASE = 0x0100;

const THIRD_PARTY_APP_IDS = new Set([
	'audacity',
	'notepadpp',
	'devcpp',
	'idafree',
	'winrar',
	'everything',
	'foxit',
	'blender',
	'inkscape',
	'wmp',
	'photo_viewer',
	'outlook_express',
	'hypertrm',
]);

const EXTRA_HOT_RESUME_APPS = [
	// Additional 1st-party Windows & UWP apps
	{
		appId: 'powershell',
		sourcePe: 'powershell.exe',
		className: 'ConsoleWindowClass',
		title: 'Windows PowerShell',
	},
	{
		appId: 'control_panel',
		sourcePe: 'control.exe',
		className: 'CabinetWClass',
		title: 'Control Panel',
	},
	{
		appId: 'edge_fluent',
		sourcePe: 'msedge.exe',
		className: 'Chrome_WidgetWin_1',
		title: 'Microsoft Edge - Fluent',
	},
	{
		appId: 'ms_terminal',
		sourcePe: 'WindowsTerminal.exe',
		className: 'CASCADIA_HOSTING_WINDOW_CLASS',
		title: 'Windows Terminal',
	},
	{
		appId: 'uwp_notepad',
		sourcePe: 'Notepad.exe',
		className: 'ApplicationFrameWindow',
		title: 'Untitled - Notepad (UWP)',
	},
	{
		appId: 'uwp_taskbar_settings',
		sourcePe: 'SystemSettings.exe',
		className: 'ApplicationFrameWindow',
		title: 'Taskbar Settings',
	},
	// 3rd-party and bundled classic programs
	{
		appId: 'audacity',
		sourcePe: 'audacity.exe',
		className: 'wxWindowNR',
		title: 'Audacity - track01.aup3',
	},
	{
		appId: 'winrar',
		sourcePe: 'WinRAR.exe',
		className: 'WinRarWindow',
		title: 'WinRAR - archive.rar',
	},
	{
		appId: 'everything',
		sourcePe: 'Everything.exe',
		className: 'EVERYTHING',
		title: 'Everything',
	},
	{
		appId: 'foxit',
		sourcePe: 'FoxitPDFReader.exe',
		className: 'classFoxitReader',
		title: 'Foxit PDF Reader - manual.pdf',
	},
	{
		appId: 'blender',
		sourcePe: 'blender.exe',
		className: 'GHOST_WindowClass',
		title: 'Blender - startup.blend',
	},
	{
		appId: 'inkscape',
		sourcePe: 'inkscape.exe',
		className: 'gdkWindowToplevel',
		title: 'Inkscape - drawing.svg',
	},
	{
		appId: 'wmp',
		sourcePe: 'wmplayer.exe',
		className: 'WMPlayerApp',
		title: 'Windows Media Player',
	},
	{
		appId: 'photo_viewer',
		sourcePe: 'dllhost.exe',
		className: 'Photo_Lightweight_Viewer',
		title: 'Windows Photo Viewer',
	},
	{
		appId: 'outlook_express',
		sourcePe: 'msimn.exe',
		className: 'Outlook Express Browser Class',
		title: 'Inbox - Outlook Express',
	},
	{
		appId: 'hypertrm',
		sourcePe: 'hypertrm.exe',
		className: 'SESSION_WINDOW',
		title: 'COM1 - HyperTerminal',
	},
];

const APP_HEAP_NAMES = {
	calculator: 'calc',
	paint: 'mspaint',
};

const EDITION_SLUGS = [
	'win31',
	'win95',
	'win98',
	'winme',
	'winnt4',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
];

const FONT_SMOOTHING_MODES = [
	'Aliased1Bit',
	'ClearTypeGdiRgb',
	'DirectWriteClearType',
];

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
	let crc = i;
	for (let bit = 0; bit < 8; bit++) {
		crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
	}
	CRC32_TABLE[i] = crc >>> 0;
}

function ieeeCrc32(bytes) {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) {
		crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ bytes[i]) & 0xff];
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function parseHwndHex(value) {
	const parsed = Number.parseInt(value, 16);
	if (!Number.isFinite(parsed) || parsed < 0 || parsed > 0xffffffff) {
		throw new Error(`Invalid HWND hex string: ${value}`);
	}
	return parsed >>> 0;
}

function editionIdFromSlug(slug) {
	const idx = EDITION_SLUGS.indexOf(slug);
	return idx >= 0 ? idx : 255;
}

function fontSmoothingCode(name) {
	const idx = FONT_SMOOTHING_MODES.indexOf(name);
	if (idx < 0) {
		throw new Error(`Unknown fontSmoothingMode: ${name}`);
	}
	return idx;
}

class StringInterner {
	constructor() {
		this.offsets = new Map();
		this.chunks = [];
		this.totalBytes = 0;
	}

	intern(value) {
		const existing = this.offsets.get(value);
		if (existing !== undefined) return existing;
		if (this.totalBytes > 0xffff) {
			throw new Error('VBS2 string table exceeds u16 offset space');
		}
		const offset = this.totalBytes;
		const encoded = Buffer.from(value, 'utf8');
		if (encoded.byteLength > 0xffff) {
			throw new Error('VBS2 string exceeds u16 length');
		}
		const entry = Buffer.allocUnsafe(2 + encoded.byteLength);
		entry.writeUInt16LE(encoded.byteLength, 0);
		encoded.copy(entry, 2);
		this.chunks.push(entry);
		this.offsets.set(value, offset);
		this.totalBytes += entry.byteLength;
		return offset;
	}

	toBuffer() {
		return Buffer.concat(this.chunks, this.totalBytes);
	}
}

function formatHwndHex(hwnd) {
	return `0x${(hwnd >>> 0).toString(16).padStart(8, '0')}`;
}

function buildAppHeapPayload(app, edition) {
	const stateByApp = {
		explorer: `cwd=C:\\Users\\Administrator;view=icons;sort=name;selected=0;edition=${edition.id}`,
		settings: `page=system.about;theme=${edition.themeName};dpi=96;build=${edition.build}`,
		browser: `url=about:vibeos;tabs=1;engine=vibe-html;title=${app.title}`,
		notepad: `doc=Untitled.txt;encoding=utf8;cursor=0:0;text=Welcome to ${edition.name} on vibeOS`,
		calculator: 'mode=standard;reg=0;mem=0;base=10;precision=32',
		paint: 'canvas=640x480;tool=brush;fg=#000000;bg=#ffffff;zoom=100',
		taskmgr: `tab=processes;update=normal;procs=29;edition=${edition.id}`,
		cmd: 'cwd=C:\\Windows\\System32;prompt=$P$G;codepage=437;history=ver,dir',
		regedit: 'lastKey=HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion;split=240',
		wordpad: 'doc=Document.rtf;font=Calibri;size=11;zoom=100;ruler=1',
		powershell: `cwd=C:\\Users\\Administrator;psver=5.1;policy=RemoteSigned;build=${edition.build}`,
		control_panel: `view=category;page=root;theme=${edition.themeName}`,
		edge_fluent: `url=about:vibeos;tabs=1;mica=1;accent=system;edition=${edition.id}`,
		ms_terminal: 'profile=PowerShell;cols=120;rows=30;font=Cascadia Mono;acrylic=1',
		uwp_notepad: `doc=Untitled.txt;tabs=1;wrap=1;theme=${edition.themeName}`,
		uwp_taskbar_settings: `align=center;autohide=0;search=box;taskbarH=${edition.taskbarHeight}`,
		audacity: 'project=track01.aup3;rate=44100;channels=2;gain=0dB;cursor=0.000',
		notepadpp: 'tab=new 1;lang=cpp;line=1;col=1;eol=CRLF;encoding=UTF-8',
		devcpp: 'project=hello.dev;file=hello.cpp;compiler=mingw32-gcc;std=c++17',
		idafree: 'binary=kernel32.dll;arch=x86;ea=0x7C801000;funcs=948;graph=1',
		winrar: 'archive=archive.rar;compression=normal;files=12;solid=1',
		everything: 'query=;indexed=42180;sort=name;matchCase=0;regex=0',
		foxit: 'doc=manual.pdf;page=1;zoom=100;mode=single;bookmarks=1',
		blender: 'scene=startup.blend;objects=3;engine=workbench;fps=60;frame=1',
		inkscape: 'doc=drawing.svg;width=1920;height=1080;layer=Layer 1;grid=0',
		wmp: 'playlist=Sample Music;vol=75;state=paused;vis=bars;shuffle=0',
		photo_viewer: `image=${edition.wallpaperPreview.id}.bmp;zoom=fit;rot=0`,
		outlook_express: 'folder=Inbox;unread=1;account=user@vibeos.local;preview=1',
		hypertrm: 'port=COM1;baud=115200;bits=8N1;flow=none;state=ready',
	};
	const body = Buffer.from(
		stateByApp[app.appId] ?? `app=${app.appId};pe=${app.sourcePe};edition=${edition.id}`,
		'utf8',
	);
	const out = Buffer.allocUnsafe(8 + body.byteLength);
	out.write('HEAP', 0, 4, 'ascii');
	out.writeUInt32LE(parseHwndHex(app.defaultHwnd), 4);
	body.copy(out, 8);
	return out;
}

function buildExpandedSnapshot(parsed) {
	const existingIds = new Set(parsed.hotResumeApps.map((a) => a.appId));
	let maxHwnd = parseHwndHex(parsed.nextHwnd);
	for (const app of parsed.hotResumeApps) {
		const h = parseHwndHex(app.defaultHwnd);
		if (h > maxHwnd) maxHwnd = h;
	}

	const hotResumeApps = parsed.hotResumeApps.map((app) => ({ ...app }));
	for (const extra of EXTRA_HOT_RESUME_APPS) {
		if (existingIds.has(extra.appId)) continue;
		maxHwnd = (maxHwnd + 2) >>> 0;
		hotResumeApps.push({
			appId: extra.appId,
			sourcePe: extra.sourcePe,
			defaultHwnd: formatHwndHex(maxHwnd),
			className: extra.className,
			title: extra.title,
		});
		existingIds.add(extra.appId);
	}

	const ed = parsed.edition;
	const sh = parsed.shellHandles;
	const kernelOwnerHwnd =
		parsed.windows.length > 0 ? parseHwndHex(parsed.windows[0].hwnd) : parseHwndHex(sh.progmanHwnd);
	const dwm = ed.build >= 6000 ? 1 : 0;
	const uxtheme = ed.build >= 2600 ? 1 : 0;

	const registryData = Buffer.from(
		`[HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion]\n` +
			`ProductName=${ed.name}\n` +
			`EditionId=${ed.id}\n` +
			`Family=${ed.family}\n` +
			`CurrentVersion=${ed.version}\n` +
			`CurrentBuild=${ed.build}\n` +
			`ThemeName=${ed.themeName}\n` +
			`FontSmoothing=${ed.fontSmoothingMode}\n` +
			`DwmEnabled=${dwm}\n` +
			`UxThemeEnabled=${uxtheme}\n`,
		'utf8',
	);

	const shellDesktopData = Buffer.from(
		`viewport=${ed.viewport.width}x${ed.viewport.height};taskbarH=${ed.taskbarHeight};titlebarH=${ed.titlebarHeight};` +
			`wallpaper=${ed.wallpaperPreview.id}:${ed.wallpaperPreview.name};era=${ed.wallpaperPreview.eraFrame};` +
			`icons=MyComputer(16,16),RecycleBin(16,96),Documents(16,176),Network(16,256),ControlPanel(16,336)`,
		'utf8',
	);

	const userEnvData = Buffer.from(
		`USERNAME=Administrator\0` +
			`COMPUTERNAME=VIBEOS-${ed.id.toUpperCase()}\0` +
			`OS=Windows_NT\0` +
			`WINDIR=C:\\Windows\0` +
			`SYSTEMROOT=C:\\Windows\0` +
			`TEMP=C:\\Users\\Administrator\\AppData\\Local\\Temp\0` +
			`VIBEOS_EDITION=${ed.id}\0`,
		'utf8',
	);

	const heapRegions = [
		{
			regionId: VBS2_REGION_KERNEL_REGISTRY,
			ownerHwnd: kernelOwnerHwnd,
			baseAddr: 0x80000000,
			flags: VBS2_HEAP_FLAG_DIRTY | VBS2_HEAP_FLAG_FIRST_PARTY | VBS2_HEAP_FLAG_KERNEL_HEAP,
			name: 'kernel.registry',
			data: registryData,
		},
		{
			regionId: VBS2_REGION_SHELL_DESKTOP,
			ownerHwnd: parseHwndHex(sh.trayHwnd),
			baseAddr: 0x00400000,
			flags: VBS2_HEAP_FLAG_DIRTY | VBS2_HEAP_FLAG_FIRST_PARTY,
			name: 'explorer.shell',
			data: shellDesktopData,
		},
		{
			regionId: VBS2_REGION_USER_ENV_IDENTITY,
			ownerHwnd: parseHwndHex(sh.listViewHwnd),
			baseAddr: 0x00480000,
			flags: VBS2_HEAP_FLAG_KERNEL_HEAP | VBS2_HEAP_FLAG_FIRST_PARTY,
			name: 'user.env.identity',
			data: userEnvData,
		},
	];

	for (let i = 0; i < hotResumeApps.length; i++) {
		const app = hotResumeApps[i];
		const isThirdParty = THIRD_PARTY_APP_IDS.has(app.appId);
		const heapName = APP_HEAP_NAMES[app.appId] ?? app.appId;
		const flags =
			(isThirdParty ? VBS2_HEAP_FLAG_THIRD_PARTY : VBS2_HEAP_FLAG_FIRST_PARTY) |
			VBS2_HEAP_FLAG_DIRTY;
		heapRegions.push({
			regionId: (VBS2_REGION_APP_BASE + i) >>> 0,
			ownerHwnd: parseHwndHex(app.defaultHwnd),
			baseAddr: (0x10000000 + i * 0x00100000) >>> 0,
			flags,
			name: heapName,
			data: buildAppHeapPayload(app, ed),
		});
	}

	return {
		...parsed,
		hotResumeApps,
		heapRegions,
	};
}

function encodeInnerPayloadFromJson(snapshot) {
	const heapRegions = snapshot.heapRegions ?? [];
	const interner = new StringInterner();
	const idOff = interner.intern(snapshot.edition.id);
	const nameOff = interner.intern(snapshot.edition.name);
	const familyOff = interner.intern(snapshot.edition.family);
	const versionOff = interner.intern(snapshot.edition.version);
	const themeNameOff = interner.intern(snapshot.edition.themeName);
	const wallpaperIdOff = interner.intern(snapshot.edition.wallpaperPreview.id);
	const wallpaperNameOff = interner.intern(snapshot.edition.wallpaperPreview.name);
	const eraFrameOff = interner.intern(snapshot.edition.wallpaperPreview.eraFrame);

	const winOffsets = snapshot.windows.map((w) => [
		interner.intern(w.className),
		interner.intern(w.title),
	]);
	const appOffsets = snapshot.hotResumeApps.map((app) => [
		interner.intern(app.appId),
		interner.intern(app.sourcePe),
		interner.intern(app.className),
		interner.intern(app.title),
	]);

	const heapNameOffsets = [];
	let heapTotalBytes = 0;
	for (const region of heapRegions) {
		heapNameOffsets.push(interner.intern(region.name));
		heapTotalBytes += VBS2_HEAP_REGION_HEADER_SIZE + region.data.byteLength;
	}

	const strBuf = interner.toBuffer();
	const windowsStart = VBS2_PAYLOAD_FIXED_SIZE;
	const appsStart = windowsStart + snapshot.windows.length * VBS2_WINDOW_RECORD_SIZE;
	const heapsStart = appsStart + snapshot.hotResumeApps.length * VBS2_APP_RECORD_SIZE;
	const stringsStart = heapsStart + heapTotalBytes;
	const out = Buffer.allocUnsafe(stringsStart + strBuf.byteLength);

	// Shell handles (8 x u32 = 32 bytes)
	const sh = snapshot.shellHandles;
	out.writeUInt32LE(parseHwndHex(sh.trayHwnd), 0);
	out.writeUInt32LE(parseHwndHex(sh.startBtnHwnd), 4);
	out.writeUInt32LE(parseHwndHex(sh.taskBandHwnd), 8);
	out.writeUInt32LE(parseHwndHex(sh.trayNotifyHwnd), 12);
	out.writeUInt32LE(parseHwndHex(sh.trayClockHwnd), 16);
	out.writeUInt32LE(parseHwndHex(sh.progmanHwnd), 20);
	out.writeUInt32LE(parseHwndHex(sh.defViewHwnd), 24);
	out.writeUInt32LE(parseHwndHex(sh.listViewHwnd), 28);

	// Metadata block (28 bytes)
	out.writeUInt16LE(snapshot.windows.length, 32);
	out.writeUInt16LE(snapshot.hotResumeApps.length, 34);
	out.writeUInt16LE(heapRegions.length, 36);
	out.writeUInt16LE(0, 38);
	out.writeUInt32LE(snapshot.edition.build >>> 0, 40);
	out.writeUInt16LE(idOff, 44);
	out.writeUInt16LE(nameOff, 46);
	out.writeUInt16LE(familyOff, 48);
	out.writeUInt16LE(versionOff, 50);
	out.writeUInt16LE(themeNameOff, 52);
	out.writeUInt16LE(wallpaperIdOff, 54);
	out.writeUInt16LE(wallpaperNameOff, 56);
	out.writeUInt16LE(eraFrameOff, 58);

	// Windows (30 bytes each)
	for (let i = 0; i < snapshot.windows.length; i++) {
		const w = snapshot.windows[i];
		const [classOff, titleOff] = winOffsets[i];
		const base = windowsStart + i * VBS2_WINDOW_RECORD_SIZE;
		out.writeUInt32LE(parseHwndHex(w.hwnd), base);
		out.writeUInt32LE(parseHwndHex(w.parentHwnd), base + 4);
		out.writeUInt32LE(w.pid >>> 0, base + 8);
		out.writeUInt32LE(w.tid >>> 0, base + 12);
		out.writeUInt16LE(w.order, base + 16);
		out.writeInt16LE(w.x, base + 18);
		out.writeInt16LE(w.y, base + 20);
		out.writeUInt16LE(w.w, base + 22);
		out.writeUInt16LE(w.h, base + 24);
		out.writeUInt16LE(classOff, base + 26);
		out.writeUInt16LE(titleOff, base + 28);
	}

	// Hot-resume apps (12 bytes each)
	for (let i = 0; i < snapshot.hotResumeApps.length; i++) {
		const app = snapshot.hotResumeApps[i];
		const [appIdOff, sourcePeOff, classOff, titleOff] = appOffsets[i];
		const base = appsStart + i * VBS2_APP_RECORD_SIZE;
		out.writeUInt32LE(parseHwndHex(app.defaultHwnd), base);
		out.writeUInt16LE(appIdOff, base + 4);
		out.writeUInt16LE(sourcePeOff, base + 6);
		out.writeUInt16LE(classOff, base + 8);
		out.writeUInt16LE(titleOff, base + 10);
	}

	// Heap memory snapshot regions (20-byte header + data bytes each)
	let heapCursor = heapsStart;
	for (let i = 0; i < heapRegions.length; i++) {
		const region = heapRegions[i];
		const rNameOff = heapNameOffsets[i];
		out.writeUInt32LE(region.regionId >>> 0, heapCursor);
		out.writeUInt32LE(region.ownerHwnd >>> 0, heapCursor + 4);
		out.writeUInt32LE(region.baseAddr >>> 0, heapCursor + 8);
		out.writeUInt16LE(region.flags & 0xffff, heapCursor + 12);
		out.writeUInt16LE(rNameOff, heapCursor + 14);
		out.writeUInt32LE(region.data.byteLength >>> 0, heapCursor + 16);
		region.data.copy(out, heapCursor + VBS2_HEAP_REGION_HEADER_SIZE);
		heapCursor += VBS2_HEAP_REGION_HEADER_SIZE + region.data.byteLength;
	}

	strBuf.copy(out, stringsStart);
	return out;
}

function packVbs2Brotli11(snapshot) {
	const inner = encodeInnerPayloadFromJson(snapshot);
	const crc32 = ieeeCrc32(inner);
	const compressed = zlib.brotliCompressSync(inner, {
		params: {
			[zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_GENERIC,
			[zlib.constants.BROTLI_PARAM_QUALITY]: 11,
			[zlib.constants.BROTLI_PARAM_SIZE_HINT]: inner.byteLength,
		},
	});

	const build = snapshot.edition.build >>> 0;
	const flags =
		(build >= 6000 ? VBS2_FLAG_DWM_ENABLED : 0) |
		(build >= 2600 ? VBS2_FLAG_UXTHEME_ENABLED : 0);

	const header = Buffer.allocUnsafe(VBS2_HEADER_SIZE);
	header.writeUInt32LE(VBS2_MAGIC, 0);
	header.writeUInt16LE(VBS2_VERSION, 4);
	header.writeUInt8(VBS2_CODEC_BROTLI_11, 6);
	header.writeUInt8(editionIdFromSlug(snapshot.edition.id), 7);
	header.writeUInt8(fontSmoothingCode(snapshot.edition.fontSmoothingMode), 8);
	header.writeUInt8(flags, 9);
	header.writeUInt16LE(snapshot.edition.viewport.width, 10);
	header.writeUInt16LE(snapshot.edition.viewport.height, 12);
	header.writeUInt8(snapshot.edition.taskbarHeight, 14);
	header.writeUInt8(snapshot.edition.titlebarHeight, 15);
	header.writeUInt32LE(inner.byteLength >>> 0, 16);
	header.writeUInt32LE(compressed.byteLength >>> 0, 20);
	header.writeUInt32LE(crc32 >>> 0, 24);
	header.writeUInt32LE(parseHwndHex(snapshot.nextHwnd), 28);

	return {
		vbs2: Buffer.concat([header, compressed]),
		innerLen: inner.byteLength,
		compressedLen: compressed.byteLength,
		crc32,
	};
}

function decodeVbs2WithZlib(buf) {
	if (buf.byteLength < VBS2_HEADER_SIZE || buf.readUInt32LE(0) !== VBS2_MAGIC) {
		throw new Error('Invalid VBS2 magic');
	}
	const codec = buf.readUInt8(6);
	const uncompressedLen = buf.readUInt32LE(16);
	const compressedLen = buf.readUInt32LE(20);
	const expectedCrc = buf.readUInt32LE(24);
	const body = buf.subarray(VBS2_HEADER_SIZE, VBS2_HEADER_SIZE + compressedLen);
	const payload = codec === VBS2_CODEC_BROTLI_11 ? zlib.brotliDecompressSync(body) : body;
	if (payload.byteLength !== uncompressedLen) {
		throw new Error('Uncompressed length mismatch');
	}
	const actualCrc = ieeeCrc32(payload);
	if (actualCrc !== expectedCrc) {
		throw new Error('CRC-32 mismatch');
	}
	const windowCount = payload.readUInt16LE(32);
	const appCount = payload.readUInt16LE(34);
	const heapRegionCount = payload.readUInt16LE(36);
	let cursor =
		VBS2_PAYLOAD_FIXED_SIZE +
		windowCount * VBS2_WINDOW_RECORD_SIZE +
		appCount * VBS2_APP_RECORD_SIZE;
	for (let i = 0; i < heapRegionCount; i++) {
		const dataLen = payload.readUInt32LE(cursor + 16);
		cursor += VBS2_HEAP_REGION_HEADER_SIZE + dataLen;
	}
	const strTable = payload.subarray(cursor);
	const readStr = (off) => {
		const len = strTable.readUInt16LE(off);
		return strTable.subarray(off + 2, off + 2 + len).toString('utf8');
	};
	return {
		id: readStr(payload.readUInt16LE(44)),
		windowCount,
		appCount,
		heapRegionCount,
	};
}

function main() {
	const indexPath = path.join(REPLAYS_DIR, 'index.json');
	const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));

	const manifestEntries = [];
	const benchInputs = [];
	let totalJsonBytes = 0;
	let totalInnerBytes = 0;
	let totalVbs2Bytes = 0;
	let totalHeapRegions = 0;
	let totalHeapDataBytes = 0;

	for (const entry of index.editions) {
		const jsonPath = path.join(REPLAYS_DIR, `${entry.id}.snapshot.json`);
		const jsonText = fs.readFileSync(jsonPath, 'utf8');
		const jsonBytes = Buffer.byteLength(jsonText, 'utf8');
		const parsed = JSON.parse(jsonText);
		const expanded = buildExpandedSnapshot(parsed);

		const { vbs2, innerLen, compressedLen, crc32 } = packVbs2Brotli11(expanded);
		const outPath = path.join(REPLAYS_DIR, `${entry.id}.vbs2`);
		fs.writeFileSync(outPath, vbs2);

		const sha256 = crypto.createHash('sha256').update(vbs2).digest('hex');
		const reductionPct = (1 - vbs2.byteLength / innerLen) * 100;
		const compressionRatio = innerLen / vbs2.byteLength;
		const heapDataBytes = expanded.heapRegions.reduce((acc, r) => acc + r.data.byteLength, 0);

		totalJsonBytes += jsonBytes;
		totalInnerBytes += innerLen;
		totalVbs2Bytes += vbs2.byteLength;
		totalHeapRegions += expanded.heapRegions.length;
		totalHeapDataBytes += heapDataBytes;

		manifestEntries.push({
			id: entry.id,
			editionId: editionIdFromSlug(entry.id),
			name: entry.name,
			build: entry.build,
			vbs2Url: `/replays/${entry.id}.vbs2`,
			windowCount: expanded.windows.length,
			hotResumeAppCount: expanded.hotResumeApps.length,
			heapRegionCount: expanded.heapRegions.length,
			heapDataBytes,
			jsonBytes,
			uncompressedInnerBytes: innerLen,
			compressedBodyBytes: compressedLen,
			vbs2Bytes: vbs2.byteLength,
			compressionRatio: Number(compressionRatio.toFixed(2)),
			reductionPct: Number(reductionPct.toFixed(2)),
			payloadCrc32: `0x${crc32.toString(16).padStart(8, '0')}`,
			sha256,
		});
		benchInputs.push({ id: entry.id, jsonText, vbs2 });
	}

	// Benchmark decode speed: 500 iterations across all 11 editions
	const iterations = 500;
	for (const item of benchInputs) {
		JSON.parse(item.jsonText);
		decodeVbs2WithZlib(item.vbs2);
	}

	const tJsonStart = performance.now();
	for (let iter = 0; iter < iterations; iter++) {
		for (const item of benchInputs) {
			JSON.parse(item.jsonText);
		}
	}
	const jsonTotalMs = performance.now() - tJsonStart;

	const tVbs2Start = performance.now();
	for (let iter = 0; iter < iterations; iter++) {
		for (const item of benchInputs) {
			decodeVbs2WithZlib(item.vbs2);
		}
	}
	const vbs2TotalMs = performance.now() - tVbs2Start;

	const totalOps = iterations * benchInputs.length;
	const jsonUsPerSnapshot = (jsonTotalMs * 1000) / totalOps;
	const vbs2UsPerSnapshot = (vbs2TotalMs * 1000) / totalOps;
	const totalReductionPct = (1 - totalVbs2Bytes / totalInnerBytes) * 100;
	const totalCompressionRatio = totalInnerBytes / totalVbs2Bytes;

	const manifest = {
		format: 'VBS2',
		version: VBS2_VERSION,
		codec: 'brotli-11',
		editionCount: manifestEntries.length,
		totalHeapRegions,
		totalHeapDataBytes,
		totalJsonBytes,
		totalUncompressedInnerBytes: totalInnerBytes,
		totalVbs2Bytes,
		totalCompressionRatio: Number(totalCompressionRatio.toFixed(2)),
		totalReductionPct: Number(totalReductionPct.toFixed(2)),
		benchmark: {
			iterations,
			jsonAvgDecodeUs: Number(jsonUsPerSnapshot.toFixed(2)),
			vbs2ZlibAvgDecodeUs: Number(vbs2UsPerSnapshot.toFixed(2)),
		},
		editions: manifestEntries,
	};

	const manifestPath = path.join(REPLAYS_DIR, 'vbs2-manifest.json');
	fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

	console.log('VBS2 Brotli-11 Snapshot Pack Report (OS HWNDs + Full Heap Regions)');
	console.log('-------------------------------------------------------------------------------------');
	for (const m of manifestEntries) {
		console.log(
			`${m.id.padEnd(7)} Apps=${String(m.hotResumeAppCount).padStart(2)} | Heaps=${String(m.heapRegionCount).padStart(2)} (${String(m.heapDataBytes).padStart(4)} B) | Inner=${String(m.uncompressedInnerBytes).padStart(4)} B | VBS2=${String(m.vbs2Bytes).padStart(4)} B | ${m.compressionRatio.toFixed(2)}x (-${m.reductionPct.toFixed(2)}%) | CRC32=${m.payloadCrc32}`,
		);
	}
	console.log('-------------------------------------------------------------------------------------');
	console.log(
		`TOTAL   Heaps=${totalHeapRegions} (${totalHeapDataBytes} B) | Inner=${totalInnerBytes} B | VBS2=${totalVbs2Bytes} B | ${totalCompressionRatio.toFixed(2)}x (-${totalReductionPct.toFixed(2)}%)`,
	);
	console.log(
		`DECODE  JSON.parse=${jsonUsPerSnapshot.toFixed(2)} us/snap | VBS2(zlib+bin)=${vbs2UsPerSnapshot.toFixed(2)} us/snap (${iterations}x${benchInputs.length} runs)`,
	);
	console.log(`Wrote ${manifestEntries.length} .vbs2 files and ${path.relative(REPO_ROOT, manifestPath)}`);
}

main();
