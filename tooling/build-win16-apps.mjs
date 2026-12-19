#!/usr/bin/env node
// Builds genuine 16-bit Win16 NE launchers compatible with Windows 1.01, 2.03,
// 3.0, and 3.1:
//   - WinExec forwarders for real built-in Win 3.0 / 3.1 OS applications
//   - Compact Win16 NE co-exec bridges (port 0x51B) that launch the real
//     Win32 .vab bundles / web / suite applications cleanly inside the VM
//     viewport with zero spoofed UI and zero "Inactive" DOS console boxes.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const TMP_DIR = '/home/dev/.cache/vibebox/snapshots/ephemeral/win16_build';

// Universal Win16 ordinals (identical across Win 1.01, 2.03, 3.0, and 3.1):
//   Mod 1 = KERNEL: 91=INITTASK, 30=WAITEVENT, 166=WINEXEC
//   Mod 3 = USER:   5=INITAPP

function sanitizeModName(raw) {
	const clean = String(raw || '')
		.toUpperCase()
		.replace(/^VAPP-/, '')
		.replace(/^GAME-/, '')
		.replace(/^WIN(?:2K|XP|31|30|95|98|ME)-/, '')
		.replace(/[^A-Z0-9]/g, '')
		.slice(0, 8);
	return clean || 'VIBEW16';
}

