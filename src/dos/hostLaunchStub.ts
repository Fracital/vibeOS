// Generators for tiny real x86 executables that trigger the vibeOS guest-to-host
// app launch hypercall (port 0x51A for 16-bit DOS/Win16/9x, CPUID 0x40000099 for
// ring-3-safe Win32 NT/2k/XP/9x).

export const VIBEOS_HOST_LAUNCH_PORT = 0x51a;
export const VIBEOS_HOST_LAUNCH_CPUID_LEAF = 0x40000099;

/**
 * Builds a minimal 16-bit DOS .COM executable (14 + appId.length + 1 bytes)
 * that writes `<appId>\0` to I/O port 0x51A and exits cleanly via INT 20h.
 * Works in MS-DOS, Windows 1.01, 2.03, 3.0, 3.1, 95, 98, and Me.
 */
export function buildDosComLauncher(appId: string): Uint8Array {
	const id = appId.trim();
	if (!id || id.length > 120) {
		throw new Error(`Invalid host appId for .COM launcher: ${JSON.stringify(appId)}`);
	}
	const idBytes = new TextEncoder().encode(id);
	// org 0x100:
	//   0x100: mov si, 0x010E   ; BE 0E 01
	//   0x103: mov dx, 0x051A   ; BA 1A 05
	//   0x106: lodsb            ; AC
	//   0x107: out dx, al       ; EE
	//   0x108: test al, al      ; 84 C0
	//   0x10A: jnz 0x106 (-6)   ; 75 FA
	//   0x10C: int 0x20         ; CD 20
	//   0x10E: <appId>, 0x00
	const code = new Uint8Array([
		0xbe, 0x0e, 0x01,
		0xba, 0x1a, 0x05,
		0xac,
		0xee,
		0x84, 0xc0,
		0x75, 0xfa,
		0xcd, 0x20,
	]);
	const out = new Uint8Array(code.length + idBytes.length + 1);
	out.set(code, 0);
	out.set(idBytes, code.length);
	out[code.length + idBytes.length] = 0;
	return out;
}

/**
 * Builds a minimal 1024-byte valid Win32 GUI PE32 executable (single
 * KERNEL32.dll!ExitProcess import for full Win95/98/Me/NT/XP/7/10/11 PE
 * loader compatibility, ring-3 safe) that streams `<appId>\0` via CPUID leaf
 * 0x40000099 (ECX = byte) and exits cleanly via ExitProcess(0).
 */
