#!/usr/bin/env node
// Builds genuine 16-bit Win16 NE launchers compatible with Windows 1.01, 2.03,
// 3.0, and 3.1:
//   - WinExec forwarders for real built-in Win 3.0 / 3.1 OS applications
//   - Compact Win16 NE window hosts with zero "Inactive" DOS console boxes.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const TMP_DIR = '/home/dev/.cache/vibebox/snapshots/ephemeral/win16_build';

// Universal Win16 ordinals (identical across Win 1.01, 2.03, 3.0, and 3.1):
//   Mod 1 = KERNEL: 91=INITTASK, 30=WAITEVENT, 166=WINEXEC
//   Mod 3 = USER:   5=INITAPP, 6=POSTQUITMESSAGE, 28=CLIENTTOSCREEN, 31=ISICONIC,
//                   33=GETCLIENTRECT, 39=BEGINPAINT, 40=ENDPAINT, 41=CREATEWINDOW,
//                   42=SHOWWINDOW, 57=REGISTERCLASS, 107=DEFWINDOWPROC,
//                   108=GETMESSAGE, 113=TRANSLATEMESSAGE, 114=DISPATCHMESSAGE,
//                   124=UPDATEWINDOW
// Note: IsZoomed (USER.272 in Win 3.x) does not exist in Win 1.01, so maximized
// state is tracked from WM_SIZE wParam (SIZE_MAXIMIZED=2, SIZE_MINIMIZED=1).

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
 * Builds a genuine Win16 NE window application that registers as a real Win16 task,
 * creates a resident WS_OVERLAPPEDWINDOW so Windows itself draws the
 * border/titlebar/system menu/tiling, and emits 16-byte HWND_SYNC (0x051C)
 * packets from GetClientRect + ClientToScreen on WM_MOVE/WM_SIZE/WM_SHOWWINDOW/WM_ACTIVATE
 * and HWND_DESTROY on WM_DESTROY before PostQuitMessage(0).
 */