function packNeExecutable(codeBytes, dataBytes, relocs, stackSize = 4096, heapSize = 1024, win3x = true, modName = 'VIBEW16') {
	const shift = 4;
	const align16 = (n) => (n + 15) & ~15;

	const mz = Buffer.alloc(0x80);
	mz[0] = 0x4d;
	mz[1] = 0x5a;
	mz.writeUInt16LE(0x0080, 0x02);
	mz.writeUInt16LE(0x0001, 0x04);
	mz.writeUInt16LE(0x0004, 0x08);
	mz.writeUInt16LE(0xffff, 0x0c);
	mz.writeUInt16LE(0x00b8, 0x10);
	mz.writeUInt16LE(0x0040, 0x18);
	mz.writeUInt32LE(0x0080, 0x3c);
	const dosStub = Buffer.from([
		0x0e, 0x1f, 0xba, 0x0e, 0x00, 0xb4, 0x09, 0xcd, 0x21, 0xb8, 0x01, 0x4c, 0xcd, 0x21,
	]);
	dosStub.copy(mz, 0x40);
	Buffer.from('This program requires Microsoft Windows.\r\n$', 'ascii').copy(mz, 0x4e);

	const segTable = Buffer.alloc(16);
	const resTable = Buffer.alloc(4);
	const modBytes = Buffer.from(sanitizeModName(modName), 'ascii');
	const resNames = Buffer.concat([Buffer.from([modBytes.length]), modBytes, Buffer.from([0, 0, 0])]);
	const impNames = Buffer.from('\x00\x06KERNEL\x03GDI\x04USER', 'ascii');
	const modRef = Buffer.alloc(6);
	modRef.writeUInt16LE(1, 0);
	modRef.writeUInt16LE(8, 2);
	modRef.writeUInt16LE(12, 4);
	const entryTable = Buffer.alloc(2);
	const nonResNames = Buffer.from('\x0cVibeOS Win16\x00\x00\x00', 'ascii');

	const neHdr = Buffer.alloc(0x40);
	let curOff = 0x40;
	const offSegTab = curOff; curOff += segTable.length;
	const offResTab = curOff; curOff += resTable.length;
	const offResNam = curOff; curOff += resNames.length;
	const offModRef = curOff; curOff += modRef.length;
	const offImpNam = curOff; curOff += impNames.length;
	const offEntTab = curOff; curOff += entryTable.length;
	const fileOffNonRes = 0x80 + curOff;
	curOff += nonResNames.length;

	const seg1FileOff = align16(0x80 + curOff);
	const relocBuf = Buffer.alloc(2 + relocs.length * 8);
	relocBuf.writeUInt16LE(relocs.length, 0);
	for (let i = 0; i < relocs.length; i++) {
		const r = relocs[i];
		const o = 2 + i * 8;
		relocBuf[o + 0] = 3; // 32-bit far pointer
		relocBuf[o + 1] = 1; // IMPORTORD
		relocBuf.writeUInt16LE(r.offset, o + 2);
		relocBuf.writeUInt16LE(r.modIdx, o + 4);
		relocBuf.writeUInt16LE(r.ordinal, o + 6);
	}

	const seg2FileOff = align16(seg1FileOff + codeBytes.length + relocBuf.length);
	const totalFileLen = align16(seg2FileOff + dataBytes.length);

	segTable.writeUInt16LE(seg1FileOff >>> shift, 0);
	segTable.writeUInt16LE(codeBytes.length, 2);
	segTable.writeUInt16LE(relocs.length > 0 ? 0x0110 : 0x0010, 4);
	segTable.writeUInt16LE(codeBytes.length, 6);

	const dataMinAlloc = Math.max(dataBytes.length + 256, 1024);
	segTable.writeUInt16LE(seg2FileOff >>> shift, 8);
	segTable.writeUInt16LE(dataBytes.length, 10);
	segTable.writeUInt16LE(0x0011, 12);
	segTable.writeUInt16LE(dataMinAlloc, 14);

	neHdr[0] = 0x4e;
	neHdr[1] = 0x45;
	neHdr[2] = win3x ? 5 : 4;
	neHdr[3] = win3x ? 10 : 0;
	neHdr.writeUInt16LE(offEntTab, 0x04);
	neHdr.writeUInt16LE(entryTable.length, 0x06);
	neHdr.writeUInt32LE(0, 0x08);
	// Match native Win 1.01 NE executables (flags 0x0006, linker 4.0) so LoadModule accepts them without PIF fallback.
	neHdr.writeUInt16LE(win3x ? 0x0002 : 0x0006, 0x0c);
	neHdr.writeUInt16LE(2, 0x0e);
	neHdr.writeUInt16LE(heapSize, 0x10);
	neHdr.writeUInt16LE(stackSize, 0x12);
	neHdr.writeUInt16LE(0, 0x14);
	neHdr.writeUInt16LE(1, 0x16);
	neHdr.writeUInt16LE(0, 0x18);
	neHdr.writeUInt16LE(2, 0x1a);
	neHdr.writeUInt16LE(2, 0x1c);
	neHdr.writeUInt16LE(3, 0x1e);
	neHdr.writeUInt16LE(nonResNames.length, 0x20);
	neHdr.writeUInt16LE(offSegTab, 0x22);
	neHdr.writeUInt16LE(offResTab, 0x24);
	neHdr.writeUInt16LE(offResNam, 0x26);
	neHdr.writeUInt16LE(offModRef, 0x28);
	neHdr.writeUInt16LE(offImpNam, 0x2a);
	neHdr.writeUInt32LE(fileOffNonRes, 0x2c);
	neHdr.writeUInt16LE(0, 0x30);
	neHdr.writeUInt16LE(shift, 0x32);
	neHdr.writeUInt16LE(0, 0x34);
	neHdr[0x36] = win3x ? 2 : 0; // ExeType = 2 (Windows) for Win3.x, 0 for Win1.01/2.03
	neHdr[0x3e] = 0x00;
	neHdr[0x3f] = win3x ? 3 : 0; // Expected Windows version 3.00 when win3x is true

	const out = Buffer.alloc(totalFileLen);
	mz.copy(out, 0);
	neHdr.copy(out, 0x80);
	segTable.copy(out, 0x80 + offSegTab);
	resTable.copy(out, 0x80 + offResTab);
	resNames.copy(out, 0x80 + offResNam);
	modRef.copy(out, 0x80 + offModRef);
	impNames.copy(out, 0x80 + offImpNam);
	entryTable.copy(out, 0x80 + offEntTab);
	nonResNames.copy(out, fileOffNonRes);

	codeBytes.copy(out, seg1FileOff);
	if (relocs.length > 0) {
		relocBuf.copy(out, seg1FileOff + codeBytes.length);
	}
	dataBytes.copy(out, seg2FileOff);
	return out;
}

