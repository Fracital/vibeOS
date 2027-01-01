#!/usr/bin/env -S node --experimental-transform-types
// Replaces all mock .TXT / .BAT / .CMD license/echo stubs in classic Windows
// VDS1 snapshots (win30, win31, win95, win98, winnt35, winnt4) with real
// executable launchers (.COM via port 0x51A for DOS/Win16/9x, Ring-3-safe
// Win32 GUI PE32 .EXE via CPUID 0x40000099 for NT 3.51 / NT 4.0) and updates
// Program Manager .GRP / Explorer .LNK references and RAM-cached copies.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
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

const { buildDosComLauncher } = await import('../src/dos/hostLaunchStub.ts');
import { buildWin16AppForId } from './build-win16-apps.mjs';

const TARGETS = {
	win203:  { dataStart: 102, spc: 8,  mode: 'win16' },
	win30:   { dataStart: 190, spc: 4,  mode: 'win16' },
	win31:   { dataStart: 226, spc: 4,  mode: 'win16', fat1: 64, fat2: 129, allocStart: 12032 },
	win95:   { dataStart: 546, spc: 16, mode: 'exe', fat1: 64, fat2: 289, allocStart: 57350 },
	win98:   { dataStart: 396, spc: 16, mode: 'exe', fat1: 64, fat2: 214, allocStart: 38150 },
	winnt35: { dataStart: 400, spc: 8,  mode: 'exe' },
	winnt4:  { dataStart: 596, spc: 16, mode: 'exe' },
};

const DOS_COM_LAUNCHER_SIG = Buffer.from([
	0xbe, 0x0e, 0x01, 0xba, 0x1a, 0x05, 0xac, 0xee, 0x84, 0xc0, 0x75, 0xfa, 0xcd, 0x20,
]);
const CPUID_LAUNCHER_SIG = Buffer.from([0xb8, 0x99, 0x00, 0x00, 0x40, 0x0f, 0xa2]);
const WIN16_LEGACY_051B_SIG = Buffer.from([
	0xfc, 0xba, 0x1b, 0x05, 0xbe, 0x10, 0x00, 0xac, 0xee, 0x84, 0xc0, 0x75, 0xfa,
]);
const VIBE_CFG_MAGIC_FULL = Buffer.from('VIBE\0\0\0\0', 'ascii');
const WIN32_LAUNCHER_TMP_DIR = '/home/dev/.cache/vibebox/snapshots/ephemeral/win32_hwnd_build';
const WIN32_LAUNCHER_MAX_SIZE = 3584;

// Compact resident Win32 GUI launcher:
// - Registers a real WS_OVERLAPPEDWINDOW so Windows draws the border/titlebar/menu
// - Emits 16-byte LE HWND_SYNC (0x051C, opcode=1) from GetClientRect + ClientToScreen
//   on WM_MOVE, WM_SIZE, WM_SHOWWINDOW, and WM_ACTIVATE
// - Emits HWND_DESTROY (0x051C, opcode=2) on WM_DESTROY before PostQuitMessage(0)
const WIN32_HWND_LAUNCHER_C = `
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

typedef struct {
	char magic[4];
	char app_id[124];
} VibeAppConfig;

__attribute__((section(".rdata.vibe"), used))
static volatile const VibeAppConfig VIBE_CFG = {
	{ 'V', 'I', 'B', 'E' },
	""
};

static volatile unsigned char g_visible = 0;
static volatile unsigned char g_focused = 0;
static volatile unsigned char g_maximized = 0;

static EXCEPTION_DISPOSITION __cdecl port_seh(
	EXCEPTION_RECORD *rec,
	void *frame,
	CONTEXT *ctx,
	void *disp
) {
	(void)rec;
	(void)disp;
	ctx->Eip = ((DWORD *)frame)[2];
	return ExceptionContinueExecution;
}

static __attribute__((noinline)) void out_bytes_seh(unsigned short port, const unsigned char *buf, unsigned int len) {
	if (!buf || !len) return;
	volatile struct {
		DWORD next;
		DWORD handler;
		DWORD recover_eip;
	} reg;
	reg.handler = (DWORD)(void *)port_seh;
	DWORD saved_next = 0;
	__asm__ __volatile__(
		"movl $2f, %[rec]\\n\\t"
		"movl %%fs:0, %[tmp]\\n\\t"
		"movl %[tmp], %[nxt]\\n\\t"
		"movl %[regp], %%fs:0\\n\\t"
		"cld\\n\\t"
		"1:\\n\\t"
		"lodsb\\n\\t"
		"outb %%al, %%dx\\n\\t"
		"decl %%ecx\\n\\t"
		"jnz 1b\\n\\t"
		"2:\\n\\t"
		"movl %[tmp], %%fs:0\\n\\t"
		: [tmp] "=&r"(saved_next), [nxt] "=m"(reg.next), [rec] "=m"(reg.recover_eip),
		  "+S"(buf), "+c"(len)
		: [regp] "r"(&reg), "d"(port)
		: "eax", "cc", "memory"
	);
}

static __attribute__((noinline)) void emit_hwnd_pkt(unsigned char opcode, unsigned char flags, HWND hwnd, short x, short y, unsigned short w, unsigned short h) {
	unsigned char pkt[16];
	DWORD hv = (DWORD)hwnd;
	pkt[0] = 0x56;
	pkt[1] = 1;
	pkt[2] = opcode;
	pkt[3] = flags;
	pkt[4] = (unsigned char)(hv & 0xff);
	pkt[5] = (unsigned char)((hv >> 8) & 0xff);
	pkt[6] = (unsigned char)((hv >> 16) & 0xff);
	pkt[7] = (unsigned char)((hv >> 24) & 0xff);
	pkt[8] = (unsigned char)((unsigned short)x & 0xff);
	pkt[9] = (unsigned char)(((unsigned short)x >> 8) & 0xff);
	pkt[10] = (unsigned char)((unsigned short)y & 0xff);
	pkt[11] = (unsigned char)(((unsigned short)y >> 8) & 0xff);
	pkt[12] = (unsigned char)(w & 0xff);
	pkt[13] = (unsigned char)((w >> 8) & 0xff);
	pkt[14] = (unsigned char)(h & 0xff);
	pkt[15] = (unsigned char)((h >> 8) & 0xff);
	out_bytes_seh(0x051C, pkt, 16);
}

static __attribute__((noinline)) void emit_hwnd_sync(HWND hwnd) {
	RECT rc;
	POINT pt;
	pt.x = 0;
	pt.y = 0;
	GetClientRect(hwnd, &rc);
	ClientToScreen(hwnd, &pt);
	unsigned char flags = 0;
	if (g_visible) flags |= 1;
	if (g_focused) flags |= 2;
	if (IsIconic(hwnd)) flags |= 4;
	if (g_maximized) flags |= 8;
	emit_hwnd_pkt(
		1,
		flags,
		hwnd,
		(short)pt.x,
		(short)pt.y,
		(unsigned short)(rc.right - rc.left),
		(unsigned short)(rc.bottom - rc.top)
	);
}

static LRESULT CALLBACK vibe_wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
	switch (msg) {
	case WM_MOVE:
		emit_hwnd_sync(hwnd);
		break;
	case WM_SIZE:
		g_maximized = (wp == SIZE_MAXIMIZED) ? 1 : 0;
		emit_hwnd_sync(hwnd);
		break;
	case WM_SHOWWINDOW:
		g_visible = wp ? 1 : 0;
		emit_hwnd_sync(hwnd);
		break;
	case WM_ACTIVATE:
		g_focused = (LOWORD(wp) != WA_INACTIVE) ? 1 : 0;
		emit_hwnd_sync(hwnd);
		break;
	case WM_DESTROY:
		emit_hwnd_pkt(2, 0, hwnd, 0, 0, 0, 0);
		PostQuitMessage(0);
		return 0;
	}
	return DefWindowProcA(hwnd, msg, wp, lp);
}

void __stdcall vibeapp_entry(void) {
	char app_id[124];
	int i = 0;
	while (i < 110) {
		char c = VIBE_CFG.app_id[i];
		if (!c) break;
		app_id[i++] = c;
	}
	app_id[i] = '\\0';

	HINSTANCE hinst = GetModuleHandleA(NULL);
	WNDCLASSA wc;
	for (unsigned k = 0; k < sizeof(wc); k++) ((char *)&wc)[k] = 0;
	wc.style = CS_HREDRAW | CS_VREDRAW;
	wc.lpfnWndProc = vibe_wnd_proc;
	wc.hInstance = hinst;
	wc.lpszClassName = "VibeW32App";
	RegisterClassA(&wc);

	HWND hwnd = CreateWindowExA(
		0,
		"VibeW32App",
		app_id[0] ? app_id : "vibeOS",
		WS_OVERLAPPEDWINDOW,
		CW_USEDEFAULT,
		CW_USEDEFAULT,
		CW_USEDEFAULT,
		CW_USEDEFAULT,
		NULL,
		NULL,
		hinst,
		NULL
	);
	if (!hwnd) ExitProcess(1);

	ShowWindow(hwnd, SW_SHOWNORMAL);
	UpdateWindow(hwnd);
	emit_hwnd_sync(hwnd);

	MSG msg;
	while (GetMessageA(&msg, NULL, 0, 0) > 0) {
		TranslateMessage(&msg);
		DispatchMessageA(&msg);
	}
	ExitProcess(0);
}
`;

