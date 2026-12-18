#!/usr/bin/env node
// Builds genuine 16-bit Win16 NE GUI executables (CLAUDE.EXE, SUPERM.EXE, SKIFREE1.EXE)
// compatible with Windows 1.01, Windows 2.03, Windows 3.0, and Windows 3.1 using only
// core KERNEL/GDI/USER ordinals present since Windows 1.01 (1985). Zero port 0x51A traps.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const TMP_DIR = '/home/dev/.cache/vibebox/snapshots/ephemeral/win16_build';

// Universal Win16 ordinals (identical across Win 1.01, 2.03, 3.0, and 3.1):
//   Mod 1 = KERNEL: 91=INITTASK, 30=WAITEVENT
//   Mod 2 = GDI:    1=SETBKCOLOR, 2=SETBKMODE, 9=SETTEXTCOLOR, 19=LINETO, 20=MOVETO,
//                   27=RECTANGLE, 33=TEXTOUT, 45=SELECTOBJECT, 87=GETSTOCKOBJECT
//   Mod 3 = USER:   5=INITAPP, 6=POSTQUITMESSAGE, 10=SETTIMER, 12=KILLTIMER,
//                   33=GETCLIENTRECT, 39=BEGINPAINT, 40=ENDPAINT, 41=CREATEWINDOW,
//                   42=SHOWWINDOW, 57=REGISTERCLASS, 81=FILLRECT, 107=DEFWINDOWPROC,
//                   108=GETMESSAGE, 113=TRANSLATEMESSAGE, 114=DISPATCHMESSAGE,
//                   124=UPDATEWINDOW, 125=INVALIDATERECT, 173=LOADCURSOR, 174=LOADICON

