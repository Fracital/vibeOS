# win32k.sys HLE

`src/dos/win32kHle.ts` (TypeScript engine) and `rust/crates/vibe-dev/src/win32k_hle.rs` (Rust
engine) run a few entry points of a Windows NT guest's own win32k.sys as host code, through the
guest kernel HLE trap (opcode `FE 38 C0` written over the first three bytes of the function). The
guest then stops executing those functions as emulated x86.

- TypeScript: part of the guest kernel HLE layer (`src/dos/guestKernelHle.ts`), on when the
  machine is created with `guestKernelHle: true`. In vibeBox that is the per-VM setting Settings >
  System > Acceleration > Guest Kernel HLE (`VmConfig.guestKernelHle`), on by default for the
  presets in `GUEST_KERNEL_HLE_PRESETS` (Windows XP, which therefore runs on the TypeScript
  engine). With it on, every CPU runs in the machine worker: AP workers have no callback table.
- Rust: `Board.win32k`, off by default; `VIBEBOX_WIN32K_HLE=1` turns it on in vibebox, and
  vibe-wasm exports `vibe_win32k_enable`, `vibe_win32k_set_group`, `vibe_win32k_set_diff`,
  `vibe_win32k_status`, `vibe_win32k_cursor`, `vibe_win32k_buffer` and `vibe_win32k_mouse`.
  vibebox has `--abs X,Y,BUTTONS` (pointer through win32k) and `--settle N` (run until idle and
  print the busy instructions) steps.

## Traps

| Trap | Group | What the host does |
| --- | --- | --- |
| `EngSetPointerShape` | cursor | Records the pointer shape (1bpp AND/XOR, color plus AND mask through the XLATEOBJ, or the 32bpp premultiplied alpha surface XP builds for shadowed cursors) as straight RGBA, answers `SPS_ACCEPT_NOEXCLUDE` and creates no sprite. |
| `EngMovePointer` | cursor | Records the position and visibility (`x == -1` hides). |
| `ProcessMouseInput` | input | Replaces the `MOUSE_INPUT_DATA` records of the read that completed with the host's own: absolute moves (`MOUSE_MOVE_ABSOLUTE`), button transitions, wheel deltas. The guest code then runs on them. |
| `ProcessKeyboardInput` | input | Replaces the `KEYBOARD_INPUT_DATA` records with queued host keys (make code, `KEY_BREAK`, `KEY_E0`, `KEY_E1`), up to ten per read. One PS/2 key per batch rings the guest. |
| `vSrcAlignCopyMemory` | gdi | memmove of one scanline (RAM, VRAM or both). |
| `vSrcCopyS32D32Identity` | gdi | A whole 32bpp source copy blt with no color translation, row by row in the guest's order. |
| `vSrcOpaqCopyS1D32` | gdi | 1bpp to 32bpp opaque expansion (opaque text, mono bitmaps). |
| `vSrcTranCopyS1D32` | gdi | 1bpp to 32bpp transparent expansion (text over a background). |

`machine.guestKernelHle.win32k` is the `Win32kHle` instance:

- `setTrapEnabled(name, on)` and `setGroupEnabled('cursor' | 'input' | 'gdi', on)`: kill
  switches. Turning a trap off restores the guest's bytes at once.
- `setDiffMode(on)`: the drawing traps compute their result without writing it, the guest code
  runs, and a return trap in the five padding bytes in front of the function compares the guest's
  bytes with the host's when it returns. A mismatch disables that trap and is logged with the
  call's arguments. `trapInfo()` reports `diffChecks` and `diffMismatches` per trap.
- `cursorState()`, `hardwareCursorBitmap()`, `isPointerTrapped()`: the pointer for the host.
  `vibeDosWorkerEntry.ts` posts it as the existing `'mouse-cursor'` message with source
  `'hardware'`. A shape with no visible pixel reports no cursor, so the host keeps drawing the
  system cursor by name: the shipped XP disk's system cursors are blank on purpose.