const WIN32_HWND_LAUNCHER_LD = `
OUTPUT_FORMAT(pei-i386)
SECTIONS {
  . = SIZEOF_HEADERS;
  . = ALIGN(0x1000);
  .text __image_base__ + 0x1000 : {
    *(.text*)
    *(.rdata*)
    *(.rodata*)
  }
  .data BLOCK(0x1000) : {
    *(.data*)
    *(.bss*)
  }
  .idata BLOCK(0x1000) : {
    SORT(*)(.idata$2)
    SORT(*)(.idata$3)
    LONG(0); LONG(0); LONG(0); LONG(0); LONG(0);
    SORT(*)(.idata$4)
    SORT(*)(.idata$5)
    SORT(*)(.idata$6)
    SORT(*)(.idata$7)
  }
  /DISCARD/ : {
    *(.eh_frame*)
    *(.comment*)
    *(.reloc*)
    *(.ctors*)
    *(.dtors*)
  }
}
`;

let cachedWin32HwndBase = null;
function compileWin32HwndLauncherBase() {
	mkdirSync(WIN32_LAUNCHER_TMP_DIR, { recursive: true });
	const srcPath = resolve(WIN32_LAUNCHER_TMP_DIR, `win32_hwnd_${process.pid}.c`);
	const ldPath = resolve(WIN32_LAUNCHER_TMP_DIR, `win32_hwnd_${process.pid}.ld`);
	const exePath = resolve(WIN32_LAUNCHER_TMP_DIR, `win32_hwnd_${process.pid}.exe`);
	try {
		writeFileSync(srcPath, WIN32_HWND_LAUNCHER_C, 'utf8');
		writeFileSync(ldPath, WIN32_HWND_LAUNCHER_LD, 'utf8');
		execFileSync(
			'i686-w64-mingw32-gcc',
			[
				'-Oz',
				'-fomit-frame-pointer',
				'-fno-asynchronous-unwind-tables',
				'-fno-unwind-tables',
				'-fno-ident',
				'-mwindows',
				'-nostdlib',
				'-e', '_vibeapp_entry@0',
				'-s',
				'-Wl,--major-subsystem-version,3,--minor-subsystem-version,10,--major-os-version,1,--minor-os-version,0',
				'-Wl,--file-alignment=512',
				'-Wl,--section-alignment=4096',
				'-T', ldPath,
				srcPath,
				'-o', exePath,
				'-lkernel32',
				'-luser32',
			],
			{ stdio: 'pipe' }
		);
		const raw = readFileSync(exePath);
		if (raw.length > WIN32_LAUNCHER_MAX_SIZE) {
			throw new Error(`Compiled Win32 HWND launcher is ${raw.length} bytes (max ${WIN32_LAUNCHER_MAX_SIZE})`);
		}
		const exe = Buffer.alloc(WIN32_LAUNCHER_MAX_SIZE);
		raw.copy(exe, 0);
		// Mark .idata writable so Win95 through Win11 PE loaders can patch IAT in place.
		const eLfanew = exe.readUInt32LE(0x3c);
		const numSections = exe.readUInt16LE(eLfanew + 6);
		const optHdrSize = exe.readUInt16LE(eLfanew + 20);
		const secTable = eLfanew + 24 + optHdrSize;
		for (let i = 0; i < numSections; i++) {
			const off = secTable + i * 40;
			const name = exe.subarray(off, off + 8).toString('ascii').replace(/\0+$/, '');
			if (name === '.idata') {
				const ch = exe.readUInt32LE(off + 36);
				exe.writeUInt32LE((ch | 0x80000000) >>> 0, off + 36);
			}
		}
		const cfgOff = exe.indexOf(VIBE_CFG_MAGIC_FULL);
		if (cfgOff === -1 || exe.indexOf(VIBE_CFG_MAGIC_FULL, cfgOff + 4) !== -1) {
			throw new Error('Could not locate unique VIBE config block in Win32 HWND launcher');
		}
		return { exe, rawSize: raw.length, cfgOff };
	} finally {
		for (const p of [srcPath, ldPath, exePath]) {
			if (existsSync(p)) {
				try { unlinkSync(p); } catch {}
			}
		}
	}
}