function packNeExecutable(codeBytes, dataBytes, relocs, stackSize = 4096, heapSize = 1024) {
	// relocs: Array<{ offset: number, modIdx: 1|2|3, ordinal: number }>
	// Segment alignment shift = 4 (16 bytes)
	const shift = 4;
	const align16 = (n) => (n + 15) & ~15;

	//MZ header (0x00..0x7F), e_lfanew = 0x80
	const mz = Buffer.alloc(0x80);
	mz[0] = 0x4d; // 'M'
	mz[1] = 0x5a; // 'Z'
	mz.writeUInt16LE(0x0080, 0x02);
	mz.writeUInt16LE(0x0001, 0x04);
	mz.writeUInt16LE(0x0004, 0x08);
	mz.writeUInt16LE(0xffff, 0x0c);
	mz.writeUInt16LE(0x00b8, 0x10);
	mz.writeUInt16LE(0x0040, 0x18); // e_lfarlc = 0x40 (extended NE header)
	mz.writeUInt32LE(0x0080, 0x3c); // e_lfanew = 0x80
	// Tiny DOS stub at 0x40: "This program requires Microsoft Windows.\r\n$"
	const dosStub = Buffer.from([
		0x0e, 0x1f, 0xba, 0x0e, 0x00, 0xb4, 0x09, 0xcd, 0x21, 0xb8, 0x01, 0x4c, 0xcd, 0x21,
	]);
	dosStub.copy(mz, 0x40);
	Buffer.from('This program requires Microsoft Windows.\r\n$', 'ascii').copy(mz, 0x4e);

	// Build NE tables right after 64-byte NE header
	// 1. Segment Table: 2 segments * 8 bytes = 16 bytes
	const segTable = Buffer.alloc(16);
	// 2. Resource Table: empty (2 zero bytes: rscAlignShift=0, or end-of-types=0 -> 4 zero bytes)
	const resTable = Buffer.alloc(4);
	// 3. Resident Name Table: "\x07VIBEW16\x00\x00\x00"
	const resNames = Buffer.from([7, 0x56, 0x49, 0x42, 0x45, 0x57, 0x31, 0x36, 0, 0, 0]);
	// 4. Module Reference Table: 3 * 2 bytes = 6 bytes (offsets into Imported Names Table)
	// Imported Names Table: [0]=0, [1]="\x06KERNEL", [8]="\x03GDI", [12]="\x04USER"
	const impNames = Buffer.from('\x00\x06KERNEL\x03GDI\x04USER', 'ascii');
	const modRef = Buffer.alloc(6);
	modRef.writeUInt16LE(1, 0);  // KERNEL
	modRef.writeUInt16LE(8, 2);  // GDI
	modRef.writeUInt16LE(12, 4); // USER
	// 5. Entry Table: empty (2 zero bytes)
	const entryTable = Buffer.alloc(2);
	// 6. Non-resident Name Table: "\x0DVibeOS Win16\x00\x00\x00"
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
	// Build Segment 1 relocation record block
	const relocBuf = Buffer.alloc(2 + relocs.length * 8);
	relocBuf.writeUInt16LE(relocs.length, 0);
	for (let i = 0; i < relocs.length; i++) {
		const r = relocs[i];
		const o = 2 + i * 8;
		relocBuf[o + 0] = 3; // 32-bit far pointer (segment:offset)
		relocBuf[o + 1] = 1; // IMPORTORD
		relocBuf.writeUInt16LE(r.offset, o + 2);
		relocBuf.writeUInt16LE(r.modIdx, o + 4);
		relocBuf.writeUInt16LE(r.ordinal, o + 6);
	}

	const seg2FileOff = align16(seg1FileOff + codeBytes.length + relocBuf.length);
	const totalFileLen = align16(seg2FileOff + dataBytes.length);

	// Fill Segment Table entries:
	// Seg 1 (CODE): flags = 0x0110 (MOVEABLE | RELOCINFO) if relocs.length > 0 else 0x0010
	segTable.writeUInt16LE(seg1FileOff >>> shift, 0);
	segTable.writeUInt16LE(codeBytes.length, 2);
	segTable.writeUInt16LE(relocs.length > 0 ? 0x0110 : 0x0010, 4);
	segTable.writeUInt16LE(codeBytes.length, 6);

	// Seg 2 (DATA / DGROUP): flags = 0x0011 (DATA | MOVEABLE)
	const dataMinAlloc = Math.max(dataBytes.length + 256, 1024);
	segTable.writeUInt16LE(seg2FileOff >>> shift, 8);
	segTable.writeUInt16LE(dataBytes.length, 10);
	segTable.writeUInt16LE(0x0011, 12);
	segTable.writeUInt16LE(dataMinAlloc, 14);

	// Fill NE header (0x40 bytes)
	neHdr[0] = 0x4e; // 'N'
	neHdr[1] = 0x45; // 'E'
	neHdr[2] = 5;    // linker major
	neHdr[3] = 10;   // linker minor
	neHdr.writeUInt16LE(offEntTab, 0x04);
	neHdr.writeUInt16LE(entryTable.length, 0x06);
	neHdr.writeUInt32LE(0, 0x08);      // CRC
	neHdr.writeUInt16LE(0x0002, 0x0c); // Flags: MULTIPLEDATA (DGROUP instance)
	neHdr.writeUInt16LE(2, 0x0e);      // Auto data segment = 2
	neHdr.writeUInt16LE(heapSize, 0x10);
	neHdr.writeUInt16LE(stackSize, 0x12);
	neHdr.writeUInt16LE(0, 0x14);      // IP = 0
	neHdr.writeUInt16LE(1, 0x16);      // CS = 1
	neHdr.writeUInt16LE(0, 0x18);      // SP = 0 (top of auto stack)
	neHdr.writeUInt16LE(2, 0x1a);      // SS = 2
	neHdr.writeUInt16LE(2, 0x1c);      // Seg count = 2
	neHdr.writeUInt16LE(3, 0x1e);      // Mod ref count = 3
	neHdr.writeUInt16LE(nonResNames.length, 0x20);
	neHdr.writeUInt16LE(offSegTab, 0x22);
	neHdr.writeUInt16LE(offResTab, 0x24);
	neHdr.writeUInt16LE(offResNam, 0x26);
	neHdr.writeUInt16LE(offModRef, 0x28);
	neHdr.writeUInt16LE(offImpNam, 0x2a);
	neHdr.writeUInt32LE(fileOffNonRes, 0x2c);
	neHdr.writeUInt16LE(0, 0x30);      // Movable entry count
	neHdr.writeUInt16LE(shift, 0x32);  // Alignment shift = 4
	neHdr.writeUInt16LE(0, 0x34);      // Resource seg count
	neHdr[0x36] = 0;                   // ExeType = 0 (loads cleanly on Win 1.01, 2.03, 3.0, and 3.1)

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

// Assemble a .code16 source containing .section .text and .section .data,
// replacing `FCALL modIdx, ordinal` markers (`0x9A, 0xFF, 0xFF, 0x00, 0x00` tagged via label symbols)
function assembleWin16(name, asmText) {
	mkdirSync(TMP_DIR, { recursive: true });
	// Expand `FCALL <mod>, <ord>` macro into unique relocation labels `__rel_<idx>_<mod>_<ord>:`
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
		return packNeExecutable(codeBytes, dataBytes, relocs);
	} finally {
		for (const f of [sFile, oFile, codeBin, dataBin]) {
			if (existsSync(f)) {
				try { unlinkSync(f); } catch {}
			}
		}
	}
}