export function buildWin32ExeLauncher(appId: string): Uint8Array {
	const id = appId.trim();
	if (!id || id.length > 120) {
		throw new Error(`Invalid host appId for Win32 .EXE launcher: ${JSON.stringify(appId)}`);
	}
	const idBytes = new TextEncoder().encode(id);
	const out = new Uint8Array(1024);
	const dv = new DataView(out.buffer);

	// DOS header (0x00..0x3F) — e_lfarlc >= 0x40 is required by Win95/98 to follow e_lfanew
	out[0] = 0x4d; // 'M'
	out[1] = 0x5a; // 'Z'
	dv.setUint16(0x02, 0x0090, true); // e_cblp
	dv.setUint16(0x04, 0x0003, true); // e_cp
	dv.setUint16(0x08, 0x0004, true); // e_cparhdr = 4 paragraphs (64 bytes)
	dv.setUint16(0x0c, 0xffff, true); // e_maxalloc
	dv.setUint16(0x10, 0x00b8, true); // e_sp
	dv.setUint16(0x18, 0x0040, true); // e_lfarlc = 0x40 (marks NE/PE extended header)
	dv.setUint32(0x3c, 0x80, true); // e_lfanew = 0x80

	// PE signature + COFF File Header (0x80..0x97)
	const pe = 0x80;
	out[pe] = 0x50; // 'P'
	out[pe + 1] = 0x45; // 'E'
	dv.setUint16(pe + 4, 0x014c, true); // Machine = IMAGE_FILE_MACHINE_I386
	dv.setUint16(pe + 6, 1, true); // NumberOfSections = 1
	dv.setUint16(pe + 20, 0x00e0, true); // SizeOfOptionalHeader = 224
	dv.setUint16(pe + 22, 0x010f, true); // Characteristics = EXECUTABLE_IMAGE | 32BIT_MACHINE | RELOCS_STRIPPED | LINE_NUMS_STRIPPED | LOCAL_SYMS_STRIPPED

	// Optional Header PE32 (0x98..0x177)
	const opt = pe + 24;
	dv.setUint16(opt + 0, 0x010b, true); // Magic = PE32
	out[opt + 2] = 6; // MajorLinkerVersion
	dv.setUint32(opt + 4, 0x0200, true); // SizeOfCode
	dv.setUint32(opt + 16, 0x1000, true); // AddressOfEntryPoint
	dv.setUint32(opt + 20, 0x1000, true); // BaseOfCode
	dv.setUint32(opt + 24, 0x1000, true); // BaseOfData
	dv.setUint32(opt + 28, 0x00400000, true); // ImageBase
	dv.setUint32(opt + 32, 0x1000, true); // SectionAlignment
	dv.setUint32(opt + 36, 0x0200, true); // FileAlignment
	dv.setUint16(opt + 40, 4, true); // MajorOperatingSystemVersion = 4 (Win95/NT4+)
	dv.setUint16(opt + 42, 0, true); // MinorOperatingSystemVersion = 0
	dv.setUint16(opt + 48, 3, true); // MajorSubsystemVersion = 3 (NT 3.51 / Win95+)
	dv.setUint16(opt + 50, 51, true); // MinorSubsystemVersion = 51
	dv.setUint32(opt + 56, 0x2000, true); // SizeOfImage
	dv.setUint32(opt + 60, 0x0200, true); // SizeOfHeaders
	dv.setUint16(opt + 68, 2, true); // Subsystem = IMAGE_SUBSYSTEM_WINDOWS_GUI (no console flash)
	dv.setUint32(opt + 72, 0x00100000, true); // SizeOfStackReserve
	dv.setUint32(opt + 76, 0x00001000, true); // SizeOfStackCommit
	dv.setUint32(opt + 80, 0x00100000, true); // SizeOfHeapReserve
	dv.setUint32(opt + 84, 0x00001000, true); // SizeOfHeapCommit
	dv.setUint32(opt + 92, 16, true); // NumberOfRvaAndSizes
	// DataDirectory[1]: Import Table (RVA 0x1080, size 40)
	dv.setUint32(opt + 96 + 8, 0x1080, true);
	dv.setUint32(opt + 96 + 12, 40, true);
	// DataDirectory[12]: IAT (RVA 0x10BC, size 8)
	dv.setUint32(opt + 96 + 12 * 8, 0x10bc, true);
	dv.setUint32(opt + 96 + 12 * 8 + 4, 8, true);

	// Section Header .text (0x178..0x19F)
	const sec = opt + 0x00e0;
	out.set([0x2e, 0x74, 0x65, 0x78, 0x74, 0x00, 0x00, 0x00], sec); // ".text"
	dv.setUint32(sec + 8, 0x0200, true); // VirtualSize
	dv.setUint32(sec + 12, 0x1000, true); // VirtualAddress
	dv.setUint32(sec + 16, 0x0200, true); // SizeOfRawData
	dv.setUint32(sec + 20, 0x0200, true); // PointerToRawData
	// Writable so the PE loader can resolve IAT[0] in place on Win95/98/NT/XP
	dv.setUint32(sec + 36, 0xe0000060, true); // CODE | INITIALIZED_DATA | EXECUTE | READ | WRITE

	// .text section at file offset 0x200 (VA 0x00401000)
	//   0x00: push ebx                 ; 53
	//   0x01: push esi                 ; 56
	//   0x02: mov esi, 0x00401100      ; BE 00 11 40 00
	//   0x07: movzx ecx, byte [esi]    ; 0F B6 0E
	//   0x0A: mov eax, 0x40000099      ; B8 99 00 00 40
	//   0x0F: cpuid                    ; 0F A2
	//   0x11: cmp byte [esi], 0        ; 80 3E 00
	//   0x14: je +3 (0x19)             ; 74 03
	//   0x16: inc esi                  ; 46
	//   0x17: jmp -18 (0x07)           ; EB EE
	//   0x19: pop esi                  ; 5E
	//   0x1A: pop ebx                  ; 5B
	//   0x1B: push 0                   ; 6A 00
	//   0x1D: call dword [0x004010BC]  ; FF 15 BC 10 40 00 (ExitProcess)
	//   0x23: xor eax, eax             ; 31 C0
	//   0x25: ret                      ; C3
	const code = new Uint8Array([
		0x53,
		0x56,
		0xbe, 0x00, 0x11, 0x40, 0x00,
		0x0f, 0xb6, 0x0e,
		0xb8, 0x99, 0x00, 0x00, 0x40,
		0x0f, 0xa2,
		0x80, 0x3e, 0x00,
		0x74, 0x03,
		0x46,
		0xeb, 0xee,
		0x5e,
		0x5b,
		0x6a, 0x00,
		0xff, 0x15, 0xbc, 0x10, 0x40, 0x00,
		0x31, 0xc0,
		0xc3,
	]);
	out.set(code, 0x200);

	// Import Directory Table at file offset 0x280 (RVA 0x1080)
	dv.setUint32(0x280, 0x10b0, true); // OriginalFirstThunk (ILT)
	dv.setUint32(0x28c, 0x10c8, true); // Name ("KERNEL32.dll")
	dv.setUint32(0x290, 0x10bc, true); // FirstThunk (IAT)
	// ILT at 0x2B0 (RVA 0x10B0) and IAT at 0x2BC (RVA 0x10BC)
	dv.setUint32(0x2b0, 0x10d8, true);
	dv.setUint32(0x2bc, 0x10d8, true);
	// DLL name at 0x2C8 (RVA 0x10C8)
	out.set(new TextEncoder().encode('KERNEL32.dll'), 0x2c8);
	// Hint/Name at 0x2D8 (RVA 0x10D8): hint=0 + "ExitProcess\0"
	out.set(new TextEncoder().encode('ExitProcess'), 0x2da);

	// <appId>\0 at file offset 0x300 (RVA 0x1100, VA 0x00401100)
	out.set(idBytes, 0x300);
	out[0x300 + idBytes.length] = 0;
	return out;
}