export function buildWin32HwndExe(appId = '') {
	const id = String(appId || '').trim();
	if (id.length > 122) {
		throw new Error(`Invalid appId for Win32 HWND launcher (max 122 chars): ${JSON.stringify(appId)}`);
	}
	if (!cachedWin32HwndBase) {
		cachedWin32HwndBase = compileWin32HwndLauncherBase();
	}
	const out = Buffer.from(cachedWin32HwndBase.exe);
	out.fill(0, cachedWin32HwndBase.cfgOff + 4, cachedWin32HwndBase.cfgOff + 128);
	if (id.length > 0) {
		out.write(id, cachedWin32HwndBase.cfgOff + 4, 'ascii');
	}
	return out;
}

let cachedVibeCfgOff = -1;
function getVibeCfgOff() {
	if (cachedVibeCfgOff === -1) {
		cachedVibeCfgOff = buildWin32HwndExe('').indexOf(VIBE_CFG_MAGIC_FULL);
	}
	return cachedVibeCfgOff;
}
const LEGACY_VIBEAPP_SIG = Buffer.from('Vsupermium\0supermium_classic\0', 'latin1');
const WIN16_WINMINE_SIG = Buffer.from('C:\\WINDOWS\\WINMINE.EXE\0', 'ascii');

const APP_RULES = [
	[/antigrav/i, 'antigravity'],
	[/claude/i, 'claude'],
	[/vs[_ ]?code|visual studio code/i, 'vscode'],
	[/cursor/i, 'cursor'],
	[/opencode/i, 'opencode'],
	[/vesktop/i, 'vesktop'],
	[/prism/i, 'game-minecraft-launcher'],
	[/\bdoom\b/i, 'game-doom-win32'],
	[/winmine|minesweeper/i, 'win2k-winmine'],
	[/\bsol\b|solitaire/i, 'win2k-sol'],
	[/freecell/i, 'win2k-freecell'],
	[/mshearts|hearts/i, 'winxp-mshearts'],
	[/spider/i, 'winxp-spider'],
	[/pinball|3dpinbal/i, 'winxp-pinball'],
	[/cavestr|cavestor|cave[_ ]?story/i, 'vapp-cavestory'],
	[/freeciv/i, 'vapp-freeciv'],
	[/hover/i, 'vapp-hover'],
	[/skifree/i, 'vapp-skifree'],
	[/nethack/i, 'vapp-nethack'],
	[/bowep|entertainment pack/i, 'vapp-bowep'],
	[/msnzone|msngamin|gaming[_ ]?zone/i, 'vapp-msn-gaming-zone'],
	[/reversi/i, 'vapp-bowep'],
	[/k-?meleon|kmeleon/i, 'vapp-kmforwin2k'],
	[/iexplore|internet[_ ]?explorer|\binternet\b/i, 'browser'],
	[/lynx/i, 'vapp-lynx'],
	[/msimn|outlook/i, 'vapp-outlook-express'],
	[/msmsgs|msnmesse|messenger/i, 'vapp-messenger'],
	[/cchat|microsoft[_ ]?chat/i, 'vapp-microsoft-chat'],
	[/netmeet/i, 'vapp-netmeeting'],
	[/fpxpress|frontpag/i, 'vapp-frontpage-express'],
	[/atomicwb|atomicwe|atomic[_ ]?web/i, 'vapp-atomicweb'],
	[/atomicft|atomic[_ ]?ftp/i, 'vapp-atomicftp'],
	[/dev-?cpp|devc__/i, 'vapp-dev-cpp'],
	[/fasm|flat assembler/i, 'vapp-fasm'],
	[/idafree|ida[_ ]?free/i, 'vapp-idafree'],
	[/notepad\+\+|notepadp|notepa~1/i, 'vapp-notepadpp'],
	[/jasspa|microe/i, 'vapp-jasspa'],
	[/\bvfp\b|visual[_ ]?foxpro|visualfo/i, 'vapp-vfp'],
	[/picoxt/i, 'vapp-picoxt'],
	[/\bpce\b|pceemula|pce[_ ]?em/i, 'vapp-pce'],
	[/regedit|registry/i, 'win2k-regedit'],
	[/taskmgr|taskmana|task[_ ]?m/i, 'win2k-taskmgr'],
	[/mspaint|\bpaint\b/i, 'winxp-mspaint'],
	[/mplay32|media[_ ]?player|windowsm/i, 'winxp-mplay32'],
	[/audacity/i, 'vapp-audacity'],
	[/blender/i, 'vapp-blender'],
	[/inkscape/i, 'vapp-inkscape'],
	[/gimp/i, 'vapp-gimp'],
	[/milkytr/i, 'vapp-milkytracker'],
	[/winamp/i, 'vapp-winamp'],
	[/moviem|movie[_ ]?maker/i, 'vapp-movie-maker'],
	[/sndrec32|soundrec|sound[_ ]?recorder/i, 'vapp-sndrec32'],
	[/sndvol32|volumeco|volume[_ ]?control/i, 'winxp-sndvol32'],
	[/xaos/i, 'vapp-xaos'],
	[/winzip/i, 'vapp-winzip'],
	[/winrar/i, 'vapp-winrar'],
	[/cinebnch|cinebenc|cinebench/i, 'vapp-cinebench'],
	[/3dmark|madonion/i, 'vapp-madonion'],
	[/superpi|super[_ ]?pi/i, 'vapp-superpi'],
	[/foxit/i, 'vapp-foxit'],
	[/everyth/i, 'vapp-everything'],
	[/charmap|character[_ ]?map/i, 'winxp-charmap'],
	[/dxdiag|directx/i, 'winxp-dxdiag'],
	[/winver|aboutwin|about[_ ]?windows/i, 'winxp-winver'],
	[/wordpad/i, 'winxp-wordpad'],
	[/notepad/i, 'win2k-notepad'],
	[/calc/i, 'win2k-calc'],
	[/hypertrm|hyperterminal/i, 'vapp-hypertrm'],
	[/oracle[_ ]?java|oracleja|\bjava\b/i, 'vapp-oracle-java'],
	[/netshow/i, 'vapp-netshow'],
	[/online/i, 'vapp-online-services'],
	[/photov|photo[_ ]?viewer/i, 'vapp-windows-photo-viewer'],
	[/\bplus\b|ms[_ ]plus/i, 'vapp-plus'],
	[/realpl|realplayer/i, 'vapp-real'],
	[/sidebar|windowss/i, 'vapp-windows-sidebar'],
	[/winmail|windows[_ ]?mail/i, 'vapp-windows-mail'],
	[/\bcmd\b|command/i, 'winxp-cmd'],
	[/microsof/i, 'vapp-microsoft-chat'],
];