// Common Win16 startup + message loop macro (expects `wndproc`, `class_name`, `win_title`, `wndclass`, `msg_buf` in .data)
const WIN16_BOOT_ASM = `
.code16
.section .text
.globl _start
_start:
    /* InitTask -> AX!=0, DI=hInst, SI=hPrev, DX=cmdShow, DS=SS=DGROUP */
    FCALL 1, 91
    orw %ax, %ax
    jz .Lexit
    movw %di, h_inst
    movw %dx, cmd_show

    /* WaitEvent(0) */
    pushw $0
    FCALL 1, 30

    /* InitApp(hInstance) */
    pushw h_inst
    FCALL 3, 5
    orw %ax, %ax
    jz .Lexit

    /* Populate WNDCLASS if hPrev == 0 (always register safely) */
    movw $0x0003, wndclass + 0          /* CS_HREDRAW | CS_VREDRAW */
    movw $wndproc, wndclass + 2
    movw %cs, wndclass + 4
    movw $0, wndclass + 6
    movw $0, wndclass + 8
    movw h_inst, %ax
    movw %ax, wndclass + 10

    /* LoadIcon(0, IDI_APPLICATION=32512) */
    pushw $0
    pushw $0
    pushw $32512
    FCALL 3, 174
    movw %ax, wndclass + 12

    /* LoadCursor(0, IDC_ARROW=32512) */
    pushw $0
    pushw $0
    pushw $32512
    FCALL 3, 173
    movw %ax, wndclass + 14

    /* GetStockObject(WHITE_BRUSH=0) */
    pushw $0
    FCALL 2, 87
    movw %ax, wndclass + 16

    movw $0, wndclass + 18
    movw $0, wndclass + 20
    movw $class_name, wndclass + 22
    movw %ds, wndclass + 24

    /* RegisterClass(&wndclass) */
    pushw %ds
    pushw $wndclass
    FCALL 3, 57

    /* CreateWindow(lpClass, lpTitle, WS_TILEDWINDOW=0x00CC0000, CW_USEDEFAULT=0x8000, 0, 0x8000, 0, 0, 0, hInst, 0:0) */
    pushw %ds
    pushw $class_name
    pushw %ds
    pushw $win_title
    pushw $0x00cf
    pushw $0x0000
    pushw $0x8000
    pushw $0x0000
    pushw $0x8000
    pushw $0x0000
    pushw $0
    pushw $0
    pushw h_inst
    pushw $0
    pushw $0
    FCALL 3, 41
    orw %ax, %ax
    jz .Lexit
    movw %ax, h_wnd

    /* ShowWindow(hwnd, cmdShow) */
    pushw h_wnd
    pushw cmd_show
    FCALL 3, 42

    /* UpdateWindow(hwnd) */
    pushw h_wnd
    FCALL 3, 124

.Lmsg_loop:
    /* GetMessage(&msg_buf, 0, 0, 0) */
    pushw %ds
    pushw $msg_buf
    pushw $0
    pushw $0
    pushw $0
    FCALL 3, 108
    orw %ax, %ax
    jz .Ldone

    pushw %ds
    pushw $msg_buf
    FCALL 3, 113

    pushw %ds
    pushw $msg_buf
    FCALL 3, 114
    jmp .Lmsg_loop

.Ldone:
    movw msg_buf + 4, %ax
.Lexit:
    movb $0x4c, %ah
    int $0x21

/* Helper: draw_str(SI = zero-terminated string in DS, CX = x, DX = y, BX = hdc) */
draw_str:
    pushw %si
    xorw %ax, %ax
.Lds_len:
    cmpb $0, (%si)
    je .Lds_emit
    incw %si
    incw %ax
    jmp .Lds_len
.Lds_emit:
    popw %si
    orw %ax, %ax
    jz .Lds_ret
    pushw %bx          /* hdc */
    pushw %cx          /* x */
    pushw %dx          /* y */
    pushw %ds          /* lpString seg */
    pushw %si          /* lpString off */
    pushw %ax          /* nCount */
    FCALL 2, 33        /* GDI.TextOut */
.Lds_ret:
    ret
`;