function assembleWin16(name, asmText, win3x = true, modName = 'VIBEW16') {
	mkdirSync(TMP_DIR, { recursive: true });
	let relIdx = 0;
	const relMeta = [];
	const expanded = asmText.replace(/FCALL\s+(\d+)\s*,\s*(\d+)/g, (_, modStr, ordStr) => {
		const id = relIdx++;
		const modIdx = Number(modStr);
		const ordinal = Number(ordStr);
		relMeta.push({ sym: `__rel_${id}`, modIdx, ordinal });
		return `.byte 0x9a\n__rel_${id}:\n.word 0xffff, 0x0000`;
	});

	const sFile = join(TMP_DIR, `${name}.s`);
	const oFile = join(TMP_DIR, `${name}.o`);
	const codeBin = join(TMP_DIR, `${name}.code.bin`);
	const dataBin = join(TMP_DIR, `${name}.data.bin`);
	writeFileSync(sFile, expanded);

	try {
		execFileSync('as', ['--32', sFile, '-o', oFile], { stdio: 'pipe' });
		execFileSync('objcopy', ['-O', 'binary', '-j', '.text', oFile, codeBin], { stdio: 'pipe' });
		execFileSync('objcopy', ['-O', 'binary', '-j', '.data', oFile, dataBin], { stdio: 'pipe' });
		const nmOut = execFileSync('nm', ['-n', oFile], { encoding: 'utf8' });
		const symOffsets = new Map();
		for (const line of nmOut.split('\n')) {
			const m = line.trim().match(/^([0-9a-fA-F]+)\s+[tT]\s+(\S+)$/);
			if (m) symOffsets.set(m[2], parseInt(m[1], 16));
		}
		const relocs = relMeta.map((r) => {
			const offset = symOffsets.get(r.sym);
			if (offset === undefined) throw new Error(`Missing reloc symbol ${r.sym}`);
			return { offset, modIdx: r.modIdx, ordinal: r.ordinal };
		});
		const codeBytes = readFileSync(codeBin);
		const dataBytes = readFileSync(dataBin);
		return packNeExecutable(codeBytes, dataBytes, relocs, 4096, 1024, win3x, modName);
	} finally {
		for (const f of [sFile, oFile, codeBin, dataBin]) {
			if (existsSync(f)) {
				try { unlinkSync(f); } catch {}
			}
		}
	}
}