function resolveAppId(content, filename) {
	// Prefer content (e.g. "@echo Claude - vibeOS (Darcy Reed)" or "Internet Explorer\n===")
	// because 8.3 names like HYPERT~1 or C021 can be ambiguous.
	const head = content.slice(0, 160);
	for (const [re, id] of APP_RULES) {
		if (re.test(head)) return id;
	}
	if (filename) {
		for (const [re, id] of APP_RULES) {
			if (re.test(filename)) return id;
		}
	}
	return 'browser';
}

function lfnChecksum(shortName11) {
	let sum = 0;
	for (let i = 0; i < 11; i++) {
		sum = (((sum & 1) ? 0x80 : 0) + (sum >> 1) + shortName11[i]) & 0xff;
	}
	return sum;
}

// Replace ASCII pattern in-place in a Buffer, NUL-padding if replacement is shorter.
function replaceAsciiPatternInPlace(buf, regex, replacer) {
	const text = buf.toString('latin1');
	let count = 0;
	let match;
	regex.lastIndex = 0;
	while ((match = regex.exec(text)) !== null) {
		const orig = match[0];
		const rep = replacer(match);
		if (!rep || rep.length > orig.length) continue;
		const off = match.index;
		buf.write(rep, off, rep.length, 'latin1');
		if (rep.length < orig.length) {
			buf.fill(0, off + rep.length, off + orig.length);
		}
		count++;
	}
	return count;
}

// Replace UTF-16LE ASCII-range pattern in-place in a Buffer, NUL-padding if replacement is shorter.
// Scans both even (0) and odd (1) byte alignments because VDS1 RAM payload pages may not be 2-byte aligned.
function replaceUtf16PatternInPlace(buf, regex, replacer) {
	let count = 0;
	for (const align of [0, 1]) {
		const usableLen = (buf.length - align) & ~1;
		if (usableLen < 4) continue;
		const view = buf.subarray(align, align + usableLen);
		const text = view.toString('utf16le');
		regex.lastIndex = 0;
		let match;
		while ((match = regex.exec(text)) !== null) {
			const orig = match[0];
			const rep = replacer(match);
			if (!rep || rep.length > orig.length) continue;
			const byteOff = align + match.index * 2;
			const origBytes = orig.length * 2;
			const repBuf = Buffer.from(rep, 'utf16le');
			repBuf.copy(buf, byteOff);
			if (repBuf.length < origBytes) {
				buf.fill(0, byteOff + repBuf.length, byteOff + origBytes);
			}
			count++;
		}
	}
	return count;
}

// Replace UTF-16LE suffix like `.bat` -> `.com` or `.cmd` -> `.exe` (same length, case-preserving)
function replaceUtf16ExtensionInPlace(buf, fromExt, toExt) {
	const fromLo = Buffer.from('.' + fromExt.toLowerCase(), 'utf16le');
	const fromHi = Buffer.from('.' + fromExt.toUpperCase(), 'utf16le');
	const toLo = Buffer.from('.' + toExt.toLowerCase(), 'utf16le');
	const toHi = Buffer.from('.' + toExt.toUpperCase(), 'utf16le');
	let count = 0;
	for (const [needle, rep] of [[fromLo, toLo], [fromHi, toHi]]) {
		let idx = 0;
		while ((idx = buf.indexOf(needle, idx)) !== -1) {
			// Check context within 64 bytes before: must mention VIBEOS
			const ctxStart = Math.max(0, idx - 96);
			const ctx = buf.subarray(ctxStart, idx).toString('utf16le');
			if (/vibeos/i.test(ctx)) {
				rep.copy(buf, idx);
				count++;
			}
			idx += needle.length;
		}
	}
	return count;
}

// Update preceding FAT LFN entries when an 8.3 entry's extension changes (e.g. CMD -> EXE).
function patchPrecedingLfn(buf, entryOff, oldExt, newExt) {
	const newCsum = lfnChecksum(buf.subarray(entryOff, entryOff + 11));
	let o = entryOff - 32;
	while (o >= 0 && buf[o + 11] === 0x0f && buf[o] !== 0xe5) {
		buf[o + 13] = newCsum;
		// Also patch .oldExt -> .newExt in the 13 UTF-16LE chars of this LFN entry
		const charOffsets = [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30];
		let chars = '';
		for (const co of charOffsets) {
			const code = buf.readUInt16LE(o + co);
			chars += code === 0 || code === 0xffff ? '\0' : String.fromCharCode(code);
		}
		const idx = chars.toLowerCase().indexOf('.' + oldExt.toLowerCase());
		if (idx !== -1 && idx + 4 <= charOffsets.length) {
			const isUpper = chars[idx + 1] === oldExt[0].toUpperCase();
			const rep = '.' + (isUpper ? newExt.toUpperCase() : newExt.toLowerCase());
			for (let i = 0; i < 4; i++) {
				buf.writeUInt16LE(rep.charCodeAt(i), o + charOffsets[idx + i]);
			}
		}
		if (buf[o] & 0x40) break; // last LFN entry
		o -= 32;
	}
}

function buildLauncherBytes(appId, cfg, snap) {
	if (cfg.mode === 'com') return buildDosComLauncher(appId);
	if (cfg.mode === 'win16') return buildWin16AppForId(appId, snap);
	return buildWin32HwndExe(appId);
}

