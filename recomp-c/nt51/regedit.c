/*
 * NT 5.1 (Windows XP SP1) regedit.exe standalone wasm32 C compilation unit.
 *
 * Source tree:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/
 *
 * Compiled C sources (all 15 .c files listed in regedit/sources):
 *   regbined.c, regcdhk.c, regdebug.c, regdwded.c, regedit.c,
 *   regfile.c, regfind.c, regkey.c, regmain.c, regmisc.c,
 *   regnet.c, regporte.c, regprint.c, regstred.c, regvalue.c
 *
 * Fix applied via include guard before regedit.c/regfile.c/regmain.c/regporte.c:
 *   regfile.h:25 declares `VOID RegEdit_OnCommandUnloadHive(hWnd);` without
 *   the HWND parameter type. Pre-defining _INC_REGFILE supplies the exact
 *   regfile.h declarations with `HWND hWnd` so the verbatim NT 5.1 .c files
 *   compile unmodified under clang-19 --target=wasm32-unknown-unknown.
 *
 * Excluded files (not part of this C-only compilation unit):
 *   - C++ sources requiring ulib/ACLUI/ObjPicker C++ headers:
 *     regsec.cpp, regobjpkr.cpp, regdata.cxx, regsys.cxx, regresls.cxx,
 *     regfdesc.cxx, regdesc.cxx, regiodsc.cxx, regiodls.cxx, regioreq.cxx,
 *     regprintres.cpp
 *   - Unreferenced file not in regedit/sources (requires wintools.h):
 *     regresed.c
 *
 * Build command (from repository root):
 *   clang-19 --target=wasm32-unknown-unknown -fms-extensions -fms-compatibility \
 *     -fshort-wchar -fcommon -Os -nostdinc \
 *     -isystem "$(clang-19 -print-resource-dir)/include" -fno-builtin \
 *     -D_X86_ -D_M_IX86 -D_MSC_VER=1300 -D_WIN32 -DWIN32 -DNT -DWINNT \
 *     -D_WIN32_WINNT=0x0501 -DWINVER=0x0501 -DUNICODE -D_UNICODE -Wno-everything \
 *     -include tooling/nt51-wasm/sdk_preinc.h \
 *     -I tooling/nt51-wasm/out/sdk_overlay \
 *     -I /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit \
 *     -I /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/inc \
 *     -I /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/wintools/clb \
 *     -I /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/ulib/inc \
 *     -I /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/wintools/lib \
 *     -I /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc \
 *     -I /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/crt \
 *     -I /home/dev/src/NT5.1/Source/XPSP1/NT/public/internal/shell/inc \
 *     -I /home/dev/src/NT5.1/Source/XPSP1/NT/public/internal/base/inc \
 *     -I /home/dev/src/NT5.1/Source/XPSP1/NT/public/internal/windows/inc \
 *     -I /home/dev/src/NT5.1/Source/XPSP1/NT/shell/inc \
 *     -c recomp-c/nt51/regedit.c -o /tmp/regedit_unity.o
 *
 * Link command:
 *   rust-lld -flavor wasm --no-entry --export-all --allow-undefined \
 *     -o public/vibedos-wasm/nt51-regedit.wasm \
 *     /tmp/regedit_unity.o tooling/nt51-wasm/out/obj/nt51_wasm_asm.o
 */

#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/pch.h"

#ifndef _INC_REGFILE
#define _INC_REGFILE

HWND g_hRegProgressWnd;

VOID RegEdit_ImportRegFile(HWND hWnd, BOOL fSilentMode, LPTSTR lpFileName, HTREEITEM hComputerItem);
BOOL RegEdit_SetPrivilege(LPCTSTR lpszPrivilege, BOOL bEnablePrivilege);
VOID RegEdit_OnCommandLoadHive(HWND hWnd);
VOID RegEdit_OnCommandUnloadHive(HWND hWnd);

VOID
PASCAL
RegEdit_OnDropFiles(
    HWND hWnd,
    HDROP hDrop
    );

VOID
PASCAL
RegEdit_OnCommandImportRegFile(
    HWND hWnd
    );

VOID
PASCAL
RegEdit_ExportRegFile(
    HWND hWnd,
    BOOL fSilentMode,
    LPTSTR lpFileName,
    LPTSTR lpSelectedPath
    );

VOID
PASCAL
RegEdit_OnCommandExportRegFile(
    HWND hWnd
    );

void RegEdit_ImportToConnectedComputer(HWND hWnd, PTSTR pszFileName);
INT_PTR RegConnectedComputerDlgProc(HWND hWnd, UINT uMessage, WPARAM wParam, LPARAM lParam);
void RegImport_OnCommandOk(HWND hWnd, PTSTR pszFileName);
INT_PTR RegImport_OnInitDialog(HWND hWnd);
BOOL RegEdit_GetFileName(HWND hWnd, UINT uTitleStringID, UINT uFilterStringID,
    UINT uDefExtStringID, LPTSTR lpFileName, DWORD cchFileName, BOOL fOpen);

#endif /* _INC_REGFILE */

#ifndef NT51_REGEDIT_PER_FILE
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regbined.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regcdhk.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regdebug.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regdwded.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regedit.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regfile.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regfind.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regkey.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regmain.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regmisc.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regnet.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regporte.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regprint.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regstred.c"
#include "/home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedit/regvalue.c"
#endif