- `pushMouse(x, y, buttons, wheel, w, h)`, `isInputTrapped()`: host input.
  `VibeDosMachine.setMouseState` and `pushWin32kMouseWheel` use it while
  `isWin32kMouseActive()` is true, and ring the guest with one zero PS/2 packet so that
  mouclass completes win32k's pending read. The kernel-RAM cursor sync and the one-pixel nudge of
  `guestMouseSync.ts` are skipped for that guest.

## How each function is found

win32k.sys is found at a fixed session space base (0xbf800000 on XP and Server 2003,
0xa0000000 on NT 4.0 and 2000, searched in 64 KiB steps over 16 MiB) and otherwise in
`PsLoadedModuleList` (Vista and later, where session images move: Windows 7 x86 puts win32k at
0x954B0000 in the Tiny 7 state). The list head comes from the KPCR (base of GDT descriptor 0x30,
`KdVersionBlock` at +0x34, its `PsLoadedModuleList` at +0x18) or from ntoskrnl's export, ntoskrnl
found from the page fault handler; Windows 7 with the 2018 KVA shadow keeps its interrupt
handlers outside ntoskrnl, so only the KPCR route works there. The list walk reads names and
`DllBase` only, so any CR3 can do it. Traps are installed and revalidated through an address
space that maps session space: the current CR3, or a user-mode CR3 seen at an earlier poll (an
idle CPU runs in the System process, which maps none). Traps carry `sessionSpace: true` so that
the kernel layer never revalidates them through the CR3 they were installed with.

- `EngSetPointerShape`, `EngMovePointer`: exports. The entry must match `8B FF 55 8B EC` (XP SP2
  and later) or `55 8B EC` (NT 4.0, 2000, XP before SP2). XP SP3 5.1.2600.5512: RVA 0x138BBA and
  0x138A38.
- `ProcessMouseInput`: not exported. Signature `8BFF558BEC 5151 53 E8???????? 33DB
  391D???????? A3???????? 0F85` in win32k's executable non-discardable sections; it must match
  exactly once. The offsets of `DEVICEINFO.iosb` and `DEVICEINFO.mouse.Data` come from the code
  after the entry: `cmp [edi+iosb], ebx; jl` and `lea esi, [edi+Data]` (0x28 and 0x58 on XP
  SP3). RVA 0x8660E on XP SP3. It is also the only caller of `xxxMoveEventAbsolute` (RVA
  0x86298), which writes `gptCursorAsync` (VA 0xBF9ABA38 on XP SP3).
- `ProcessKeyboardInput`: `8BFF558BEC 53 56 57 E8???????? A1???????? 85C0 8B7508 74?? 8378??00
  77?? 8B7E?? 8D46??`; `mov edi, [esi+iosb.Information]` and `lea eax, [esi+keyboard.Data]`
  give 0x28 and 0x70 on XP SP3. RVA 0x8B39D. Both readers are also listed in win32k's
  `aDeviceTemplate` (.data, RVA 0x19AE34 on XP SP3): `IOCTL_MOUSE_QUERY_ATTRIBUTES` 0xF0000, attr
  offset 0x4C, size 0x0C, data offset 0x58, size 0xF0, then the reader; `IOCTL_KEYBOARD_QUERY_
  ATTRIBUTES` 0xB0000, 0x4C, 0x1C, 0x70, 0x78, reader. That table is the fallback to locate the
  readers and their buffers on other builds.
- `vSrcAlignCopyMemory`: `8BFF558BEC 8B450C 8B4D08 3BC1 72`, accepted only when the MMX loop
  `0F 6F 06 0F 7F 07` follows within 160 bytes. RVA 0xB92A3 on XP SP3.
- `vSrcCopyS32D32Identity`: `8BFF558BEC 51 53 56 8B7508 837E0C00 8B4624 8B4E04 57 8D3C81 8B462C
  8B4E08 8D1C81` (the `4 * xSrcStart` and `4 * xDstStart` address forms). RVA 0x36E54 on XP SP3.
  The 24bpp twin right after it (`8D3C7F`, RVA 0x38BC6) is not trapped.