function isPe32Header(sec) {
	if (!sec || sec[0] !== 0x4d || sec[1] !== 0x5a) return false;
	const lfanew = sec.readUInt32LE(0x3c);
	return lfanew >= 0x40 && lfanew + 4 <= 512 && sec[lfanew] === 0x50 && sec[lfanew + 1] === 0x45 && sec[lfanew + 2] === 0 && sec[lfanew + 3] === 0;
}

function extractWinnt4C0xxMap(dirty, payload) {
	const map = new Map();
	const scanText = (t) => {
		const re = /\\([^\\/\r\n]+)\.(?:cmd|lnk)\s*->\s*C:\\VIBEOS\\CMD\\(c\d{3})\.(?:cmd|exe)/gi;
		let m;
		while ((m = re.exec(t)) !== null) {
			map.set(m[2].toUpperCase(), m[1]);
		}
	};
	const sortedLbas = [...dirty.keys()].sort((a, b) => a - b);
	let i = 0;
	while (i < sortedLbas.length) {
		let j = i;
		while (j + 1 < sortedLbas.length && sortedLbas[j + 1] === sortedLbas[j] + 1) j++;
		const buf = Buffer.concat(sortedLbas.slice(i, j + 1).map((l) => dirty.get(l)));
		scanText(buf.toString('latin1'));
		i = j + 1;
	}
	scanText(payload.toString('latin1'));
	return map;
}

function scrubPatternInPlace(buf, regex) {
	const text = buf.toString('latin1');
	let count = 0;
	let m;
	regex.lastIndex = 0;
	while ((m = regex.exec(text)) !== null) {
		buf.fill(0, m.index, m.index + m[0].length);
		count++;
	}
	return count;
}

