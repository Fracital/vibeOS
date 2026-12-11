/* vibe-kernel BIOS loader: a boot sector plus a stage 2 for disks booted by a PC BIOS
 * (vibeDOS, QEMU without -kernel, real machines in legacy mode). Disk layout:
 *
 *   sector 0        this boot sector
 *   sectors 1-31    stage 2 (below)
 *   sector 32 on    kernel.bin, the flat image linked at 1 MiB
 *
 * Stage 2 enables A20, reads the E820 map, loads the kernel to 1 MiB in 32 KiB chunks
 * (each chunk is read below 1 MiB with INT 13h and copied up from 32-bit protected mode),
 * sets a 32 bpp VBE linear mode (1024x768 if listed), fills a Multiboot 1 info block and
 * enters the kernel's Multiboot entry in protected mode with EAX = 0x2BADB002.
 *
 * mkdisk.py patches the kernel sector count after the "VIBEKSEC" marker and an optional
 * kernel command line after "VIBECMDL".
 *
 * Fixed low memory: 0x1000 Multiboot info, 0x1400 command line, 0x2000 memory map,
 * 0x3000 VBE controller info, 0x3200 VBE mode info, 0x10000 disk read buffer. */

	.intel_syntax noprefix
	.code16
	.text
	.global _start

	.set MBI, 0x1000
	.set CMDLINE, 0x1400
	.set MMAP, 0x2000
	.set VBE_CTRL, 0x3000
	.set VBE_MODE, 0x3200
	.set BUF_SEG, 0x1000
	.set STAGE2_SECTORS, 31
	.set KERNEL_LBA, 32
	.set CHUNK, 64

_start:
	cli
	xor ax, ax
	mov ds, ax
	mov es, ax
	mov ss, ax
	mov sp, 0x7C00
	sti
	cld
	mov [boot_drive], dl

	mov si, offset dap
	mov ah, 0x42
	int 0x13
	jnc 1f
	/* no INT 13h extensions: CHS cylinder 0, head 0, sectors 2..32 */
	mov ax, 0x0200 + STAGE2_SECTORS
	mov cx, 0x0002
	xor dh, dh
	mov dl, [boot_drive]
	mov bx, 0x7E00
	int 0x13
	jc 2f
1:
	jmp stage2
2:
	mov si, offset msg_s1_err
	call print
3:
	hlt
	jmp 3b

print:
	lodsb
	test al, al
	jz 4f
	mov ah, 0x0E
	mov bx, 7
	int 0x10
	jmp print
4:
	ret

	.balign 4
dap:
	.byte 16, 0
	.word STAGE2_SECTORS
	.word 0x7E00, 0
	.long 1, 0
boot_drive:
	.byte 0x80
msg_s1_err:
	.asciz "vibe-kernel: cannot read stage 2"

	.org 510
	.word 0xAA55

/* ---------------- stage 2, at 0x7E00 ---------------- */

stage2:
	mov si, offset msg_hello
	call print

	/* A20: port 0x92 fast gate, then the BIOS call */
	in al, 0x92
	or al, 2
	and al, 0xFE
	out 0x92, al
	mov ax, 0x2401
	int 0x15

	/* zero the info block and memory map area */
	mov di, MBI
	mov cx, (VBE_CTRL - MBI) / 2
	xor ax, ax
	rep stosw

	/* conventional and extended memory sizes (flags bit 0) */
	int 0x12
	mov [MBI + 4], ax
	mov ax, 0xE801
	int 0x15
	jc 5f
	test ax, ax
	jnz 6f
	mov ax, cx
	mov bx, dx
6:
	movzx eax, ax
	movzx ebx, bx
	shl ebx, 6
	add eax, ebx
	mov [MBI + 8], eax
	jmp 7f
5:
	mov ah, 0x88
	int 0x15
	mov [MBI + 8], ax
7:
	or dword ptr [MBI], 1

	/* E820 into Multiboot 1 entries: u32 size (20), then the 20-byte BIOS record */
	mov di, MMAP + 4
	xor ebx, ebx
	xor bp, bp
8:
	mov eax, 0xE820
	mov edx, 0x534D4150
	mov ecx, 20
	int 0x15
	jc 9f
	cmp eax, 0x534D4150
	jne 9f
	mov dword ptr [di - 4], 20
	add di, 24
	inc bp
	test ebx, ebx
	jz 9f
	cmp bp, 120
	jb 8b
9:
	test bp, bp
	jz 10f
	movzx eax, bp
	imul eax, eax, 24
	mov [MBI + 44], eax
	mov dword ptr [MBI + 48], MMAP
	or dword ptr [MBI], 1 << 6
10:

	/* INT 13h extensions present? */
	mov ah, 0x41
	mov bx, 0x55AA
	mov dl, [boot_drive]
	int 0x13
	jc 11f
	cmp bx, 0xAA55
	jne 11f
	mov byte ptr [have_ext], 1
	jmp 12f