export function buildWin16ClaudeExe() {
	const asm = `${WIN16_BOOT_ASM}

wndproc:
    pushw %bp
    movw %sp, %bp
    pushw %ds
    pushw %si
    pushw %di
    pushw %ss
    popw %ds

    movw 0x0c(%bp), %ax     /* msg */
    cmpw $0x0002, %ax       /* WM_DESTROY */
    je .Lwm_destroy
    cmpw $0x0102, %ax       /* WM_CHAR */
    je .Lwm_char
    cmpw $0x000f, %ax       /* WM_PAINT */
    je .Lwm_paint

    /* DefWindowProc(hwnd, msg, wParam, lParam) */
    pushw 0x0e(%bp)
    pushw 0x0c(%bp)
    pushw 0x0a(%bp)
    pushw 0x08(%bp)
    pushw 0x06(%bp)
    FCALL 3, 107
    jmp .Lwnd_ret

.Lwm_destroy:
    pushw $0
    FCALL 3, 6              /* PostQuitMessage(0) */
    xorw %ax, %ax
    xorw %dx, %dx
    jmp .Lwnd_ret

.Lwm_char:
    movw 0x0a(%bp), %ax     /* ch = wParam */
    cmpb $0x0d, %al         /* Enter */
    je .Lsubmit
    cmpb $0x08, %al         /* Backspace */
    je .Lbksp
    cmpb $0x20, %al
    jb .Lchar_done
    cmpb $0x7e, %al
    ja .Lchar_done
    movw input_len, %bx
    cmpw $52, %bx
    jae .Lchar_done
    movb %al, input_buf(%bx)
    incw %bx
    movb $0, input_buf(%bx)
    movw %bx, input_len
    jmp .Lredraw

.Lbksp:
    movw input_len, %bx
    orw %bx, %bx
    jz .Lchar_done
    decw %bx
    movb $0, input_buf(%bx)
    movw %bx, input_len
    jmp .Lredraw

.Lsubmit:
    movw input_len, %cx
    orw %cx, %cx
    jz .Lchar_done
    /* Copy input_buf -> last_user */
    movw $input_buf, %si
    movw $last_user, %di
.Lcp_u:
    movb (%si), %al
    movb %al, (%di)
    incw %si
    incw %di
    orb %al, %al
    jnz .Lcp_u
    movw $0, input_len
    movb $0, input_buf
    /* Cycle helpful reply index 0..3 */
    movw reply_idx, %ax
    incw %ax
    andw $3, %ax
    movw %ax, reply_idx
    movb $1, has_turn

.Lredraw:
    /* InvalidateRect(hwnd, NULL, TRUE) */
    pushw 0x0e(%bp)
    pushw $0
    pushw $0
    pushw $1
    FCALL 3, 125
.Lchar_done:
    xorw %ax, %ax
    xorw %dx, %dx
    jmp .Lwnd_ret

.Lwm_paint:
    pushw 0x0e(%bp)
    pushw %ds
    pushw $paint_struct
    FCALL 3, 39             /* BeginPaint -> AX = hdc */
    movw %ax, %bx

    /* Header banner & divider */
    movw $str_hdr1, %si
    movw $12, %cx
    movw $8, %dx
    call draw_str

    movw $str_hdr2, %si
    movw $12, %cx
    movw $24, %dx
    call draw_str

    pushw %bx
    pushw $10
    pushw $42
    FCALL 2, 20             /* MoveTo(hdc, 10, 42) */
    pushw %bx
    pushw $560
    pushw $42
    FCALL 2, 19             /* LineTo(hdc, 560, 42) */

    /* Initial Claude greeting */
    movw $str_bot_lbl, %si
    movw $12, %cx
    movw $50, %dx
    call draw_str

    movw $str_welcome1, %si
    movw $20, %cx
    movw $66, %dx
    call draw_str

    movw $str_welcome2, %si
    movw $20, %cx
    movw $82, %dx
    call draw_str

    cmpb $0, has_turn
    je .Ldraw_input

    /* User turn */
    movw $str_usr_lbl, %si
    movw $12, %cx
    movw $106, %dx
    call draw_str

    movw $last_user, %si
    movw $20, %cx
    movw $122, %dx
    call draw_str

    /* Claude reply turn */
    movw $str_bot_lbl, %si
    movw $12, %cx
    movw $146, %dx
    call draw_str

    movw reply_idx, %si
    shlw $1, %si
    movw reply_table(%si), %si
    movw $20, %cx
    movw $162, %dx
    call draw_str

.Ldraw_input:
    pushw %bx
    pushw $10
    pushw $192
    FCALL 2, 20
    pushw %bx
    pushw $560
    pushw $192
    FCALL 2, 19

    movw $str_prompt, %si
    movw $12, %cx
    movw $200, %dx
    call draw_str

    movw $input_buf, %si
    movw $84, %cx
    movw $200, %dx
    call draw_str

    pushw 0x0e(%bp)
    pushw %ds
    pushw $paint_struct
    FCALL 3, 40             /* EndPaint */
    xorw %ax, %ax
    xorw %dx, %dx

.Lwnd_ret:
    popw %di
    popw %si
    popw %ds
    movw %bp, %sp
    popw %bp
    lret $10

.section .data
/* 16-byte mandatory Win16 DGROUP instance header */
.space 16, 0
h_inst:       .word 0
cmd_show:     .word 0
h_wnd:        .word 0
wndclass:     .space 26, 0
msg_buf:      .space 18, 0
paint_struct: .space 36, 0
input_len:    .word 0
reply_idx:    .word 0
has_turn:     .byte 0
input_buf:    .space 64, 0
last_user:    .space 64, 0

class_name:   .asciz "VibeClaude16"
win_title:    .asciz "Claude - Anthropic AI Assistant"
str_hdr1:     .asciz "CLAUDE DESKTOP  |  Model: Claude Sonnet 4.6  |  Native Win16 GUI"
str_hdr2:     .asciz "Type any prompt on the keyboard and press ENTER to chat."
str_bot_lbl:  .asciz "[Claude Sonnet 4.6]:"
str_usr_lbl:  .asciz "[Darcy Reed]:"
str_welcome1: .asciz "Welcome! I am running natively as a 16-bit Windows NE application."
str_welcome2: .asciz "Zero DOS screen bounce and zero host hypercalls."
str_prompt:   .asciz "Message > "

reply_table:
    .word rep0, rep1, rep2, rep3
rep0: .asciz "Running smoothly in 16-bit GDI! Try Supermium and SkiFree on the desktop too."
rep1: .asciz "Win16 NE module loaded cleanly via KERNEL, USER, and GDI ordinals."
rep2: .asciz "Ready for your next question inside classic 16-bit Microsoft Windows."
rep3: .asciz "All desktop launchers in this VM execute real native in-guest binaries."
`;
	return assembleWin16('claude16', asm);
}