function rebakeSnapshot(snap, cfg) {
	const snapPath = resolve(`public/vibedos-states/${snap}.vds.br`);
	const raw = zlib.brotliDecompressSync(readFileSync(snapPath));
	const metaLen = raw.readUInt32LE(8);
	const meta = JSON.parse(raw.subarray(12, 12 + metaLen).toString('utf8'));
	const payload = Buffer.from(raw.subarray(12 + metaLen));

	const dirty = new Map();
	for (const s of meta.ide.drives[0].deviceDirtySectors) {
		dirty.set(s.lba, Buffer.from(s.dataB64, 'base64'));
	}

	const winnt4Map = snap === 'winnt4' ? extractWinnt4C0xxMap(dirty, payload) : null;

	// Pre-scan live FAT directory entries on disk to know which clusters are referenced
	const referencedClusters = new Set();
	for (const [, sec] of dirty) {
		for (let o = 0; o + 32 <= sec.length; o += 32) {
			const f = sec[o];
			if (f === 0 || f === 0xe5) continue;
			const attr = sec[o + 11];
			if (attr === 0x0f || (attr & 0x18)) continue;
			const ext = sec.subarray(o + 8, o + 11).toString('ascii');
			if (ext !== 'TXT' && ext !== 'BAT' && ext !== 'CMD' && ext !== 'COM' && ext !== 'EXE') continue;
			const size = sec.readUInt32LE(o + 28);
			if (size === 0 || size > 4096) continue;
			referencedClusters.add(sec.readUInt16LE(o + 26));
		}
	}

	const targetExt = cfg.mode === 'com' ? 'COM' : 'EXE';
	const stubClusters = new Map(); // cluster -> { lba, appId, binBytes, oldExt }
	let orphanScrubbed = 0;

	// 1. Identify every mock stub, legacy .COM launcher, CPUID .EXE, or legacy vibeapp_real.exe in deviceDirtySectors
	for (const [lba, sec] of dirty) {
		if (lba < cfg.dataStart || (lba - cfg.dataStart) % cfg.spc !== 0) continue;
		const cl = (lba - cfg.dataStart) / cfg.spc + 2;
		if ((cfg.mode === 'exe' || cfg.mode === 'win16') && sec.subarray(0, DOS_COM_LAUNCHER_SIG.length).equals(DOS_COM_LAUNCHER_SIG)) {
			if (!referencedClusters.has(cl)) {
				sec.fill(0);
				orphanScrubbed++;
				continue;
			}
			const nul = sec.indexOf(0, DOS_COM_LAUNCHER_SIG.length);
			if (nul > DOS_COM_LAUNCHER_SIG.length && nul < 160) {
				const appId = sec.subarray(DOS_COM_LAUNCHER_SIG.length, nul).toString('ascii');
				const binBytes = buildLauncherBytes(appId, cfg, snap);
				stubClusters.set(cl, { lba, appId, binBytes, str: '', fromExisting: true, oldLen: 1 });
				continue;
			}
		}
		// Recognize existing 1024-byte CPUID 0x40000099 Win32 PE32 launcher
		if (cfg.mode === 'exe' && sec[0] === 0x4d && sec[1] === 0x5a && sec[0x80] === 0x50 && sec[0x81] === 0x45) {
			const sec1 = dirty.get(lba + 1);
			if (sec1 && sec1[0x0a] === 0xb8 && sec1[0x0b] === 0x99 && sec1[0x0e] === 0x40) {
				if (!referencedClusters.has(cl)) {
					sec.fill(0);
					sec1.fill(0);
					orphanScrubbed++;
					continue;
				}
				const idOff = sec1[0x03] === 0x00 && sec1[0x04] === 0x11 ? 0x100 : 0x20;
				const nul = sec1.indexOf(0, idOff);
				if (nul > idOff && nul < idOff + 160) {
					const appId = sec1.subarray(idOff, nul).toString('ascii');
					const binBytes = buildLauncherBytes(appId, cfg, snap);
					stubClusters.set(cl, { lba, appId, binBytes, str: '', fromExisting: true, oldLen: 2 });
					continue;
				}
			}
		}
		// Recognize existing vibeapp_real.exe (3584-byte PE32) so we can upgrade/stamp every copy cleanly
		if (cfg.mode === 'exe' && isPe32Header(sec)) {
			let isVibeapp = false;
			let stampedId = '';
			const cfgOff = getVibeCfgOff();
			const full = Buffer.concat(
				Array.from({ length: 7 }, (_, i) => dirty.get(lba + i) || Buffer.alloc(0))
			);
			if (full.includes(LEGACY_VIBEAPP_SIG)) {
				isVibeapp = true;
			}
			if (cfgOff >= 0 && cfgOff + 128 <= full.length && full.subarray(cfgOff, cfgOff + 4).toString('ascii') === 'VIBE') {
				isVibeapp = true;
				const nul = full.indexOf(0, cfgOff + 4);
				if (nul > cfgOff + 4 && nul < cfgOff + 128) {
					stampedId = full.subarray(cfgOff + 4, nul).toString('ascii');
				}
			}
			if (isVibeapp) {
				if (!referencedClusters.has(cl)) {
					for (let i = 0; i < 7; i++) {
						const sub = dirty.get(lba + i);
						if (sub) sub.fill(0);
					}
					orphanScrubbed++;
					continue;
				}
				if (stampedId) {
					const binBytes = buildLauncherBytes(stampedId, cfg, snap);
					stubClusters.set(cl, { lba, appId: stampedId, binBytes, str: '', fromExisting: true, oldLen: 7 });
				} else {
					stubClusters.set(cl, { lba, appId: '', binBytes: buildLauncherBytes('', cfg, snap), str: '', fromExisting: false, oldLen: 7 });
				}
				continue;
			}
		}
		// Recognize Win16 NE WINMINE.EXE wrapper on win31 in case REVERSI.EXE pointed to it
		if (cfg.mode === 'win16' && sec[0] === 0x4d && sec[1] === 0x5a && sec[0x80] === 0x4e && sec[0x81] === 0x45) {
			if (sec.includes(WIN16_WINMINE_SIG)) {
				stubClusters.set(cl, { lba, appId: 'win2k-winmine', binBytes: sec, str: '', fromExisting: true, isWin16Winmine: true });
				continue;
			}
			// Upgrade legacy 384-byte Win16 NE port 0x051B bounce stubs (e.g. win203.vds.br)
			// to resident HWND_SYNC (0x051C) NE window apps with CW_USEDEFAULT on Win 2.0+.
			if (sec.includes(WIN16_LEGACY_051B_SIG)) {
				if (!referencedClusters.has(cl)) {
					sec.fill(0);
					orphanScrubbed++;
					continue;
				}
				const seg2Off = sec.readUInt16LE(0x80 + 0x48) * 16;
				const seg2Len = sec.readUInt16LE(0x80 + 0x4a);
				const idStart = seg2Off + 0x10;
				const idEnd = Math.min(sec.length, seg2Off + seg2Len);
				const nul = idStart < idEnd ? sec.indexOf(0, idStart) : -1;
				if (nul > idStart && nul <= idEnd) {
					const appId = sec.subarray(idStart, nul).toString('ascii');
					const binBytes = buildLauncherBytes(appId, cfg, snap);
					stubClusters.set(cl, { lba, appId, binBytes, str: '', fromExisting: true, oldLen: 1 });
					continue;
				}
			}
		}
		const str = sec.toString('latin1');
		const isTxt = str.includes('Registered to Darcy Reed');
		const isBat = str.startsWith('@echo') && str.includes('Darcy Reed');
		if (!isTxt && !isBat) continue;
		const appId = resolveAppId(str, '');
		const binBytes = buildLauncherBytes(appId, cfg, snap);
		stubClusters.set(cl, { lba, appId, binBytes, str, fromExisting: false });
	}

	// Scrub any unreferenced CPUID 0x40000099 slack sectors (e.g. winnt4 .LNK cluster sector +1)
	for (const [, sec] of dirty) {
		if (sec.includes(CPUID_LAUNCHER_SIG) && !isPe32Header(sec)) {
			sec.fill(0);
			orphanScrubbed++;
		}
	}

	// 1b. On Win95/98, relocate launcher files to fresh high FAT16 clusters so VCACHE
	// never serves stale 512-byte cached @echo stub sectors from RAM.
	if (cfg.allocStart && cfg.fat1 && cfg.fat2) {
		let nextCl = cfg.allocStart;
		for (const [oldCl] of stubClusters) {
			if (oldCl >= cfg.allocStart && oldCl >= nextCl) {
				nextCl = oldCl + 1;
			}
		}
		const markFat = (cl) => {
			const secIdx = Math.floor(cl / 256);
			const off = (cl % 256) * 2;
			for (const fatBase of [cfg.fat1, cfg.fat2]) {
				const lba = fatBase + secIdx;
				let sec = dirty.get(lba);
				if (!sec) {
					sec = Buffer.alloc(512);
					dirty.set(lba, sec);
				}
				sec.writeUInt16LE(0xffff, off);
			}
		};
		for (const [oldCl, info] of stubClusters) {
			if (oldCl >= cfg.allocStart) {
				info.targetCl = oldCl;
				info.targetLba = info.lba;
				markFat(oldCl);
			} else {
				const newCl = nextCl++;
				info.targetCl = newCl;
				info.targetLba = cfg.dataStart + (newCl - 2) * cfg.spc;
				markFat(newCl);
			}
		}
	} else {
		for (const [oldCl, info] of stubClusters) {
			info.targetCl = oldCl;
			info.targetLba = info.lba;
		}
	}

	// 2. Patch FAT16 directory entries in deviceDirtySectors AND in VDS1 RAM payload (including unaligned VCACHE pages)
	let dirPatchedDisk = 0;
	let dirPatchedRam = 0;
	const stubShortNames = new Map(); // 8-byte short name -> { cl, info }
	const oldHeaders = [];
	const patchDirEntry = (buf, o, isDisk) => {
		const f = buf[o];
		if (f === 0 || f === 0xe5) return;
		const attr = buf[o + 11];
		if (attr === 0x0f || (attr & 0x18)) return;
		const ext = buf.subarray(o + 8, o + 11).toString('ascii');
		if (ext !== 'TXT' && ext !== 'BAT' && ext !== 'CMD' && !((cfg.mode === 'exe' || cfg.mode === 'win16') && (ext === 'COM' || ext === 'EXE'))) return;
		const cl = buf.readUInt16LE(o + 26);
		const info = stubClusters.get(cl);
		if (!info) return;
		const size = buf.readUInt32LE(o + 28);
		// Sanity check: mock stubs, DOS .COM launchers, and Win16/Win32 launchers are <= 4096 bytes
		if (size === 0 || size > 4096) return;
		const short8 = buf.subarray(o, o + 8).toString('ascii');
		const fname = short8.trim();
		if (info.isWin16Winmine) {
			if (fname.toUpperCase() !== 'REVERSI') return;
			info.appId = 'vapp-bowep';
			info.binBytes = buildLauncherBytes('vapp-bowep', cfg, snap);
		}
		if (isDisk) {
			stubShortNames.set(short8, { cl, info });
		}
		// Re-resolve with filename/winnt4 C0xx map if needed (also fix any C0xx stamped 'browser' when map says otherwise)
		const c0xxName = winnt4Map?.get(fname.toUpperCase()) || '';
		if (!info.fromExisting || (snap === 'winnt4' && info.appId === 'browser' && c0xxName)) {
			const refinedId = resolveAppId(info.str || c0xxName, c0xxName || fname);
			if (refinedId !== info.appId) {
				info.appId = refinedId;
				info.binBytes = buildLauncherBytes(refinedId, cfg, snap);
			}
		}
		buf.write(targetExt, o + 8, 3, 'ascii');
		buf.writeUInt16LE(info.targetCl, o + 26);
		buf.writeUInt32LE(info.binBytes.length, o + 28);
		if (ext !== targetExt) {
			patchPrecedingLfn(buf, o, ext, targetExt);
		}
		if (isDisk) dirPatchedDisk++;
		else dirPatchedRam++;
	};

	for (const [, sec] of dirty) {
		for (let o = 0; o + 32 <= sec.length; o += 32) {
			patchDirEntry(sec, o, true);
		}
	}
	// Scan VDS1 RAM payload at ANY alignment for every stub 8.3 short name (Win95/98 VCACHE pages are not 32-byte aligned in payload)
	for (const [short8] of stubShortNames) {
		const needle = Buffer.from(short8, 'ascii');
		let idx = 0;
		while ((idx = payload.indexOf(needle, idx)) !== -1) {
			if (idx + 32 <= payload.length) {
				patchDirEntry(payload, idx, false);
			}
			idx += 8;
		}
	}

	// On NT4, FastFAT CcCache holds unaligned 4 KiB pages in VDS1 payload; patch C0XX    CMD -> C0XX    EXE directly.
	if (snap === 'winnt4') {
		const reC = /C\d{3}    CMD/g;
		const pText = payload.toString('latin1');
		let m;
		while ((m = reC.exec(pText)) !== null) {
			const o = m.index;
			if (o + 32 > payload.length) continue;
			const size = payload.readUInt32LE(o + 28);
			if (size === 0 || size > 4096) continue;
			payload.write('EXE', o + 8, 3, 'ascii');
			payload.writeUInt32LE(buildLauncherBytes('', cfg, snap).length, o + 28);
			patchPrecedingLfn(payload, o, 'CMD', 'EXE');
			dirPatchedRam++;
		}
	}

	// 3. Overwrite target cluster sectors with real .COM / .EXE binaries (capture old headers for RAM cache update)
	let sectorsReplaced = 0;
	for (const [, info] of stubClusters) {
		const oldSec0 = dirty.get(info.lba);
		if (oldSec0 && oldSec0[0] === 0x4d && oldSec0[1] === 0x5a) {
			oldHeaders.push({ hdr: Buffer.from(oldSec0.subarray(0, 256)), bin: info.binBytes });
		}
		const bin = info.binBytes;
		const numSec = Math.ceil(bin.length / 512);
		for (let i = 0; i < numSec; i++) {
			const sec = Buffer.alloc(512);
			sec.set(bin.subarray(i * 512, Math.min(bin.length, (i + 1) * 512)), 0);
			dirty.set(info.targetLba + i, sec);
		}
		sectorsReplaced++;
	}

	// Also scrub any RAM-cached CPUID 0x40000099 or legacy vibeapp_real.exe copies
	if (cfg.mode === 'exe') {
		const genericExe = buildLauncherBytes('', cfg, snap);
		for (const sig of [CPUID_LAUNCHER_SIG, LEGACY_VIBEAPP_SIG]) {
			let idx = 0;
			while ((idx = payload.indexOf(sig, idx)) !== -1) {
				let mzOff = -1;
				for (let probe = idx; probe >= Math.max(0, idx - 3584); probe--) {
					if (
						payload[probe] === 0x4d &&
						payload[probe + 1] === 0x5a &&
						probe + 0x40 <= payload.length &&
						payload.readUInt32LE(probe + 0x3c) < 512 &&
						probe + payload.readUInt32LE(probe + 0x3c) + 2 <= payload.length &&
						payload[probe + payload.readUInt32LE(probe + 0x3c)] === 0x50 &&
						payload[probe + payload.readUInt32LE(probe + 0x3c) + 1] === 0x45
					) {
						mzOff = probe;
						break;
					}
				}
				if (mzOff !== -1 && mzOff + genericExe.length <= payload.length) {
					let ramExe = genericExe;
					if (sig === CPUID_LAUNCHER_SIG) {
						const idOff = payload[mzOff + 0x203] === 0x00 && payload[mzOff + 0x204] === 0x11 ? 0x300 : 0x220;
						const nul = payload.indexOf(0, mzOff + idOff);
						if (nul > mzOff + idOff && nul < mzOff + idOff + 120) {
							const ramId = payload.subarray(mzOff + idOff, nul).toString('ascii');
							ramExe = buildLauncherBytes(ramId, cfg, snap);
						}
					}
					ramExe.copy(payload, mzOff, 0, ramExe.length);
				} else if (sig === CPUID_LAUNCHER_SIG) {
					payload.fill(0, idx, idx + sig.length);
				}
				idx += sig.length;
			}
		}
	}

	// 4. Patch Program Manager .GRP and Explorer .LNK references in BOTH disk dirty sectors and RAM payload.
	// Concatenate contiguous dirty sector runs so paths straddling 512-byte sector boundaries are patched too.
	let refsPatched = 0;
	const patchRefs = (buf) => {
		// Win3.0 / Win3.1 / NT3.51 Program Manager (ASCII):
		// "C:\WINDOWS\NOTEPAD.EXE C:\VIBEOS\DOCS\FOO.TXT" (or previously half-patched ".EXE"/".COM")
		// -> "C:\VIBEOS\DOCS\FOO.COM" (or .EXE), NUL-padded
		refsPatched += replaceAsciiPatternInPlace(
			buf,
			/(?:C:\\(?:WINDOWS|WINNT35|WINNT)\\)?NOTEPAD\.EXE\s+(C:\\VIBEOS\\DOCS\\[A-Za-z0-9_~!-]+)\.(TXT|EXE|COM)/gi,
			(m) => `${m[1]}.${targetExt}`
		);
		// NT 3.51 Program Manager stores group items in the NT registry hive (hbin) as UTF-16LE:
		// "C:\WINNT35\NOTEPAD.EXE C:\VIBEOS\DOCS\CLAUDE.TXT" (or ".EXE") -> "C:\VIBEOS\DOCS\CLAUDE.EXE"
		refsPatched += replaceUtf16PatternInPlace(
			buf,
			/(?:C:\\(?:WINDOWS|WINNT35|WINNT)\\)?NOTEPAD\.EXE\s+(C:\\VIBEOS\\DOCS\\[A-Za-z0-9_~!-]+)\.(TXT|EXE|COM)/gi,
			(m) => `${m[1]}.${targetExt}`
		);
		// C:\VIBEOS\FOO.BAT / .CMD / .TXT / .COM -> C:\VIBEOS\FOO.COM (or .EXE)
		refsPatched += replaceAsciiPatternInPlace(
			buf,
			/(C:\\VIBEOS\\(?:[A-Za-z0-9_~!-]+\\)?[A-Za-z0-9_~!-]+)\.(BAT|CMD|TXT|COM)/gi,
			(m) => {
				const ext = m[2];
				if (ext.toUpperCase() === targetExt) return null;
				const repExt = ext === ext.toLowerCase() ? targetExt.toLowerCase() : targetExt;
				return `${m[1]}.${repExt}`;
			}
		);
		// NT4 .LNK PIDLs & FastFAT FCB strings: c001.cmd -> c001.exe, C001.CMD -> C001.EXE
		if (snap === 'winnt4') {
			refsPatched += replaceAsciiPatternInPlace(
				buf,
				/\b(c\d{3})\.(cmd)\b/gi,
				(m) => `${m[1]}.${m[2] === m[2].toUpperCase() ? 'EXE' : 'exe'}`
			);
		}
		// UTF-16LE .bat / .cmd / .txt / .com paths under VIBEOS
		refsPatched += replaceUtf16ExtensionInPlace(buf, 'bat', targetExt);
		refsPatched += replaceUtf16ExtensionInPlace(buf, 'cmd', targetExt);
		refsPatched += replaceUtf16ExtensionInPlace(buf, 'txt', targetExt);
		if (targetExt !== 'COM') {
			refsPatched += replaceUtf16ExtensionInPlace(buf, 'com', targetExt);
		}
	};

	const sortedLbas = [...dirty.keys()].sort((a, b) => a - b);
	let runIdx = 0;
	while (runIdx < sortedLbas.length) {
		let endIdx = runIdx;
		while (endIdx + 1 < sortedLbas.length && sortedLbas[endIdx + 1] === sortedLbas[endIdx] + 1) {
			endIdx++;
		}
		if (endIdx === runIdx) {
			patchRefs(dirty.get(sortedLbas[runIdx]));
		} else {
			const runSlices = [];
			for (let i = runIdx; i <= endIdx; i++) runSlices.push(dirty.get(sortedLbas[i]));
			const runBuf = Buffer.concat(runSlices);
			patchRefs(runBuf);
			for (let i = runIdx; i <= endIdx; i++) {
				const off = (i - runIdx) * 512;
				dirty.set(sortedLbas[i], Buffer.from(runBuf.subarray(off, off + 512)));
			}
		}
		runIdx = endIdx + 1;
	}
	patchRefs(payload);

	// 5. Scrub any lingering disk/RAM copies of mock stub text so zero mock license/echo strings remain
	const scrubNeedles = [
		'vibeOS Suite - Registered to Darcy Reed',
	];
	let diskScrubbed = 0;
	let ramScrubbed = 0;
	const scrubBuf = (buf) => {
		let hits = 0;
		for (const needle of scrubNeedles) {
			for (const enc of ['latin1', 'utf16le']) {
				const nb = Buffer.from(needle, enc);
				let idx = 0;
				while ((idx = buf.indexOf(nb, idx)) !== -1) {
					buf.fill(0, idx, idx + nb.length);
					idx += nb.length;
					hits++;
				}
			}
		}
		hits += scrubPatternInPlace(buf, /@echo off[\r\n]+echo [^\r\n\x00]*vibeOS Suite \(Darcy Reed\)[^\r\n\x00]*/gi);
		hits += scrubPatternInPlace(buf, /echo [^\r\n\x00]*vibeOS Suite \(Darcy Reed\)[^\r\n\x00]*/gi);
		hits += scrubPatternInPlace(buf, /vibeOS Suite \(Darcy Reed\)/gi);
		return hits;
	};

	runIdx = 0;
	while (runIdx < sortedLbas.length) {
		let endIdx = runIdx;
		while (endIdx + 1 < sortedLbas.length && sortedLbas[endIdx + 1] === sortedLbas[endIdx] + 1) {
			endIdx++;
		}
		if (endIdx === runIdx) {
			diskScrubbed += scrubBuf(dirty.get(sortedLbas[runIdx]));
		} else {
			const runSlices = [];
			for (let i = runIdx; i <= endIdx; i++) runSlices.push(dirty.get(sortedLbas[i]));
			const runBuf = Buffer.concat(runSlices);
			const n = scrubBuf(runBuf);
			if (n > 0) {
				diskScrubbed += n;
				for (let i = runIdx; i <= endIdx; i++) {
					const off = (i - runIdx) * 512;
					dirty.set(sortedLbas[i], Buffer.from(runBuf.subarray(off, off + 512)));
				}
			}
		}
		runIdx = endIdx + 1;
	}
	ramScrubbed += scrubBuf(payload);

	// 6. Rebuild VDS1 buffer and recompress with Brotli
	meta.ide.drives[0].deviceDirtySectors = [...dirty.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([lba, sec]) => ({ lba, dataB64: sec.toString('base64') }));

	const metaBuf = Buffer.from(JSON.stringify(meta), 'utf8');
	const header = Buffer.alloc(12);
	header.write('VDS1', 0, 4, 'ascii');
	header.writeUInt32LE(1, 4);
	header.writeUInt32LE(metaBuf.length, 8);
	const outVds = Buffer.concat([header, metaBuf, payload]);
	const compressed = zlib.brotliCompressSync(outVds, {
		params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
	});
	writeFileSync(snapPath, compressed);
	console.log(
		`${snap.padEnd(8)} stubs=${sectorsReplaced} orphans=${orphanScrubbed} dirDisk=${dirPatchedDisk} dirRam=${dirPatchedRam} refs=${refsPatched} diskScrub=${diskScrubbed} ramScrub=${ramScrubbed} size=${compressed.length}`
	);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
	const requested = process.argv.slice(2);
	for (const [snap, cfg] of Object.entries(TARGETS)) {
		if (requested.length > 0 && !requested.includes(snap)) continue;
		rebakeSnapshot(snap, cfg);
	}
}