11:
	/* CHS geometry for the fallback reader */
	mov ah, 0x08
	mov dl, [boot_drive]
	xor di, di
	int 0x13
	jc disk_error
	mov al, cl
	and al, 0x3F
	mov [chs_spt], al
	inc dh
	mov [chs_heads], dh
12:

	/* the kernel, CHUNK sectors at a time: read below 1 MiB, copy up in protected mode */
	mov eax, [kernel_sectors]
	mov [remaining], eax
	mov dword ptr [lba], KERNEL_LBA
	mov dword ptr [dest], 0x100000
13:
	mov eax, [remaining]
	test eax, eax
	jz 15f
	cmp eax, CHUNK
	jbe 14f
	mov eax, CHUNK
14:
	mov [count], ax
	call read_chunk
	movzx ecx, word ptr [count]
	shl ecx, 7
	mov esi, BUF_SEG * 16
	mov edi, [dest]
	call pm_copy
	movzx eax, word ptr [count]
	add [lba], eax
	sub [remaining], eax
	shl eax, 9
	add [dest], eax
	mov si, offset msg_dot
	call print
	jmp 13b
15:
	mov si, offset msg_crlf
	call print

	/* the kernel's Multiboot 1 header must be at 1 MiB */
	mov esi, 0x100000
	mov edi, BUF_SEG * 16
	mov ecx, 8
	call pm_copy
	push ds
	mov ax, BUF_SEG
	mov ds, ax
	cmp dword ptr [0], 0x1BADB002
	pop ds
	jne bad_kernel

	/* command line and loader name */
	mov si, offset cmdline
	mov di, CMDLINE
16:
	lodsb
	stosb
	test al, al
	jnz 16b
	mov dword ptr [MBI + 16], CMDLINE
	or dword ptr [MBI], 1 << 2
	mov si, offset loader_name
	mov di, CMDLINE + 0x100
17:
	lodsb
	stosb
	test al, al
	jnz 17b
	mov dword ptr [MBI + 64], CMDLINE + 0x100
	or dword ptr [MBI], 1 << 9

	call vbe_setup

	/* into the kernel */
	cli
	lgdt [gdt_desc]
	mov eax, cr0
	or al, 1
	mov cr0, eax
	.byte 0x66, 0xEA
	.long pm_kernel
	.word 0x08

disk_error:
	mov si, offset msg_disk
	jmp die
bad_kernel:
	mov si, offset msg_badk
die:
	call print
18:
	hlt
	jmp 18b

/* reads [count] sectors at [lba] to BUF_SEG:0 */
read_chunk:
	cmp byte ptr [have_ext], 0
	je 20f
	mov ax, [count]
	mov [dap2_count], ax
	mov eax, [lba]
	mov [dap2_lba], eax
	mov si, offset dap2
	mov ah, 0x42
	mov dl, [boot_drive]
	int 0x13
	jc disk_error
	ret
20:
	/* CHS, one sector at a time */
	xor bx, bx
	mov cx, [count]
	mov eax, [lba]
21:
	push cx
	push eax
	push bx
	xor edx, edx
	movzx ecx, byte ptr [chs_spt]
	div ecx
	inc dl
	mov cl, dl
	xor edx, edx
	movzx ebx, byte ptr [chs_heads]
	div ebx
	mov dh, dl
	mov ch, al
	shl ah, 6
	or cl, ah
	pop bx
	push bx
	mov ax, BUF_SEG
	mov es, ax
	mov ax, 0x0201
	mov dl, [boot_drive]
	int 0x13
	mov ax, 0
	mov es, ax
	jc disk_error
	pop bx
	add bx, 512
	pop eax
	inc eax
	pop cx
	loop 21b
	ret

/* copies ECX dwords from ESI to EDI (32-bit physical addresses) */
pm_copy:
	cli
	lgdt [gdt_desc]
	mov eax, cr0
	or al, 1
	mov cr0, eax
	.byte 0x66, 0xEA
	.long pm_copy32
	.word 0x08
	.code32
pm_copy32:
	mov ax, 0x10
	mov ds, ax
	mov es, ax
	cld
	rep movsd
	.byte 0xEA
	.long pm_back16
	.word 0x18
	.code16
pm_back16:
	mov ax, 0x20
	mov ds, ax
	mov es, ax
	mov eax, cr0
	and al, 0xFE
	mov cr0, eax
	.byte 0xEA
	.word pm_real
	.word 0
pm_real:
	xor ax, ax
	mov ds, ax
	mov es, ax
	sti
	ret

/* picks a 32 bpp linear direct-color mode, 1024x768 when listed, and records it in the
 * Multiboot info (flags bit 12). Leaves text mode on any failure; the kernel then
 * programs the Bochs VBE registers itself or stays on serial. */