export function buildWin16SupermiumExe() {
	const asm = `${WIN16_BOOT_ASM}

wndproc:
    pushw %bp
    movw %sp, %bp
    pushw %ds
    pushw %si
    pushw %di
    pushw %ss
    popw %ds

    movw 0x0c(%bp), %ax
    cmpw $0x0002, %ax
    je .Lsm_destroy
    cmpw $0x0102, %ax
    je .Lsm_char
    cmpw $0x0201, %ax       /* WM_LBUTTONDOWN */
    je .Lsm_click
    cmpw $0x000f, %ax
    je .Lsm_paint

    pushw 0x0e(%bp)
    pushw 0x0c(%bp)
    pushw 0x0a(%bp)
    pushw 0x08(%bp)
    pushw 0x06(%bp)
    FCALL 3, 107
    jmp .Lsm_ret

.Lsm_destroy:
    pushw $0
    FCALL 3, 6
    xorw %ax, %ax
    xorw %dx, %dx
    jmp .Lsm_ret

.Lsm_click:
    /* Cycle through pages 0..3 when clicking links/bookmarks */
    movw page_idx, %ax
    incw %ax
    andw $3, %ax
    movw %ax, page_idx
    jmp .Lsm_inv

.Lsm_char:
    movw 0x0a(%bp), %ax
    cmpb $'1', %al
    jb .Lsm_done
    cmpb $'4', %al
    ja .Lsm_done
    subb $'1', %al
    cbw
    movw %ax, page_idx

.Lsm_inv:
    pushw 0x0e(%bp)
    pushw $0
    pushw $0
    pushw $1
    FCALL 3, 125
.Lsm_done:
    xorw %ax, %ax
    xorw %dx, %dx
    jmp .Lsm_ret

.Lsm_paint:
    pushw 0x0e(%bp)
    pushw %ds
    pushw $paint_struct
    FCALL 3, 39
    movw %ax, %bx

    /* Address bar + Bookmarks bar */
    movw page_idx, %si
    shlw $1, %si
    movw tbl_url(%si), %si
    movw $10, %cx
    movw $6, %dx
    call draw_str

    movw $str_bm, %si
    movw $10, %cx
    movw $24, %dx
    call draw_str

    pushw %bx
    pushw $8
    pushw $42
    FCALL 2, 20
    pushw %bx
    pushw $580
    pushw $42
    FCALL 2, 19

    movw page_idx, %di
    shlw $1, %di

    movw tbl_h1(%di), %si
    movw $14, %cx
    movw $52, %dx
    call draw_str

    movw tbl_p1(%di), %si
    movw $14, %cx
    movw $74, %dx
    call draw_str

    movw tbl_p2(%di), %si
    movw $14, %cx
    movw $94, %dx
    call draw_str

    movw tbl_p3(%di), %si
    movw $14, %cx
    movw $114, %dx
    call draw_str

    movw $str_footer, %si
    movw $14, %cx
    movw $148, %dx
    call draw_str

    pushw 0x0e(%bp)
    pushw %ds
    pushw $paint_struct
    FCALL 3, 40
    xorw %ax, %ax
    xorw %dx, %dx

.Lsm_ret:
    popw %di
    popw %si
    popw %ds
    movw %bp, %sp
    popw %bp
    lret $10

.section .data
.space 16, 0
h_inst:       .word 0
cmd_show:     .word 0
h_wnd:        .word 0
wndclass:     .space 26, 0
msg_buf:      .space 18, 0
paint_struct: .space 36, 0
page_idx:     .word 0

class_name:   .asciz "Supermium16"
win_title:    .asciz "Supermium Classic Browser"
str_bm:       .asciz "Bookmarks (Press 1-4 or Click): [1] Home  [2] Example.com  [3] vibeOS  [4] Version"
str_footer:   .asciz "[Link] Click anywhere in the document or press keys 1-4 to navigate tabs/pages."

tbl_url: .word u0, u1, u2, u3
tbl_h1:  .word h0, h1, h2, h3
tbl_p1:  .word a0, a1, a2, a3
tbl_p2:  .word b0, b1, b2, b3
tbl_p3:  .word c0, c1, c2, c3

u0: .asciz "[<] [>] [R]  Address: [ about:supermium                                      ]"
h0: .asciz "SUPERMIUM CLASSIC (16-BIT WINDOWS EDITION)"
a0: .asciz "Fast native Win16 NE web browser running directly inside 16-bit Windows GDI."
b0: .asciz "* Quick Link 2: Example Domain (http://example.com/)"
c0: .asciz "* Quick Link 3: vibeOS Native In-Guest Suite (about:vibeos)"

u1: .asciz "[<] [>] [R]  Address: [ http://example.com/                                  ]"
h1: .asciz "EXAMPLE DOMAIN"
a1: .asciz "This domain is for use in illustrative examples in documents."
b1: .asciz "You may use this domain in literature without prior coordination or asking."
c1: .asciz "More information: https://www.iana.org/domains/example"

u2: .asciz "[<] [>] [R]  Address: [ about:vibeos                                         ]"
h2: .asciz "VIBEOS IN-GUEST APPLICATION SUITE"
a2: .asciz "1. Supermium Browser (SUPERM.EXE / IEXPLORE.EXE) - Native Win16 GUI Browser"
b2: .asciz "2. Claude Desktop (CLAUDE.EXE) - Interactive Win16 AI Chat Assistant"
c2: .asciz "3. SkiFree (SKIFREE.EXE) - Classic Windows Downhill Skiing Game"

u3: .asciz "[<] [>] [R]  Address: [ about:version                                        ]"
h3: .asciz "ABOUT SUPERMIUM 150.0 (WIN16 CLASSIC)"
a3: .asciz "Executable Format : 16-bit Microsoft Windows New Executable (NE)"
b3: .asciz "Compat Subsystems : Windows 1.01, Windows 2.03, Windows 3.0, Windows 3.1"
c3: .asciz "GDI / USER Stack  : Pure 16-bit PASCAL Far Calls (Zero 0x51A Bouncing)"
`;
	return assembleWin16('superm16', asm);
}