export function buildWin16HostExe(appId, win3x = true, useDefaultPos = win3x) {
	const safeId = escAsmStr(appId).slice(0, 112);
	const modName = sanitizeModName(appId);
	const className = `VW16_${modName}`;
	const titleStr = escAsmStr(appId).slice(0, 48);
	// Win 1.01 tiles windows when x/y/w/h are 0; Win 2.0+ uses CW_USEDEFAULT (0x8000).
	const defX = useDefaultPos ? '0x8000' : '0x0000';
	const defW = useDefaultPos ? '0x8000' : '0x0000';
	const asm = `
.code16
.section .text
.globl _start
_start:
    FCALL 1, 91             # InitTask() -> AX!=0, DI=hInst, SI=hPrev, DX=nCmdShow
    orw %ax, %ax
    jz .Lce_fail
    movw %di, g_hinst
    movw %dx, g_cmdshow
    pushw $0
    FCALL 1, 30             # WaitEvent(0)
    pushw g_hinst
    FCALL 3, 5              # InitApp(hInst)
    orw %ax, %ax
    jz .Lce_fail

    # Populate WNDCLASS (26 bytes) in .data
    movw $0x0003, wc_buf+0      # CS_HREDRAW | CS_VREDRAW
    movw $wnd_proc, wc_buf+2    # lpfnWndProc offset
    movw %cs, wc_buf+4          # lpfnWndProc segment
    movw $0, wc_buf+6           # cbClsExtra
    movw $0, wc_buf+8           # cbWndExtra
    movw g_hinst, %ax
    movw %ax, wc_buf+10         # hInstance
    movw $0, wc_buf+12          # hIcon
    movw $0, wc_buf+14          # hCursor
    movw $6, wc_buf+16          # hbrBackground = COLOR_WINDOW + 1
    movw $0, wc_buf+18          # lpszMenuName low
    movw $0, wc_buf+20          # lpszMenuName high
    movw $cls_name, wc_buf+22   # lpszClassName offset
    movw %ds, wc_buf+24         # lpszClassName segment

    pushw %ds
    pushw $wc_buf
    FCALL 3, 57                 # RegisterClass(&wc)
    orw %ax, %ax
    jz .Lce_fail

    # CreateWindow(lpClass, lpTitle, WS_OVERLAPPEDWINDOW, x, y, w, h, 0, 0, hInst, 0)
    pushw %ds
    pushw $cls_name
    pushw %ds
    pushw $win_title
    pushw $0x00cf               # WS_OVERLAPPEDWINDOW high word
    pushw $0x0000               # WS_OVERLAPPEDWINDOW low word
    pushw $${defX}              # x
    pushw $0                    # y
    pushw $${defW}              # width
    pushw $0                    # height
    pushw $0                    # hwndParent
    pushw $0                    # hMenu
    pushw g_hinst               # hInstance
    pushw $0                    # lpParam high
    pushw $0                    # lpParam low
    FCALL 3, 41                 # CreateWindow(...)
    orw %ax, %ax
    jz .Lce_fail
    movw %ax, g_hwnd

    pushw g_hwnd
    pushw g_cmdshow
    FCALL 3, 42                 # ShowWindow(hwnd, nCmdShow)

    pushw g_hwnd
    FCALL 3, 124                # UpdateWindow(hwnd)

    # Mark visible and send initial HWND_SYNC packet
    pushw g_hwnd
    call emit_hwnd_meta_appid
    orb $0x01, g_flags
    pushw g_hwnd
    pushw $1
    call emit_hwnd_sync

.Lce_msg_loop:
    pushw %ds
    pushw $msg_buf
    pushw $0
    pushw $0
    pushw $0
    FCALL 3, 108                # GetMessage(&msg, 0, 0, 0)
    orw %ax, %ax
    jz .Lce_msg_done
    pushw %ds
    pushw $msg_buf
    FCALL 3, 113                # TranslateMessage(&msg)
    pushw %ds
    pushw $msg_buf
    FCALL 3, 114                # DispatchMessage(&msg)
    jmp .Lce_msg_loop

.Lce_msg_done:
    movb $0x4c, %ah
    movb msg_buf+4, %al
    int $0x21

.Lce_fail:
    movw $0x4c00, %ax
    int $0x21

# emit_hwnd_sync(WORD hwnd [sp+4], WORD opcode [sp+2]) - near call, callee pops 4
emit_hwnd_sync:
    pushw %bp
    movw %sp, %bp
    pushw %si
    pushw %dx
    pushw %ax

    # Header: magic=0x56, ver=1, opcode, flags
    movb $0x56, pkt_buf+0
    movb $0x01, pkt_buf+1
    movb 4(%bp), %al            # opcode
    movb %al, pkt_buf+2
    movb g_flags, %al
    movb %al, pkt_buf+3

    # hwnd: u32 LE
    movw 6(%bp), %ax
    movw %ax, pkt_buf+4
    movw $0, pkt_buf+6

    # Zero rect fields by default (used for HWND_DESTROY)
    xorw %ax, %ax
    movw %ax, pkt_buf+8
    movw %ax, pkt_buf+10
    movw %ax, pkt_buf+12
    movw %ax, pkt_buf+14

    cmpb $1, 4(%bp)
    jne .Lehs_send

    # Update minimized flag (bit 2) via IsIconic(hwnd)
    pushw 6(%bp)
    FCALL 3, 31                 # IsIconic(hwnd)
    orw %ax, %ax
    jz .Lehs_not_min
    orb $0x04, g_flags
    jmp .Lehs_rect
.Lehs_not_min:
    andb $0xfb, g_flags
.Lehs_rect:
    movb g_flags, %al
    movb %al, pkt_buf+3

    # GetClientRect(hwnd, &rect_buf)
    pushw 6(%bp)
    pushw %ds
    pushw $rect_buf
    FCALL 3, 33

    # pt_buf = (rect.left, rect.top); ClientToScreen(hwnd, &pt_buf)
    movw rect_buf+0, %ax
    movw %ax, pt_buf+0
    movw rect_buf+2, %ax
    movw %ax, pt_buf+2
    pushw 6(%bp)
    pushw %ds
    pushw $pt_buf
    FCALL 3, 28

    movw pt_buf+0, %ax
    movw %ax, pkt_buf+8         # client_x
    movw pt_buf+2, %ax
    movw %ax, pkt_buf+10        # client_y
    movw rect_buf+4, %ax
    subw rect_buf+0, %ax
    movw %ax, pkt_buf+12        # client_w
    movw rect_buf+6, %ax
    subw rect_buf+2, %ax
    movw %ax, pkt_buf+14        # client_h

.Lehs_send:
    cld
    movw $0x051c, %dx
    movw $pkt_buf, %si
    movw $16, %cx
.Lehs_loop:
    lodsb
    outb %al, %dx
    loop .Lehs_loop

    popw %ax
    popw %dx
    popw %si
    popw %bp
    ret $4

# emit_hwnd_meta_appid(WORD hwnd [sp+2]) - emits opcode=3 (HWND_META_CHUNK, kind=0 appId) on 0x051C
emit_hwnd_meta_appid:
    pushw %bp
    movw %sp, %bp
    pushw %si
    pushw %di
    pushw %dx
    pushw %cx
    pushw %bx
    pushw %ax
    cld
    movw $app_id, %si
    xorw %di, %di               # seq = 0..7
.Lehm_chunk:
    movb $0x56, pkt_buf+0
    movb $0x01, pkt_buf+1
    movb $0x03, pkt_buf+2       # HWND_META_CHUNK
    movw %di, %ax
    movb %al, pkt_buf+3         # seq (kind=0 appId, final=0)
    movw 4(%bp), %ax
    movw %ax, pkt_buf+4
    movw $0, pkt_buf+6
    xorw %bx, %bx               # chunk byte index 0..7
.Lehm_fill:
    testb $0x20, pkt_buf+3
    jnz .Lehm_zero
    lodsb
    testb %al, %al
    jnz .Lehm_store
    orb $0x20, pkt_buf+3        # final=1 at NUL terminator
.Lehm_zero:
    xorb %al, %al
.Lehm_store:
    movb %al, pkt_buf+8(%bx)
    incw %bx
    cmpw $8, %bx
    jb .Lehm_fill
    movw $0x051c, %dx
    pushw %si
    movw $pkt_buf, %si
    movw $16, %cx
.Lehm_out:
    lodsb
    outb %al, %dx
    loop .Lehm_out
    popw %si
    testb $0x20, pkt_buf+3
    jnz .Lehm_done
    incw %di
    cmpw $8, %di
    jb .Lehm_chunk
.Lehm_done:
    popw %ax
    popw %bx
    popw %cx
    popw %dx
    popw %di
    popw %si
    popw %bp
    ret $2

# Far Pascal WndProc(HWND [bp+14], WORD msg [bp+12], WORD wParam [bp+10], DWORD lParam [bp+6])
wnd_proc:
    pushw %bp
    movw %sp, %bp
    pushw %ds
    movw %ss, %ax
    movw %ax, %ds

    movw 12(%bp), %ax           # msg
    cmpw $0x0002, %ax           # WM_DESTROY
    je .Lwp_destroy
    cmpw $0x0003, %ax           # WM_MOVE
    je .Lwp_sync
    cmpw $0x0005, %ax           # WM_SIZE
    je .Lwp_size
    cmpw $0x0006, %ax           # WM_ACTIVATE
    je .Lwp_activate
    cmpw $0x0018, %ax           # WM_SHOWWINDOW
    je .Lwp_show
    cmpw $0x000f, %ax           # WM_PAINT
    je .Lwp_paint

.Lwp_default:
    pushw 14(%bp)
    pushw 12(%bp)
    pushw 10(%bp)
    pushw 8(%bp)
    pushw 6(%bp)
    FCALL 3, 107                # DefWindowProc(...)
    popw %ds
    popw %bp
    lret $10

.Lwp_paint:
    pushw 14(%bp)
    pushw %ds
    pushw $ps_buf
    FCALL 3, 39                 # BeginPaint(hwnd, &ps)
    pushw 14(%bp)
    pushw %ds
    pushw $ps_buf
    FCALL 3, 40                 # EndPaint(hwnd, &ps)
    xorw %ax, %ax
    xorw %dx, %dx
    popw %ds
    popw %bp
    lret $10

.Lwp_size:
    andb $0xf3, g_flags         # clear min (bit2) and max (bit3)
    movw 10(%bp), %ax           # wParam
    cmpw $1, %ax                # SIZE_MINIMIZED
    jne .Lwp_sz_chkmax
    orb $0x04, g_flags
    jmp .Lwp_sync
.Lwp_sz_chkmax:
    cmpw $2, %ax                # SIZE_MAXIMIZED
    jne .Lwp_sync
    orb $0x08, g_flags
    jmp .Lwp_sync

.Lwp_activate:
    movw 10(%bp), %ax
    orw %ax, %ax
    jz .Lwp_act_off
    orb $0x02, g_flags          # focused=1
    jmp .Lwp_sync
.Lwp_act_off:
    andb $0xfd, g_flags         # focused=0
    jmp .Lwp_sync

.Lwp_show:
    movw 10(%bp), %ax
    orw %ax, %ax
    jz .Lwp_show_off
    orb $0x01, g_flags          # visible=1
    jmp .Lwp_sync
.Lwp_show_off:
    andb $0xfe, g_flags         # visible=0
    jmp .Lwp_sync

.Lwp_sync:
    pushw 14(%bp)
    pushw $1
    call emit_hwnd_sync
    jmp .Lwp_default

.Lwp_destroy:
    movb $0, g_flags
    pushw 14(%bp)
    pushw $2                    # HWND_DESTROY
    call emit_hwnd_sync
    pushw $0
    FCALL 3, 6                  # PostQuitMessage(0)
    xorw %ax, %ax
    xorw %dx, %dx
    popw %ds
    popw %bp
    lret $10

.section .data
.space 16, 0
g_hinst:    .word 0
g_cmdshow:  .word 1
g_hwnd:     .word 0
g_flags:    .byte 0
.byte 0
wc_buf:     .space 26, 0
msg_buf:    .space 18, 0
rect_buf:   .space 8, 0
pt_buf:     .space 4, 0
pkt_buf:    .space 16, 0
ps_buf:     .space 32, 0
app_id:     .asciz "${safeId}"
cls_name:   .asciz "${className}"
win_title:  .asciz "${titleStr}"
`;
	return assembleWin16('w16host', asm, win3x, appId);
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
	const useDefaultPos = edition === 'win203' || win3x;
	let buf;
	if (edition === 'win31' && WINEXEC_WIN31[appId]) {
		buf = buildWin16WinExecExe(WINEXEC_WIN31[appId], true);
	} else if (edition === 'win30' && WINEXEC_WIN30[appId]) {
		buf = buildWin16WinExecExe(WINEXEC_WIN30[appId], true);
	} else {
		buf = buildWin16HostExe(appId, win3x, useDefaultPos);
	}

	if (buf.length > 2048) {
		throw new Error(`Win16 NE binary for ${cacheKey} exceeds 2048 bytes (${buf.length}B)`);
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
	const w16host = buildWin16AppForId('claude', 'win31');
	writeFileSync(join(outDir, 'WINEXEC16.EXE'), winexec16);
	writeFileSync(join(outDir, 'W16HOST.EXE'), w16host);
	console.log(`Built Win16 NE launchers in ${outDir}: WINEXEC=${winexec16.length}B W16HOST=${w16host.length}B`);
}