vbe_setup:
	cmp byte ptr [cmdline_novbe], 0
	jne 39f
	mov dword ptr [VBE_CTRL], 0x32454256
	mov ax, 0x4F00
	mov di, VBE_CTRL
	int 0x10
	cmp ax, 0x004F
	jne 39f
	lfs si, [VBE_CTRL + 14]
	mov word ptr [best_mode], 0xFFFF
30:
	mov cx, fs:[si]
	cmp cx, 0xFFFF
	je 33f
	add si, 2
	push si
	push fs
	mov ax, 0x4F01
	mov di, VBE_MODE
	int 0x10
	pop fs
	pop si
	cmp ax, 0x004F
	jne 30b
	mov ax, [VBE_MODE]
	and ax, 0x81
	cmp ax, 0x81
	jne 30b
	cmp byte ptr [VBE_MODE + 25], 32
	jne 30b
	cmp byte ptr [VBE_MODE + 27], 6
	jne 30b
	cmp word ptr [VBE_MODE + 18], 1024
	jne 31f
	cmp word ptr [VBE_MODE + 20], 768
	jne 31f
	mov [best_mode], cx
	jmp 33f
31:
	cmp word ptr [best_mode], 0xFFFF
	jne 30b
	cmp word ptr [VBE_MODE + 18], 1024
	ja 30b
	mov [best_mode], cx
	jmp 30b
33:
	mov cx, [best_mode]
	cmp cx, 0xFFFF
	je 39f
	mov ax, 0x4F01
	mov di, VBE_MODE
	int 0x10
	cmp ax, 0x004F
	jne 39f
	mov ax, 0x4F02
	mov bx, [best_mode]
	or bx, 0x4000
	int 0x10
	cmp ax, 0x004F
	jne 39f
	mov eax, [VBE_MODE + 40]
	mov [MBI + 88], eax
	mov dword ptr [MBI + 92], 0
	movzx eax, word ptr [VBE_MODE + 16]
	cmp word ptr [VBE_CTRL + 4], 0x0300
	jb 34f
	movzx eax, word ptr [VBE_MODE + 50]
34:
	mov [MBI + 96], eax
	movzx eax, word ptr [VBE_MODE + 18]
	mov [MBI + 100], eax
	movzx eax, word ptr [VBE_MODE + 20]
	mov [MBI + 104], eax
	mov byte ptr [MBI + 108], 32
	mov byte ptr [MBI + 109], 1
	mov al, [VBE_MODE + 32]
	mov [MBI + 110], al
	mov al, [VBE_MODE + 31]
	mov [MBI + 111], al
	mov al, [VBE_MODE + 34]
	mov [MBI + 112], al
	mov al, [VBE_MODE + 33]
	mov [MBI + 113], al
	mov al, [VBE_MODE + 36]
	mov [MBI + 114], al
	mov al, [VBE_MODE + 35]
	mov [MBI + 115], al
	or dword ptr [MBI], 1 << 12
39:
	ret

	.code32
pm_kernel:
	mov ax, 0x10
	mov ds, ax
	mov es, ax
	mov fs, ax
	mov gs, ax
	mov ss, ax
	mov esp, 0x7C00
	mov edi, [0x100014]
	mov ecx, [0x100018]
	sub ecx, edi
	xor eax, eax
	cld
	rep stosb
	mov eax, 0x2BADB002
	mov ebx, MBI
	jmp dword ptr [0x10001C]
	.code16

	.balign 8
gdt:
	.quad 0
	.quad 0x00CF9A000000FFFF
	.quad 0x00CF92000000FFFF
	.quad 0x00009A000000FFFF
	.quad 0x000092000000FFFF
gdt_desc:
	.word gdt_desc - gdt - 1
	.long gdt

	.balign 4
dap2:
	.byte 16, 0
dap2_count:
	.word 0
	.word 0, BUF_SEG
dap2_lba:
	.long 0, 0

lba:            .long 0
dest:           .long 0
remaining:      .long 0
count:          .word 0
best_mode:      .word 0xFFFF
have_ext:       .byte 0
chs_spt:        .byte 63
chs_heads:      .byte 16

msg_hello:      .asciz "vibe-kernel BIOS loader: loading kernel"
msg_dot:        .asciz "."
msg_crlf:       .asciz "\r\n"
msg_disk:       .asciz "\r\nvibe-kernel: disk read error"
msg_badk:       .asciz "\r\nvibe-kernel: no Multiboot header at 1 MiB"
loader_name:    .asciz "vibe-kernel bios loader"

	.balign 4
	.ascii "VIBEKSEC"
kernel_sectors: .long 0
	.ascii "VIBECMDL"
/* set to 1 by mkdisk.py when the command line contains novbe */
cmdline_novbe:  .byte 0
cmdline:        .fill 120, 1, 0

	.org 512 * 32