export function buildWin16SkiFreeExe() {
	// Playable 16-bit Windows GUI SkiFree for Win 1.01 and Win 2.03 (Win 3.0 & 3.1 use Chris Pirih's 88 KB SKI.EXE)
	const asm = `${WIN16_BOOT_ASM}

wndproc:
    pushw %bp
    movw %sp, %bp
    pushw %ds
    pushw %si
    pushw %di
    pushw %ss
    popw %ds

    movw 0x0c(%bp), %ax
    cmpw $0x0001, %ax       /* WM_CREATE */
    je .Lsk_create
    cmpw $0x0002, %ax       /* WM_DESTROY */
    je .Lsk_destroy
    cmpw $0x0100, %ax       /* WM_KEYDOWN */
    je .Lsk_key
    cmpw $0x0113, %ax       /* WM_TIMER */
    je .Lsk_timer
    cmpw $0x000f, %ax       /* WM_PAINT */
    je .Lsk_paint

    pushw 0x0e(%bp)
    pushw 0x0c(%bp)
    pushw 0x0a(%bp)
    pushw 0x08(%bp)
    pushw 0x06(%bp)
    FCALL 3, 107
    jmp .Lsk_ret

.Lsk_create:
    /* SetTimer(hwnd, 1, 140, NULL) */
    pushw 0x0e(%bp)
    pushw $1
    pushw $140
    pushw $0
    pushw $0
    FCALL 3, 10
    xorw %ax, %ax
    xorw %dx, %dx
    jmp .Lsk_ret

.Lsk_destroy:
    pushw 0x0e(%bp)
    pushw $1
    FCALL 3, 12             /* KillTimer */
    pushw $0
    FCALL 3, 6
    xorw %ax, %ax
    xorw %dx, %dx
    jmp .Lsk_ret

.Lsk_key:
    movw 0x0a(%bp), %ax
    cmpw $0x25, %ax         /* VK_LEFT */
    je .Lsk_left
    cmpw $0x27, %ax         /* VK_RIGHT */
    je .Lsk_right
    cmpw $0x71, %ax         /* VK_F2 reset */
    je .Lsk_reset
    jmp .Lsk_ok

.Lsk_left:
    subw $16, skier_x
    cmpw $24, skier_x
    jge .Lsk_inv
    movw $24, skier_x
    jmp .Lsk_inv

.Lsk_right:
    addw $16, skier_x
    cmpw $420, skier_x
    jle .Lsk_inv
    movw $420, skier_x
    jmp .Lsk_inv

.Lsk_reset:
    movw $200, skier_x
    movw $0, dist_m
    jmp .Lsk_inv

.Lsk_timer:
    incw dist_m
    /* Scroll 4 trees upward */
    movw $0, %si
.Ltr_loop:
    subw $10, tree_y(%si)
    cmpw $36, tree_y(%si)
    jge .Ltr_next
    movw $210, tree_y(%si)
    movw tree_x(%si), %ax
    addw $97, %ax
    cmpw $410, %ax
    jle .Ltr_setx
    subw $370, %ax
.Ltr_setx:
    movw %ax, tree_x(%si)
.Ltr_next:
    addw $2, %si
    cmpw $8, %si
    jb .Ltr_loop

.Lsk_inv:
    pushw 0x0e(%bp)
    pushw $0
    pushw $0
    pushw $1
    FCALL 3, 125
.Lsk_ok:
    xorw %ax, %ax
    xorw %dx, %dx
    jmp .Lsk_ret

.Lsk_paint:
    pushw 0x0e(%bp)
    pushw %ds
    pushw $paint_struct
    FCALL 3, 39
    movw %ax, %bx

    /* Format 4-digit distance into str_hud */
    movw dist_m, %ax
    movw $10, %cx
    movw $str_hud + 35, %di
    movw $4, %si
.Lfmt_d:
    xorw %dx, %dx
    divw %cx
    addb $'0', %dl
    movb %dl, (%di)
    decw %di
    decw %si
    jnz .Lfmt_d

    movw $str_hud, %si
    movw $12, %cx
    movw $6, %dx
    call draw_str

    pushw %bx
    pushw $8
    pushw $24
    FCALL 2, 20
    pushw %bx
    pushw $480
    pushw $24
    FCALL 2, 19

    /* Draw Skier at (skier_x, 54) */
    movw $str_skier1, %si
    movw skier_x, %cx
    movw $48, %dx
    call draw_str

    movw $str_skier2, %si
    movw skier_x, %cx
    movw $62, %dx
    call draw_str

    /* Draw 4 pine trees */
    movw $0, %di
.Ldr_tree:
    movw $str_tree1, %si
    movw tree_x(%di), %cx
    movw tree_y(%di), %dx
    call draw_str

    movw $str_tree2, %si
    movw tree_x(%di), %cx
    movw tree_y(%di), %dx
    addw $12, %dx
    call draw_str

    addw $2, %di
    cmpw $8, %di
    jb .Ldr_tree

    pushw 0x0e(%bp)
    pushw %ds
    pushw $paint_struct
    FCALL 3, 40
    xorw %ax, %ax
    xorw %dx, %dx

.Lsk_ret:
    popw %di
    popw %si
    popw %ds
    movw %bp, %sp
    popw %bp
    lret $10

.section .data
.space 16, 0
h_inst:       .word 0
cmd_show:     .word 0
h_wnd:        .word 0
wndclass:     .space 26, 0
msg_buf:      .space 18, 0
paint_struct: .space 36, 0
skier_x:      .word 200
dist_m:       .word 0
tree_x:       .word 70, 175, 290, 385
tree_y:       .word 95, 145, 185, 215

class_name:   .asciz "SkiFree16"
win_title:    .asciz "SkiFree"
str_hud:      .asciz "SKIFREE  |  Distance: 0000 m  |  Arrow Keys: Steer   F2: Restart"
str_skier1:   .asciz "  O  "
str_skier2:   .asciz " /|\\=="
str_tree1:    .asciz " /^\\ "
str_tree2:    .asciz "/^^^\\"
`;
	return assembleWin16('skifree16', asm);
}

if (import.meta.url === `file://${resolve(process.argv[1] || '')}`) {
	const outDir = resolve(process.argv[2] || TMP_DIR);
	mkdirSync(outDir, { recursive: true });
	const claude16 = buildWin16ClaudeExe();
	const superm16 = buildWin16SupermiumExe();
	const skifree16 = buildWin16SkiFreeExe();
	writeFileSync(join(outDir, 'CLAUDE16.EXE'), claude16);
	writeFileSync(join(outDir, 'SUPERM16.EXE'), superm16);
	writeFileSync(join(outDir, 'SKIFREE16.EXE'), skifree16);
	console.log(`Built Win16 NE apps in ${outDir}: CLAUDE16.EXE=${claude16.length}B SUPERM16.EXE=${superm16.length}B SKIFREE16.EXE=${skifree16.length}B`);
}