const escAsmStr = (s) =>
	String(s)
		.replace(/\\/g, '\\\\')
		.replace(/"/g, '\\"')
		.replace(/[^\x20-\x7e]/g, ' ');

/** Builds a tiny Win16 NE launcher that invokes WinExec(cmdLine, SW_SHOWNORMAL=1) in Win 3.0 / 3.1. */
export function buildWin16WinExecExe(cmdLine, win3x = true) {
	const asm = `
.code16
.section .text
.globl _start
_start:
    FCALL 1, 91
    orw %ax, %ax
    jz .Lwe_exit
    pushw $0
    FCALL 1, 30
    pushw %di
    FCALL 3, 5
    orw %ax, %ax
    jz .Lwe_exit
    pushw %ds
    pushw $cmd_str
    pushw $1
    FCALL 1, 166
.Lwe_exit:
    movw $0x4c00, %ax
    int $0x21

.section .data
.space 16, 0
cmd_str: .asciz "${escAsmStr(cmdLine)}"
`;
	return assembleWin16('winexec16', asm, win3x, cmdLine.split('\\').pop()?.replace(/\.exe$/i, '') || 'WINEXEC');
}

/**
 * Builds a genuine Win16 NE co-exec launcher that registers as a real Win16 task
 * (no DOS console box, no Win3.x warning) and sends appId over port 0x51B so the
 * VM viewport overlay launches the real Win32 .vab / suite application.
 */
export function buildWin16CoExecExe(appId, win3x = true) {
	const safeId = escAsmStr(appId).slice(0, 112);
	const asm = `
.code16
.section .text
.globl _start
_start:
    FCALL 1, 91
    orw %ax, %ax
    jz .Lce_exit
    pushw $0
    FCALL 1, 30
    pushw %di
    FCALL 3, 5
    orw %ax, %ax
    jz .Lce_exit
    cld
    movw $0x051b, %dx
    movw $app_id, %si
.Lce_send:
    lodsb
    outb %al, %dx
    testb %al, %al
    jnz .Lce_send
.Lce_exit:
    movw $0x4c00, %ax
    int $0x21

.section .data
.space 16, 0
app_id: .asciz "${safeId}"
`;
	return assembleWin16('coexec16', asm, win3x, appId);
}

const WINEXEC_WIN31 = {
	'win2k-calc': 'C:\\WINDOWS\\CALC.EXE',
	'win2k-notepad': 'C:\\WINDOWS\\NOTEPAD.EXE',
	'winxp-wordpad': 'C:\\WINDOWS\\WRITE.EXE',
	'winxp-mspaint': 'C:\\WINDOWS\\PBRUSH.EXE',
	'win2k-sol': 'C:\\WINDOWS\\SOL.EXE',
	'win2k-winmine': 'C:\\WINDOWS\\WINMINE.EXE',
	'winxp-clipbrd': 'C:\\WINDOWS\\CLIPBRD.EXE',
	settings: 'C:\\WINDOWS\\CONTROL.EXE',
	'vapp-hypertrm': 'C:\\WINDOWS\\TERMINAL.EXE',
	'winxp-explorer': 'C:\\WINDOWS\\WINFILE.EXE',
	'winxp-charmap': 'C:\\WINDOWS\\CHARMAP.EXE',
	'winxp-mplay32': 'C:\\WINDOWS\\MPLAYER.EXE',
	'vapp-sndrec32': 'C:\\WINDOWS\\SOUNDREC.EXE',
	'win2k-regedit': 'C:\\WINDOWS\\REGEDIT.EXE',
};

const WINEXEC_WIN30 = {
	'win2k-calc': 'C:\\WINDOWS\\CALC.EXE',
	'win2k-notepad': 'C:\\WINDOWS\\NOTEPAD.EXE',
	'winxp-wordpad': 'C:\\WINDOWS\\WRITE.EXE',
	'winxp-mspaint': 'C:\\WINDOWS\\PBRUSH.EXE',
	'win2k-sol': 'C:\\WINDOWS\\SOL.EXE',
	'win2k-winmine': 'C:\\WINDOWS\\REVERSI.EXE',
	'winxp-clipbrd': 'C:\\WINDOWS\\CLIPBRD.EXE',
	settings: 'C:\\WINDOWS\\CONTROL.EXE',
	'vapp-hypertrm': 'C:\\WINDOWS\\TERMINAL.EXE',
	'winxp-explorer': 'C:\\WINDOWS\\WINFILE.EXE',
};

const win16BuildCache = new Map();

export function buildWin16AppForId(appId, edition = 'win31') {
	const cacheKey = `${edition}:${appId}`;
	const hit = win16BuildCache.get(cacheKey);
	if (hit) return hit;

	const win3x = edition === 'win30' || edition === 'win31';
	let buf;
	if (edition === 'win31' && WINEXEC_WIN31[appId]) {
		buf = buildWin16WinExecExe(WINEXEC_WIN31[appId], true);
	} else if (edition === 'win30' && WINEXEC_WIN30[appId]) {
		buf = buildWin16WinExecExe(WINEXEC_WIN30[appId], true);
	} else {
		buf = buildWin16CoExecExe(appId, win3x);
	}

	if (buf.length > 512) {
		throw new Error(`Win16 NE binary for ${cacheKey} exceeds 512 bytes (${buf.length}B)`);
	}
	if (buf[0] !== 0x4d || buf[1] !== 0x5a || buf[0x80] !== 0x4e || buf[0x81] !== 0x45) {
		throw new Error(`Invalid Win16 MZ/NE header for ${cacheKey}`);
	}
	win16BuildCache.set(cacheKey, buf);
	return buf;
}

if (import.meta.url === `file://${resolve(process.argv[1] || '')}`) {
	const outDir = resolve(process.argv[2] || TMP_DIR);
	mkdirSync(outDir, { recursive: true });
	const winexec16 = buildWin16AppForId('win2k-notepad', 'win31');
	const coexec16 = buildWin16AppForId('claude', 'win31');
	writeFileSync(join(outDir, 'WINEXEC16.EXE'), winexec16);
	writeFileSync(join(outDir, 'COEXEC16.EXE'), coexec16);
	console.log(`Built Win16 NE launchers in ${outDir}: WINEXEC=${winexec16.length}B COEXEC=${coexec16.length}B`);
}