- `vSrcTranCopyS1D32`: `8BFF558BEC 8B450C 8B4D18 8B5514 53 56 8B7520 57 8BF8 C1F803 034508
  8D148A` (`pjDst + 4 * DstLeft`). RVA 0x70014 on XP SP3; the 16bpp twin (`8D144A`) is at
  0x143F1F. Windows 7's win32k carries the same bytes, and so does its `vSrcCopyS32D32Identity`.
- `vSrcOpaqCopyS1D32`: `8BFF558BEC 83EC24 8B550C A1???????? 8B4D18 53 56 8BF2 C1FA03 035508
  8945FC 8B4514 8D0488` (the security cookie load, `SrcLeft >> 3`, the expansion table). RVA
  0xFA305 on XP SP3.

To find these on another build: disassemble win32k, look for the export first, then for the
non-exported routines search for the instruction sequence the source implies (the BLTINFO field
offsets 0x04 pjSrc, 0x08 pjDst, 0x0C xDir, 0x10 cx, 0x14 cy, 0x1C lDeltaSrc, 0x20 lDeltaDst,
0x24 xSrcStart, 0x2C xDstStart, 0x34 fSrcAlignedRd are stable from NT 4.0 to XP), and check the
callers (`vSrcAlignCopyMemory` has four, all scanline copy routines).

## Windows 2000 and NT 4.0

- No hot patch prologue: functions start with `55 8B EC` and there is no five byte padding
  in front, so the scanned signatures above (which begin `8B FF`) do not match, and differential
  mode has no return trap slot (the drawing trap then just runs the guest code).
- win32k sits at 0xa0000000. Both use framebuf.dll on the Bochs adapter, which declines
  `DrvSetPointerShape`, so the cursor traps apply unchanged.
- 2000 has `ProcessMouseInput` with a `DEVICEINFO` of its own; the offsets come from the code as
  on XP, but the entry signature differs. NT 4.0 reads the mouse in the raw input thread through
  `MouseApcProcedure` instead, with a single device and no `DEVICEINFO` list.
- `vSrcAlignCopyMemory` dates from 1999, so NT 4.0 has none: it copies scanlines with
  `RtlMoveMemory`, and there the blt trap is `vSrcCopyS32D32Identity` alone (ntoskrnl's
  `memmove` in `KERNEL_TARGETS_X86` covers the rest, off by default). Check 2000 for it before
  relying on it.

## Measurements

Shipped XP SP3 desktop at 512 MiB (uniprocessor kernel, 800x600x32), Notepad with 60 lines, TypeScript
engine in Node on devbox, 2026-12-11. Guest instructions per input event until the guest idles
again (50,000 instruction granularity), and wall time per event. Both columns run with the input
and cursor traps on, so the pointer path is the same; only the three GDI traps differ.

| Case | GDI traps off | GDI traps on |
| --- | --- | --- |
| Drag Notepad's title bar, 40 moves of 4x2 px | 1,082,500 insns, 305 ms | 218,750 insns, 71 ms |
| Page down/up in Notepad, 40 keys | 921,250 insns, 125 ms | 501,250 insns, 86 ms |
| Typing in Notepad, 60 keys | 100,000 insns, 38 ms | 100,000 insns, 37 ms |

Before the traps, 68 percent of the drag's instructions were the MMX loop of
`vSrcAlignCopyMemory` and 22 percent of the scroll's were `vSrcOpaqCopyS1D32`. What remains is
spread over win32k's locking and window manager code, ntoskrnl and user mode; typing has no hot
GDI routine.

Correctness on the same runs: differential mode checked 20,860 `vSrcAlignCopyMemory`, 169
`vSrcCopyS32D32Identity` and 788 `vSrcOpaqCopyS1D32` calls with no mismatch, and the frames after
each case match the untrapped run except the 13 pixel Notepad caret, whose blink phase follows
the instruction count. With the cursor traps on, hover frames match the untrapped run pixel for
pixel. The input trap puts the pointer on the exact pixel at (0, 0), (799, 599) and four other
points, and a 160x80 px drag moves the window by exactly 160x80, where the kernel RAM nudge path
moved it 356x160.
