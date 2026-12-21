# Building vibeOS guest drivers

This document lists what can be built on `devbox` today and what still requires a Windows build host with the Windows Driver Kit (WDK).

## Honest build status (2026-12-21)

| Driver | Status on devbox | Notes |
| --- | --- | --- |
| `ac97/vibeac97.c` | Compiles-only (`vibeac97.o`, 12 KB, exit 0, zero warnings) | Verified with `i686-w64-mingw32-gcc -c`. Not linked to a `.sys`, not catalog-signed, not booted in XP. |
| `bochs-vbe/vibevbe.c` | Compiles-only (`vibevbe.o`, 6.3 KB, exit 0, zero warnings) | Verified with `i686-w64-mingw32-gcc -c`. Not linked to a `.sys`, not catalog-signed, not booted in XP. |

## What is available on devbox

- Compilers: `/usr/bin/i686-w64-mingw32-gcc`, `/usr/bin/x86_64-w64-mingw32-gcc`
- DDK headers: `/usr/i686-w64-mingw32/include/ddk/` (`ntddk.h`, `wdm.h`, `miniport.h`, `video.h`, `portcls.h`)
- Kernel import libs (x86): `libntoskrnl.a`, `libhal.a`, `libvideoprt.a` (`libwdm.a` is not installed)

Object compile checks (run from `/home/dev/src/vibeos`):

```sh
mkdir -p /tmp/vibeos-drv-check

i686-w64-mingw32-gcc -c -Wall -Wextra \
  -I/usr/i686-w64-mingw32/include/ddk \
  -Iwindows-drivers/ac97 \
  -D_X86_ -DWINVER=0x0501 -D_WIN32_WINNT=0x0501 -DNTDDI_VERSION=0x06000000 \
  windows-drivers/ac97/vibeac97.c \
  -o /tmp/vibeos-drv-check/vibeac97.o

i686-w64-mingw32-gcc -c -Wall -Wextra \
  -I/usr/i686-w64-mingw32/include/ddk \
  -Iwindows-drivers/bochs-vbe \
  -D_X86_ -DWINVER=0x0501 -D_WIN32_WINNT=0x0501 -DNTDDI_VERSION=0x06000000 \
  windows-drivers/bochs-vbe/vibevbe.c \
  -o /tmp/vibeos-drv-check/vibevbe.o

rm -rf /tmp/vibeos-drv-check
```

Note on `-DNTDDI_VERSION=0x06000000`: mingw-w64's `ddk/wdm.h` guards `SYSTEM_POWER_STATE_CONTEXT` behind `NTDDI_VERSION >= NTDDI_VISTA` (line 2455) but references it unconditionally in `IO_STACK_LOCATION` (line 6678). Defining `NTDDI_VERSION=0x06000000` works around that header bug during mingw-w64 compile checks.

Note on `bochs-vbe/vibevbe.h`: under `__MINGW32__`, the header includes `<ntddk.h>` and provides the minimal `EMULATOR_ACCESS_ENTRY` / `PBANKED_SECTION_ROUTINE` declarations because mingw-w64's `ddk/miniport.h` cannot be included alongside `ntddk.h` without redeclaring `_INTERFACE_TYPE` and `_IO_RESOURCE_DESCRIPTOR`.

## Full Windows WDK build (required for `.sys` and `.cat`)

Windows XP (x86) uses the classic WDK 7.1.0 (7600.16385.1) `build.exe` environment. Open **x86 Checked/Free Build Environment (Windows XP)** and run:

```bat
cd windows-drivers\ac97
build -ceZ

cd ..\bochs-vbe
build -ceZ
```

For x64 targets (Windows XP x64 / Server 2003 / Vista+), use the **x64 Build Environment** with the same commands.

## Remaining steps to install into the XP guest image

1. Build `vibeac97.sys` and `vibevbe.sys` in WDK 7.1.0 (or link PE kernel drivers with subsystem `native` and entry `DriverEntry@8`).
2. Generate catalog files (`vibeac97.cat`, `vibevbe.cat`) using `Inf2Cat /driver:<dir> /os:XP_X86` (or `XP_X64`).
3. Sign the `.cat` files with a test or EV certificate via `SignTool sign /v /f <cert.pfx> /p <pass> <file>.cat`. (For unsigned local testing inside XP SP3, Device Manager allows clicking "Continue Anyway" when Driver Signing policy is set to Warn.)
4. Copy `*.inf`, `*.sys`, and `*.cat` into the guest (for example `C:\vibeOS-drivers\ac97\` and `C:\vibeOS-drivers\bochs-vbe\`).
5. Install via Device Manager ("Update Driver" -> "Have Disk") or `devcon.exe update vibeac97.inf "PCI\VEN_8086&DEV_2415"` and `devcon.exe update vibevbe.inf "PCI\VEN_1234&DEV_1111"`.
6. Reboot the guest, verify both devices bind cleanly with no Code 10 / Code 28 / Code 39 errors, and re-bake the `.vds` snapshot.
