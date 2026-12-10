#!/usr/bin/env node
// Build per-OS Windows and DOS software catalogs, PE/NE/MZ version metadata,
// authentic C:\ filesystem trees, per-OS solid registry-hive Brotli packs
// (<os>/packs/registry-hives.vpack.br), and cross-version solid per-program
// Brotli packs (programs/<program>.vpack.br) directly on `edge` over SSH.
//
// Usage:
//   node tooling/build-windows-catalogs.mjs [--host edge] [--out /srv/static/pages.eli.gift/vibedos/catalogs] [--os winxp,win10] [--verify]

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const args = process.argv.slice(2);
function getArg(flag, fallback) {
	const idx = args.indexOf(flag);
	return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const HOST = getArg('--host', 'edge');
const OUT_DIR = getArg('--out', '/srv/static/pages.eli.gift/vibedos/catalogs');
const BASE_URL = getArg('--base-url', 'https://pages.eli.gift/vibedos/catalogs');
const IMG_ROOT = getArg('--img-root', '/srv/static/pages.eli.gift/vibedos');
const OS_FILTER = getArg('--os', '');
const DO_VERIFY = args.includes('--verify');
const LOCAL_LIBWIM = '/usr/lib/x86_64-linux-gnu/libwim.so.15';

const PYTHON_EXTRACTOR = String.raw`#!/usr/bin/env python3
import base64
import concurrent.futures
import ctypes
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import time
from datetime import datetime, timezone

IMG_ROOT = sys.argv[1]
OUT_DIR = sys.argv[2]
BASE_URL = sys.argv[3].rstrip("/")
OS_FILTER = set(x.strip() for x in sys.argv[4].split(",") if x.strip()) if len(sys.argv) > 4 and sys.argv[4] else None

# Load libbrotlienc for fast native Brotli compression (lgwin=24 = 16 MiB window for cross-version solid packs).
_brotli = ctypes.CDLL("libbrotlienc.so.1")
_brotli.BrotliEncoderMaxCompressedSize.argtypes = [ctypes.c_size_t]
_brotli.BrotliEncoderMaxCompressedSize.restype = ctypes.c_size_t
_brotli.BrotliEncoderCompress.argtypes = [
    ctypes.c_int, ctypes.c_int, ctypes.c_int,
    ctypes.c_size_t, ctypes.c_void_p,
    ctypes.POINTER(ctypes.c_size_t), ctypes.c_void_p,
]
_brotli.BrotliEncoderCompress.restype = ctypes.c_int

def brotli_compress(data: bytes, quality: int = 9, lgwin: int = 24) -> bytes:
    if not data:
        data = b""
    max_sz = _brotli.BrotliEncoderMaxCompressedSize(len(data))
    if max_sz < 64:
        max_sz = 64
    out = ctypes.create_string_buffer(max_sz)
    out_sz = ctypes.c_size_t(max_sz)
    ok = _brotli.BrotliEncoderCompress(quality, lgwin, 0, len(data), data, ctypes.byref(out_sz), out)
    if ok != 1:
        raise RuntimeError("BrotliEncoderCompress failed")
    return out.raw[:out_sz.value]

# Optional libwim for NTFS CompactOS (WOF) decompression.
_libwim = None
for cand in ("/tmp/libwim.so.15", "/usr/lib/x86_64-linux-gnu/libwim.so.15", "libwim.so.15"):
    try:
        _libwim = ctypes.CDLL(cand)
        _libwim.wimlib_create_decompressor.argtypes = [ctypes.c_int, ctypes.c_size_t, ctypes.POINTER(ctypes.c_void_p)]
        _libwim.wimlib_create_decompressor.restype = ctypes.c_int
        _libwim.wimlib_decompress.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p]
        _libwim.wimlib_decompress.restype = ctypes.c_int
        _libwim.wimlib_free_decompressor.argtypes = [ctypes.c_void_p]
        break
    except OSError:
        _libwim = None

WOF_ALGO_MAP = {
    0: (1, 4096),   # XPRESS4K
    1: (2, 32768),  # LZX
    2: (1, 8192),   # XPRESS8K
    3: (1, 16384),  # XPRESS16K
}

def decompress_wof(wof_data: bytes, rp_data: bytes, uncomp_size: int) -> bytes:
    if _libwim is None:
        raise RuntimeError("libwim.so.15 not loaded for WOF decompression")
    if uncomp_size == 0:
        return b""
    algo = struct.unpack_from("<I", rp_data, 20)[0] if len(rp_data) >= 24 else 0
    ctype, chunk_size = WOF_ALGO_MAP.get(algo, (1, 4096))
    decomp = ctypes.c_void_p()
    rc = _libwim.wimlib_create_decompressor(ctype, chunk_size, ctypes.byref(decomp))
    if rc != 0:
        raise RuntimeError(f"wimlib_create_decompressor failed: {rc}")
    try:
        nchunks = (uncomp_size + chunk_size - 1) // chunk_size
        if nchunks == 1:
            offsets = [0, len(wof_data)]
            base = 0
        else:
            is64 = uncomp_size >= (1 << 32)
            entry_sz = 8 if is64 else 4
            fmt = f"<{nchunks - 1}{'Q' if is64 else 'I'}"
            table_size = (nchunks - 1) * entry_sz
            ends = list(struct.unpack_from(fmt, wof_data, 0))
            offsets = [0] + ends + [len(wof_data) - table_size]
            base = table_size
        out_buf = bytearray()
        cbuf = ctypes.create_string_buffer(chunk_size)
        for i in range(nchunks):
            c_start = base + offsets[i]
            c_end = base + offsets[i + 1]
            c_len = c_end - c_start
            u_len = min(chunk_size, uncomp_size - i * chunk_size)
            if c_len == u_len:
                out_buf.extend(wof_data[c_start:c_end])
            else:
                rc = _libwim.wimlib_decompress(wof_data[c_start:c_end], c_len, cbuf, u_len, decomp)
                if rc != 0:
                    raise RuntimeError(f"wimlib_decompress chunk {i} failed: {rc}")
                out_buf.extend(cbuf.raw[:u_len])
        return bytes(out_buf)
    finally:
        _libwim.wimlib_free_decompressor(decomp)

# Ordered chronologically so consecutive versions of each program sit adjacent in solid Brotli packs.
EDITIONS = [
    {"id": "msdos",    "osName": "MS-DOS 6.22",       "family": "dos",   "arch": "dos16", "image": "images/msdos.img",            "offset": 63,     "defaultBuild": "6.22"},
    {"id": "drdos9",   "osName": "DR-DOS 9",          "family": "dos",   "arch": "dos16", "image": "images/drdos9_boot16_en.img", "offset": 2048,   "defaultBuild": "9.0"},
    {"id": "win2",     "osName": "Windows 2.0",       "family": "win16", "arch": "win16", "image": "images/windows2.img",         "offset": 63,     "defaultBuild": "2.03"},
    {"id": "win30",    "osName": "Windows 3.0",       "family": "win16", "arch": "win16", "image": "images/windows30.img",        "offset": 63,     "defaultBuild": "3.0"},
    {"id": "win31",    "osName": "Windows 3.1",       "family": "win16", "arch": "win16", "image": "images/win31.img",            "offset": 63,     "defaultBuild": "3.1.103"},
    {"id": "winnt31",  "osName": "Windows NT 3.1",    "family": "nt",    "arch": "x86",   "image": "images/winnt31.img",          "offset": 63,     "defaultBuild": "528"},
    {"id": "winnt351", "osName": "Windows NT 3.51",   "family": "nt",    "arch": "x86",   "image": "images/winnt351.img",         "offset": 63,     "defaultBuild": "1057"},
    {"id": "win95",    "osName": "Windows 95",        "family": "win9x", "arch": "x86",   "image": "images/win95.img",            "offset": 63,     "defaultBuild": "950"},
    {"id": "win98",    "osName": "Windows 98",        "family": "win9x", "arch": "x86",   "image": "images/win98.img",            "offset": 63,     "defaultBuild": "1998"},
    {"id": "winme",    "osName": "Windows ME",        "family": "win9x", "arch": "x86",   "image": "images/winme.img",            "offset": 63,     "defaultBuild": "3000"},
    {"id": "winnt4",   "osName": "Windows NT 4.0",    "family": "nt",    "arch": "x86",   "image": "images/winnt4.img",           "offset": 63,     "defaultBuild": "1381"},
    {"id": "win2k",    "osName": "Windows 2000",      "family": "nt",    "arch": "x86",   "image": "images/win2k.img",            "offset": 63,     "defaultBuild": "2195"},
    {"id": "winxp",    "osName": "Windows XP",        "family": "nt",    "arch": "x86",   "image": "images/xp.img",               "offset": 63,     "defaultBuild": "2600"},
    {"id": "win7",     "osName": "Windows 7",         "family": "nt",    "arch": "x86",   "image": "tiny7-x86.img",               "offset": 206848, "defaultBuild": "7601"},
    {"id": "win81",    "osName": "Windows 8.1",       "family": "nt",    "arch": "x86",   "image": "tiny81-x86.img",              "offset": 2048,   "defaultBuild": "9600"},
    {"id": "win10",    "osName": "Windows 10",        "family": "nt",    "arch": "x86",   "image": "tiny10-x86.img",              "offset": 2048,   "defaultBuild": "19044"},
    {"id": "win11",    "osName": "Windows 11",        "family": "nt",    "arch": "x64",   "image": "tiny11-x64.img",              "offset": 2048,   "defaultBuild": "22621"},
]

SHELL_APPS = {
    "explorer.exe", "progman.exe", "winfile.exe", "command.com", "taskman.exe",
    "win.com", "msdos.exe", "dosshell.exe",
}
ACCESSORY_APPS = {
    "notepad.exe", "calc.exe", "mspaint.exe", "pbrush.exe", "wordpad.exe", "write.exe",
    "charmap.exe", "osk.exe", "clipbrd.exe", "sndvol32.exe", "sndvol.exe", "cmd.exe",
    "mplayer.exe", "mplay32.exe", "wmplayer.exe", "cdplayer.exe", "soundrec.exe",
    "sndrec32.exe", "edit.com", "qbasic.exe", "cardfile.exe", "calendar.exe",
    "clock.exe", "terminal.exe", "hypertrm.exe", "snippingtool.exe", "stikynot.exe",
    "magnify.exe", "narrator.exe", "packager.exe", "eudcedit.exe", "fontview.exe",
}
GAME_APPS = {
    "sol.exe", "winmine.exe", "freecell.exe", "mshearts.exe", "spider.exe",
    "pinball.exe", "reversi.exe", "chess.exe", "minesweeper.exe", "solitaire.exe",
    "mahjong.exe", "purbleplace.exe", "bckgzm.exe", "chkrzm.exe", "hrtzzm.exe",
    "rvsezm.exe", "shvlzm.exe",
}
SYS_TOOL_APPS = {
    "regedit.exe", "regedt32.exe", "taskmgr.exe", "dxdiag.exe", "winver.exe",
    "control.exe", "msinfo32.exe", "msconfig.exe", "sysedit.exe", "defrag.exe",
    "chkdsk.exe", "format.com", "debug.exe", "debug.com", "mem.exe", "scandisk.exe",
    "perfmon.exe", "eventvwr.exe", "mmc.exe", "services.exe", "net.exe", "ping.exe",
    "ipconfig.exe", "tracert.exe", "nslookup.exe", "ftp.exe", "telnet.exe",
    "powershell.exe", "cleanmgr.exe", "sysdm.cpl", "desk.cpl",
    "timedate.cpl", "main.cpl", "appwiz.cpl", "ncpa.cpl",
}
BROWSER_APPS = {
    "iexplore.exe", "msedge.exe", "microsoftedge.exe", "chrome.exe", "firefox.exe",
}
CORE_SYSTEM_DLLS = {
    "ntdll.dll", "kernel32.dll", "kernelbase.dll", "user32.dll", "gdi32.dll",
    "advapi32.dll", "comctl32.dll", "comdlg32.dll", "msvcrt.dll", "shlwapi.dll",
    "version.dll", "winmm.dll", "ws2_32.dll", "wsock32.dll", "lz32.dll",
    "crtdll.dll", "commdlg.dll", "shell.dll", "krnl386.exe", "user.exe", "gdi.exe",
}

PACKED_APP_NAMES = SHELL_APPS | ACCESSORY_APPS | GAME_APPS | SYS_TOOL_APPS | BROWSER_APPS | CORE_SYSTEM_DLLS

MATRIX_APPS = [
    "explorer.exe", "progman.exe", "winfile.exe", "command.com", "cmd.exe",
    "notepad.exe", "calc.exe", "mspaint.exe", "pbrush.exe", "wordpad.exe", "write.exe",
    "charmap.exe", "osk.exe", "clipbrd.exe", "sndvol32.exe", "sndvol.exe",
    "regedit.exe", "taskmgr.exe", "winver.exe", "dxdiag.exe", "control.exe",
    "sol.exe", "winmine.exe", "freecell.exe", "mshearts.exe", "spider.exe", "pinball.exe",
    "iexplore.exe", "msinfo32.exe", "msconfig.exe", "powershell.exe",
]

def classify_app(fname_lower: str, path_lower: str, ext: str) -> str:
    if fname_lower in SHELL_APPS:
        return "shell"
    if fname_lower in ACCESSORY_APPS:
        return "accessory"
    if fname_lower in GAME_APPS:
        return "game"
    if fname_lower in SYS_TOOL_APPS:
        return "system-tool"
    if fname_lower in BROWSER_APPS:
        return "browser"
    if "windowsapps/" in path_lower or "systemapps/" in path_lower:
        return "uwp"
    if ext == ".dll":
        return "dll"
    return "system"

def package_for_category(cat: str) -> str:
    if cat == "shell":
        return "shell"
    if cat == "accessory":
        return "accessories"
    if cat == "game":
        return "games"
    if cat == "system-tool":
        return "system-tools"
    return "system-files"

def program_key_for_filename(fname_lower: str) -> str:
    stem, ext = os.path.splitext(fname_lower)
    # Disambiguate .dll vs .exe/.com/.cpl only if needed (e.g. shell.dll -> shell-dll, user.exe -> user-win16)
    if ext == ".dll":
        return f"{stem}-dll"
    if ext == ".cpl":
        return f"{stem}-cpl"
    return re.sub(r"[^a-z0-9_-]+", "-", stem).strip("-") or "program"

# ============================================================
# PE / NE / MZ Binary Header & VS_VERSION_INFO Parser
# ============================================================
MACHINE_NAMES = {
    0x014C: ("x86", "x86"), 0x8664: ("x64", "x64"), 0x01C0: ("arm", "arm"),
    0x01C4: ("armnt", "arm"), 0xAA64: ("arm64", "arm64"), 0x0200: ("ia64", "ia64"),
}
SUBSYSTEM_NAMES = {
    0: "unknown", 1: "native", 2: "windows_gui", 3: "windows_cui",
    5: "os2_cui", 7: "posix_cui", 9: "windows_ce_gui", 10: "efi_app",
    14: "xbox", 16: "windows_boot_app",
}
VERSION_KEYS = [
    "FileVersion", "ProductVersion", "FileDescription", "ProductName",
    "CompanyName", "OriginalFilename", "InternalName",
]
VERSION_KEY_MAP = {
    "FileVersion": "fileVersion", "ProductVersion": "productVersion",
    "FileDescription": "fileDescription", "ProductName": "productName",
    "CompanyName": "companyName", "OriginalFilename": "originalFilename",
    "InternalName": "internalName",
}

def rva_to_offset(rva: int, sections: list) -> int:
    for vaddr, vsize, raw_ptr, raw_sz in sections:
        span = max(vsize, raw_sz)
        if vaddr <= rva < vaddr + span:
            return raw_ptr + (rva - vaddr)
    return -1

def read_cstr(data: bytes, off: int, limit: int = 256) -> str:
    if off < 0 or off >= len(data):
        return ""
    end = data.find(b"\x00", off, min(len(data), off + limit))
    if end < 0:
        end = min(len(data), off + limit)
    return data[off:end].decode("ascii", errors="ignore").strip()

def parse_vs_version_info_unicode(blob: bytes) -> dict:
    res = {}
    sig_pos = blob.find(b"\xbd\x04\xef\xfe")
    if sig_pos >= 0 and sig_pos + 52 <= len(blob):
        _, _, fv_ms, fv_ls, pv_ms, pv_ls = struct.unpack_from("<6I", blob, sig_pos)
        fv = f"{fv_ms >> 16}.{fv_ms & 0xffff}.{fv_ls >> 16}.{fv_ls & 0xffff}"
        pv = f"{pv_ms >> 16}.{pv_ms & 0xffff}.{pv_ls >> 16}.{pv_ls & 0xffff}"
        if fv != "0.0.0.0":
            res["fileVersion"] = fv
        if pv != "0.0.0.0":
            res["productVersion"] = pv
    for key in VERSION_KEYS:
        pat = key.encode("utf-16le") + b"\x00\x00"
        idx = blob.find(pat)
        if idx < 0:
            continue
        val_len_chars = 0
        if idx >= 6:
            w_len, w_val_len, w_type = struct.unpack_from("<HHH", blob, idx - 6)
            if w_type == 1 and 0 < w_val_len < 512 and w_len < 2048:
                val_len_chars = w_val_len
        val_off = idx + len(pat)
        if val_off % 4 != 0:
            val_off += 4 - (val_off % 4)
        while val_off + 2 <= len(blob) and blob[val_off:val_off + 2] == b"\x00\x00" and val_off < idx + len(pat) + 8:
            val_off += 2
        if val_off >= len(blob):
            continue
        if val_len_chars > 0:
            raw_val = blob[val_off:val_off + val_len_chars * 2]
        else:
            end = val_off
            while end + 2 <= len(blob) and end - val_off < 512:
                if blob[end:end + 2] == b"\x00\x00":
                    break
                end += 2
            raw_val = blob[val_off:end]
        try:
            text = raw_val.decode("utf-16le", errors="ignore").split("\x00", 1)[0].strip()
        except Exception:
            text = ""
        if text and all(ord(c) >= 32 or c in "\t" for c in text):
            res[VERSION_KEY_MAP[key]] = text
    return res

def parse_vs_version_info_ansi(blob: bytes) -> dict:
    res = {}
    sig_pos = blob.find(b"\xbd\x04\xef\xfe")
    if sig_pos >= 0 and sig_pos + 52 <= len(blob):
        _, _, fv_ms, fv_ls, pv_ms, pv_ls = struct.unpack_from("<6I", blob, sig_pos)
        fv = f"{fv_ms >> 16}.{fv_ms & 0xffff}.{fv_ls >> 16}.{fv_ls & 0xffff}"
        pv = f"{pv_ms >> 16}.{pv_ms & 0xffff}.{pv_ls >> 16}.{pv_ls & 0xffff}"
        if fv != "0.0.0.0":
            res["fileVersion"] = fv
        if pv != "0.0.0.0":
            res["productVersion"] = pv
    for key in VERSION_KEYS:
        pat = key.encode("ascii") + b"\x00"
        idx = blob.find(pat)
        if idx < 0:
            continue
        val_off = idx + len(pat)
        while val_off < len(blob) and blob[val_off] == 0 and val_off < idx + len(pat) + 4:
            val_off += 1
        val = read_cstr(blob, val_off, 256)
        if val and all(32 <= ord(c) < 127 for c in val):
            res[VERSION_KEY_MAP[key]] = val
    return res

def extract_pe_version_and_icon(data: bytes, rsrc_rva: int, rsrc_sz: int, sections: list) -> tuple:
    rsrc_base = rva_to_offset(rsrc_rva, sections)
    if rsrc_base < 0 or rsrc_base + 16 > len(data):
        return {}, False, None

    def read_data_entry(rel_off: int, max_len: int = 65536):
        de_off = rsrc_base + rel_off
        if de_off + 16 <= len(data):
            d_rva, d_sz = struct.unpack_from("<II", data, de_off)
            file_off = rva_to_offset(d_rva, sections)
            if file_off >= 0 and d_sz > 0 and file_off + d_sz <= len(data):
                return data[file_off:file_off + min(d_sz, max_len)]
        return None

    def first_leaf_in_dir(dir_off: int, depth: int, max_len: int = 65536):
        if dir_off < 0 or dir_off + 16 > len(data):
            return None
        n_named, n_id = struct.unpack_from("<HH", data, dir_off + 12)
        total = min(n_named + n_id, 256)
        for i in range(total):
            e_off = dir_off + 16 + i * 8
            if e_off + 8 > len(data):
                break
            _, val = struct.unpack_from("<II", data, e_off)
            if val & 0x80000000:
                if depth < 3:
                    res = first_leaf_in_dir(rsrc_base + (val & 0x7FFFFFFF), depth + 1, max_len)
                    if res is not None:
                        return res
            else:
                res = read_data_entry(val & 0x7FFFFFFF, max_len)
                if res is not None:
                    return res
        return None

    def map_id_leaves(dir_off: int) -> dict:
        out = {}
        if dir_off < 0 or dir_off + 16 > len(data):
            return out
        n_named, n_id = struct.unpack_from("<HH", data, dir_off + 12)
        total = min(n_named + n_id, 512)
        for i in range(total):
            e_off = dir_off + 16 + i * 8
            if e_off + 8 > len(data):
                break
            nid, val = struct.unpack_from("<II", data, e_off)
            if nid & 0x80000000:
                continue
            if val & 0x80000000:
                blob = first_leaf_in_dir(rsrc_base + (val & 0x7FFFFFFF), 2, 131072)
            else:
                blob = read_data_entry(val & 0x7FFFFFFF, 131072)
            if blob:
                out[nid] = blob
        return out

    ver_dir = grp_icon_dir = icon_dir = -1
    n_named, n_id = struct.unpack_from("<HH", data, rsrc_base + 12)
    total = min(n_named + n_id, 256)
    for i in range(total):
        e_off = rsrc_base + 16 + i * 8
        if e_off + 8 > len(data):
            break
        nid, val = struct.unpack_from("<II", data, e_off)
        if not (val & 0x80000000):
            continue
        sub = rsrc_base + (val & 0x7FFFFFFF)
        if nid == 16:
            ver_dir = sub
        elif nid == 14:
            grp_icon_dir = sub
        elif nid == 3:
            icon_dir = sub

    ver_info = {}
    if ver_dir >= 0:
        vblob = first_leaf_in_dir(ver_dir, 1, 65536)
        if vblob:
            if b"V\x00S\x00_\x00V\x00E\x00R\x00S\x00I\x00O\x00N\x00" in vblob:
                ver_info = parse_vs_version_info_unicode(vblob)
            else:
                ver_info = parse_vs_version_info_ansi(vblob)

    has_icon = (grp_icon_dir >= 0) or (icon_dir >= 0)
    ico_bytes = None
    if grp_icon_dir >= 0 and icon_dir >= 0:
        gblob = first_leaf_in_dir(grp_icon_dir, 1, 4096)
        if gblob and len(gblob) >= 6:
            _, itype, icount = struct.unpack_from("<HHH", gblob, 0)
            if itype == 1 and 0 < icount <= 64:
                icons_by_id = map_id_leaves(icon_dir)
                best = None
                best_score = -1
                for idx in range(icount):
                    off = 6 + idx * 14
                    if off + 14 > len(gblob):
                        break
                    bw, bh, bcc, _, planes, bpp, bsz, icon_id = struct.unpack_from("<BBBBHHIH", gblob, off)
                    img = icons_by_id.get(icon_id)
                    if not img or len(img) > 65536:
                        continue
                    w = 256 if bw == 0 else bw
                    # Prefer 32x32 or 48x48 high-color icons, compact size
                    if w == 32:
                        sc = 1000 + bpp
                    elif w == 48:
                        sc = 900 + bpp
                    elif w == 16:
                        sc = 700 + bpp
                    elif w <= 64:
                        sc = 600 + bpp
                    else:
                        sc = 300 + bpp
                    if sc > best_score:
                        best_score = sc
                        best = (bw, bh, bcc, planes, bpp, img)
                if best is not None:
                    bw, bh, bcc, planes, bpp, img = best
                    ico_bytes = (
                        struct.pack("<HHH", 0, 1, 1)
                        + struct.pack("<BBBBHHII", bw, bh, bcc, 0, planes, bpp, len(img), 22)
                        + img
                    )
    return ver_info, has_icon, ico_bytes

def parse_ne_executable(data: bytes, ne_off: int) -> dict:
    info = {
        "machine": "ne16", "arch": "win16", "subsystem": "win16",
        "osVersion": "3.1", "imageBase": None, "timestamp": None,
        "imports": [], "versionInfo": {}, "hasIcon": False, "iconBytes": None,
    }
    if ne_off + 64 > len(data):
        return info
    try:
        rsrc_tbl_off = struct.unpack_from("<H", data, ne_off + 0x24)[0]
        res_name_off = struct.unpack_from("<H", data, ne_off + 0x26)[0]
        mod_ref_off = struct.unpack_from("<H", data, ne_off + 0x28)[0]
        imp_name_off = struct.unpack_from("<H", data, ne_off + 0x2A)[0]
        mod_ref_cnt = struct.unpack_from("<H", data, ne_off + 0x1E)[0]
        exp_ver_minor = data[ne_off + 0x3E]
        exp_ver_major = data[ne_off + 0x3F]
        if exp_ver_major > 0:
            info["osVersion"] = f"{exp_ver_major}.{exp_ver_minor}"
        imports = []
        base_imp = ne_off + imp_name_off
        base_mod = ne_off + mod_ref_off
        for i in range(min(mod_ref_cnt, 64)):
            if base_mod + i * 2 + 2 > len(data):
                break
            name_rel = struct.unpack_from("<H", data, base_mod + i * 2)[0]
            pos = base_imp + name_rel
            if pos < len(data):
                nlen = data[pos]
                if nlen > 0 and pos + 1 + nlen <= len(data):
                    mname = data[pos + 1:pos + 1 + nlen].decode("ascii", errors="ignore").strip()
                    if mname and mname not in imports:
                        imports.append(mname)
        info["imports"] = imports
        rn_pos = ne_off + res_name_off
        if rn_pos < len(data):
            nlen = data[rn_pos]
            if nlen > 0 and rn_pos + 1 + nlen <= len(data):
                mod_name = data[rn_pos + 1:rn_pos + 1 + nlen].decode("ascii", errors="ignore").strip()
                if mod_name:
                    info["versionInfo"]["internalName"] = mod_name
        rt_pos = ne_off + rsrc_tbl_off
        if rsrc_tbl_off > 0 and rt_pos + 2 <= len(data):
            align_shift = struct.unpack_from("<H", data, rt_pos)[0]
            pos = rt_pos + 2
            ne_grp_icon = None
            ne_icons = {}
            while pos + 8 <= len(data):
                rtype, rcount = struct.unpack_from("<HH", data, pos)
                if rtype == 0:
                    break
                pos += 8
                for ri in range(rcount):
                    if pos + 12 > len(data):
                        break
                    roff, rlen, _, rid = struct.unpack_from("<HHHH", data, pos)
                    pos += 12
                    file_off = roff << align_shift
                    byte_len = rlen << align_shift
                    if file_off >= len(data) or byte_len <= 0:
                        continue
                    if rtype == 0x8010 and ri == 0:
                        vblob = data[file_off:file_off + min(byte_len, 32768)]
                        info["versionInfo"].update(parse_vs_version_info_ansi(vblob))
                    elif rtype == 0x800E and ne_grp_icon is None:
                        ne_grp_icon = data[file_off:file_off + min(byte_len, 4096)]
                    elif rtype == 0x8003:
                        ne_icons[rid & 0x7FFF] = data[file_off:file_off + min(byte_len, 65536)]
            if ne_grp_icon or ne_icons:
                info["hasIcon"] = True
            if ne_grp_icon and ne_icons and len(ne_grp_icon) >= 6:
                _, itype, icount = struct.unpack_from("<HHH", ne_grp_icon, 0)
                if itype == 1 and 0 < icount <= 32:
                    for idx in range(icount):
                        off = 6 + idx * 14
                        if off + 14 > len(ne_grp_icon):
                            break
                        bw, bh, bcc, _, planes, bpp, _, icon_id = struct.unpack_from("<BBBBHHIH", ne_grp_icon, off)
                        img = ne_icons.get(icon_id)
                        if img:
                            info["iconBytes"] = (
                                struct.pack("<HHH", 0, 1, 1)
                                + struct.pack("<BBBBHHII", bw, bh, bcc, 0, planes, bpp, len(img), 22)
                                + img
                            )
                            break
    except Exception:
        pass
    return info

def parse_binary_headers(data: bytes, fname_lower: str) -> dict:
    if len(data) >= 2 and data[:2] == b"MZ":
        if len(data) >= 0x40:
            lfanew = struct.unpack_from("<I", data, 0x3C)[0]
            if 0 < lfanew < len(data) - 4:
                sig = data[lfanew:lfanew + 4]
                if sig == b"PE\x00\x00" and lfanew + 24 <= len(data):
                    machine_id, num_sec, timestamp, _, _, opt_sz, _ = struct.unpack_from("<HHIIIHH", data, lfanew + 4)
                    machine_str, arch_str = MACHINE_NAMES.get(machine_id, (f"0x{machine_id:04x}", "unknown"))
                    opt_off = lfanew + 24
                    magic = struct.unpack_from("<H", data, opt_off)[0] if opt_off + 2 <= len(data) else 0
                    is_pe64 = (magic == 0x020B)
                    os_ver = None
                    img_base = None
                    subsys = "unknown"
                    rsrc_rva = rsrc_sz = imp_rva = imp_sz = 0
                    if opt_off + opt_sz <= len(data):
                        if is_pe64 and opt_sz >= 112:
                            img_base = f"0x{struct.unpack_from('<Q', data, opt_off + 24)[0]:016x}"
                            maj_os, min_os = struct.unpack_from("<HH", data, opt_off + 40)
                            os_ver = f"{maj_os}.{min_os}"
                            sub_id = struct.unpack_from("<H", data, opt_off + 68)[0]
                            subsys = SUBSYSTEM_NAMES.get(sub_id, f"0x{sub_id:x}")
                            dd_off = opt_off + 112
                            num_dd = struct.unpack_from("<I", data, opt_off + 108)[0]
                        elif magic == 0x010B and opt_sz >= 96:
                            img_base = f"0x{struct.unpack_from('<I', data, opt_off + 28)[0]:08x}"
                            maj_os, min_os = struct.unpack_from("<HH", data, opt_off + 40)
                            os_ver = f"{maj_os}.{min_os}"
                            sub_id = struct.unpack_from("<H", data, opt_off + 68)[0]
                            subsys = SUBSYSTEM_NAMES.get(sub_id, f"0x{sub_id:x}")
                            dd_off = opt_off + 96
                            num_dd = struct.unpack_from("<I", data, opt_off + 92)[0]
                        else:
                            dd_off = 0
                            num_dd = 0
                        if dd_off and num_dd >= 2 and dd_off + 16 <= len(data):
                            imp_rva, imp_sz = struct.unpack_from("<II", data, dd_off + 8)
                        if dd_off and num_dd >= 3 and dd_off + 24 <= len(data):
                            rsrc_rva, rsrc_sz = struct.unpack_from("<II", data, dd_off + 16)
                    sec_off = opt_off + opt_sz
                    sections = []
                    for i in range(min(num_sec, 96)):
                        s = sec_off + i * 40
                        if s + 40 > len(data):
                            break
                        vsize, vaddr, raw_sz, raw_ptr = struct.unpack_from("<IIII", data, s + 8)
                        sections.append((vaddr, vsize, raw_ptr, raw_sz))
                    imports = []
                    if imp_rva > 0:
                        ioff = rva_to_offset(imp_rva, sections)
                        if ioff >= 0:
                            for i in range(256):
                                d = ioff + i * 20
                                if d + 20 > len(data):
                                    break
                                oft, ts, fc, name_rva, ft = struct.unpack_from("<5I", data, d)
                                if oft == 0 and name_rva == 0 and ft == 0:
                                    break
                                if name_rva:
                                    noff = rva_to_offset(name_rva, sections)
                                    dll = read_cstr(data, noff, 128)
                                    if dll and dll not in imports:
                                        imports.append(dll)
                    ver_info = {}
                    has_icon = False
                    ico_bytes = None
                    if rsrc_rva > 0 and rsrc_sz > 0:
                        ver_info, has_icon, ico_bytes = extract_pe_version_and_icon(data, rsrc_rva, rsrc_sz, sections)
                    return {
                        "machine": machine_str, "arch": arch_str, "subsystem": subsys,
                        "osVersion": os_ver, "imageBase": img_base,
                        "timestamp": timestamp if timestamp else None,
                        "imports": imports, "versionInfo": ver_info,
                        "hasIcon": has_icon, "iconBytes": ico_bytes,
                    }
                elif sig[:2] == b"NE":
                    return parse_ne_executable(data, lfanew)
        return {
            "machine": "mz16", "arch": "dos16", "subsystem": "dos",
            "osVersion": None, "imageBase": None, "timestamp": None,
            "imports": [], "versionInfo": {}, "hasIcon": False, "iconBytes": None,
        }
    if fname_lower.endswith(".com"):
        return {
            "machine": "com16", "arch": "dos16", "subsystem": "dos",
            "osVersion": None, "imageBase": None, "timestamp": None,
            "imports": [], "versionInfo": {}, "hasIcon": False, "iconBytes": None,
        }
    return None

# ============================================================
# Sleuthkit Image Reader (with transparent WOF decompression)
# ============================================================
def parse_fls_mtime(ts_str: str) -> int:
    # e.g. "2008-04-14 00:12:00 (UTC)"
    s = ts_str.strip()
    if not s or s.startswith("0000-00-00"):
        return 0
    s = s.split(" (", 1)[0].strip()
    try:
        dt = datetime.strptime(s, "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
        return int(dt.timestamp())
    except Exception:
        return 0

def fls_list_all(img_path: str, offset: int):
    cmd = ["fls", "-l", "-r", "-p", "-o", str(offset), img_path]
    out = subprocess.check_output(cmd, text=True, errors="replace")
    dirs = []
    files = []
    wof_ads = {}
    for line in out.splitlines():
        parts = line.split("\t")
        if len(parts) < 7:
            continue
        meta = parts[0].strip()
        path = parts[1].strip()
        mtime = parse_fls_mtime(parts[2])
        try:
            size = int(parts[6].strip())
        except ValueError:
            size = 0
        if " * " in meta or path.startswith("$") or "/$" in path or "(Volume Label Entry)" in path:
            continue
        m = re.match(r"^([rdlv-]/[rdlv-])\s+([0-9-]+):$", meta)
        if not m:
            continue
        ftype, ino = m.group(1), m.group(2)
        if ftype.startswith("d/"):
            dirs.append(path)
        elif ftype.startswith("r/"):
            if ":WofCompressedData" in path:
                base_ino = ino.split("-")[0]
                wof_ads[base_ino] = (ino, size)
                continue
            if ":" in path.split("/")[-1]:
                continue
            files.append((ino, path, size, mtime))
    return dirs, files, wof_ads

def read_file_from_img(img_path: str, offset: int, ino: str, size: int, wof_ads: dict) -> bytes:
    base_ino = ino.split("-")[0]
    if base_ino in wof_ads and size > 0:
        ads_ino, _ = wof_ads[base_ino]
        istat_out = subprocess.check_output(["istat", "-o", str(offset), img_path, base_ino], text=True, errors="replace")
        rp_spec = None
        for line in istat_out.splitlines():
            if "$REPARSE_POINT" in line:
                m = re.search(r"\((192-\d+)\)", line)
                if m:
                    rp_spec = f"{base_ino}-{m.group(1)}"
                    break
        wof_data = subprocess.check_output(["icat", "-o", str(offset), img_path, ads_ino])
        rp_data = subprocess.check_output(["icat", "-o", str(offset), img_path, rp_spec]) if rp_spec else b""
        return decompress_wof(wof_data, rp_data, size)
    return subprocess.check_output(["icat", "-o", str(offset), img_path, ino])

def write_json_and_br(path: str, obj) -> tuple:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    raw = json.dumps(obj, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    with open(path, "wb") as f:
        f.write(raw)
    comp = brotli_compress(raw, quality=9, lgwin=24)
    with open(path + ".br", "wb") as f:
        f.write(comp)
    return len(raw), len(comp)

def write_solid_vpack_file(out_path: str, url: str, raw_items: list) -> tuple:
    if not raw_items:
        return None, 0, 0, []
    buf = bytearray()
    offsets = []
    for raw in raw_items:
        offsets.append(len(buf))
        buf.extend(raw)
    uncomp_sz = len(buf)
    comp = brotli_compress(bytes(buf), quality=9, lgwin=24)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(comp)
    return url, uncomp_sz, len(comp), offsets

# ============================================================
# Scan Filters
# ============================================================
SKIP_TREE_PREFIXES = (
    "windows/winsxs/", "windows/servicing/", "windows/installer/",
    "windows/softwaredistribution/", "windows/assembly/", "windows/catroot",
    "system volume information/", "$recycle.bin/", "_restore/",
)

def keep_in_fs_tree(path_lower: str) -> bool:
    for p in SKIP_TREE_PREFIXES:
        if path_lower.startswith(p) or ("/" + p) in path_lower:
            return False
    return True

def should_scan_binary(path_lower: str, fname_lower: str, family: str, size: int) -> bool:
    if size <= 0 or size > 48 * 1024 * 1024:
        return False
    ext = os.path.splitext(fname_lower)[1]
    if ext not in (".exe", ".cpl", ".dll", ".com"):
        return False
    if not keep_in_fs_tree(path_lower):
        return False
    for skip in (
        "/winsxs/", "/driverstore/", "/servicing/", "/installer/",
        "/softwaredistribution/", "/assembly/", "/mui/", "/catroot",
        "/microsoft.net/", "/inf/", "/spool/", "/wbem/", "/oobe/",
        "/migration/", "/diagnostics/", "/globalization/", "/ime/",
        "/resources/", "/speech/", "/downlevel/", "/en-us/",
    ):
        if skip in ("/" + path_lower):
            return False
    if fname_lower in PACKED_APP_NAMES:
        return True
    parts = path_lower.split("/")
    depth = len(parts)
    if family in ("dos", "win16"):
        return depth <= 3
    if ext in (".exe", ".cpl", ".com"):
        top = parts[0]
        if top in ("windows", "winnt", "winnt35", "dos") and depth <= 3:
            return True
        if top in ("program files", "program files (x86)", "win32app") and depth <= 4:
            return True
        if depth == 1:
            return True
        return False
    if ext == ".dll":
        if depth == 2 and parts[0] in ("windows", "winnt", "winnt35"):
            return True
        if depth == 3 and parts[0] in ("windows", "winnt", "winnt35") and parts[1] in ("system", "system32", "syswow64"):
            return True
        return False
    return False

def should_pack_file(path_lower: str, fname_lower: str, size: int) -> bool:
    if size <= 0 or size > 24 * 1024 * 1024:
        return False
    if fname_lower in (SHELL_APPS | ACCESSORY_APPS | GAME_APPS | SYS_TOOL_APPS | BROWSER_APPS):
        return True
    if fname_lower in CORE_SYSTEM_DLLS:
        parts = path_lower.split("/")
        if len(parts) <= 3 and parts[0] in ("windows", "winnt", "winnt35", "dos"):
            return True
    return False

def is_hive_or_config(path_lower: str, fname_lower: str, family: str):
    parts = path_lower.split("/")
    if family == "nt":
        if len(parts) == 4 and parts[0] in ("windows", "winnt", "winnt35") and parts[1] == "system32" and parts[2] == "config":
            if fname_lower in ("system", "software", "default", "sam", "security"):
                return (fname_lower.upper(), "nt-hive")
        if fname_lower == "ntuser.dat" and len(parts) == 3 and parts[0] in ("users", "documents and settings"):
            user_tag = re.sub(r"[^a-z0-9_-]+", "_", parts[1]).strip("_") or "user"
            return (f"NTUSER_{user_tag}", "nt-user-hive")
    elif family == "win9x":
        if len(parts) == 2 and parts[0] == "windows" and fname_lower in ("system.dat", "user.dat", "classes.dat"):
            return (fname_lower.upper(), "win9x-hive")
        if len(parts) == 2 and parts[0] == "windows" and fname_lower in ("win.ini", "system.ini", "control.ini", "progman.ini"):
            return (fname_lower.upper(), "ini-config")
        if len(parts) == 1 and fname_lower in ("autoexec.bat", "config.sys", "msdos.sys"):
            return (fname_lower.upper(), "dos-config")
    else:
        if len(parts) == 1 and fname_lower in ("autoexec.bat", "config.sys"):
            return (fname_lower.upper(), "dos-config")
        if len(parts) <= 2 and fname_lower in ("win.ini", "system.ini", "progman.ini", "control.ini", "winfile.ini"):
            return (fname_lower.upper(), "ini-config")
    return None

# ============================================================
# Phase 1: Scan Each OS Edition (collect raw program versions)
# ============================================================
# program_versions[prog_key] = list of dicts (in chronological order, deduped by sha256):
#   { "sha256", "raw", "size", "osIds", "arch", "fileVersion", "productVersion", "fileDescription", "runnableX86Hle", "category", "sampleName" }
program_versions = {}
program_seen_sha = {}  # (prog_key, sha256) -> dict
icon_blobs = {}        # icon_sha256 -> raw .ico bytes (ordered by first appearance)
icon_order = []        # list of icon_sha256

def scan_edition(ed: dict) -> dict:
    t0 = time.time()
    os_id = ed["id"]
    img_path = os.path.join(IMG_ROOT, ed["image"])
    if not os.path.exists(img_path):
        print(f"[SKIP] {os_id}: missing {img_path}", file=sys.stderr)
        return None
    offset = ed["offset"]
    family = ed["family"]
    os_dir = os.path.join(OUT_DIR, os_id)
    packs_dir = os.path.join(os_dir, "packs")
    if os.path.exists(os_dir):
        shutil.rmtree(os_dir)
    os.makedirs(packs_dir, exist_ok=True)

    dirs, files, wof_ads = fls_list_all(img_path, offset)

    # 1. Authentic C:\ filesystem skeleton (path, size, mtime for zero-disk folder listing)
    fs_dirs = sorted(set(d for d in dirs if keep_in_fs_tree(d.lower())))
    fs_files = sorted(
        ([path, size, mtime] for _, path, size, mtime in files if keep_in_fs_tree(path.lower())),
        key=lambda x: x[0].lower(),
    )
    fs_tree_obj = {
        "osId": os_id, "osName": ed["osName"], "family": family, "arch": ed["arch"],
        "dirCount": len(fs_dirs), "fileCount": len(fs_files),
        "dirs": fs_dirs, "files": fs_files,
    }
    fs_raw_sz, fs_br_sz = write_json_and_br(os.path.join(os_dir, "fs-tree.json"), fs_tree_obj)

    # 2. Identify hives/configs and candidate binaries
    hive_targets = []
    seen_hive_names = set()
    bin_targets = []
    for ino, path, size, mtime in files:
        pl = path.lower()
        fn = pl.rsplit("/", 1)[-1]
        hm = is_hive_or_config(pl, fn, family)
        if hm is not None and size > 0 and size <= 128 * 1024 * 1024:
            hname, hkind = hm
            if hname not in seen_hive_names:
                seen_hive_names.add(hname)
                hive_targets.append((ino, path, size, hname, hkind))
        if should_scan_binary(pl, fn, family, size):
            bin_targets.append((ino, path, size, mtime, fn))

    # 3. Extract registry hives & OS config files into <os>/packs/registry-hives.vpack.br
    hive_targets.sort(key=lambda x: x[3])
    hive_raws = []
    hive_metas = []
    for ino, path, size, hname, hkind in hive_targets:
        try:
            raw = read_file_from_img(img_path, offset, ino, size, wof_ads)
            sha = hashlib.sha256(raw).hexdigest()
            hive_raws.append(raw)
            hive_metas.append({
                "name": hname, "kind": hkind, "path": path,
                "size": len(raw), "sha256": sha, "arch": ed["arch"],
            })
        except Exception as e:
            print(f"[WARN] {os_id} hive {path}: {e}", file=sys.stderr)

    hive_pack_url, hive_uncomp, hive_comp, hive_offsets = write_solid_vpack_file(
        os.path.join(packs_dir, "registry-hives.vpack.br"),
        f"{BASE_URL}/{os_id}/packs/registry-hives.vpack.br",
        hive_raws,
    )
    for meta, off in zip(hive_metas, hive_offsets):
        meta["packOffset"] = off

    # 4. Parallel PE / NE / MZ scan
    def scan_one(item):
        ino, path, size, mtime, fn = item
        try:
            raw = read_file_from_img(img_path, offset, ino, size, wof_ads)
            if not raw:
                return None
            parsed = parse_binary_headers(raw, fn)
            if parsed is None:
                return None
            sha = hashlib.sha256(raw).hexdigest()
            ext = os.path.splitext(fn)[1]
            pl = path.lower()
            cat = classify_app(fn, pl, ext)
            arch = parsed["arch"]
            runnable_hle = (
                arch == "x86"
                and ext == ".exe"
                and parsed["subsystem"] in ("windows_gui", "windows_cui")
            )
            entry = {
                "path": path,
                "name": path.rsplit("/", 1)[-1],
                "size": len(raw),
                "mtime": mtime,
                "sha256": sha,
                "machine": parsed["machine"],
                "arch": arch,
                "subsystem": parsed["subsystem"],
                "osVersion": parsed["osVersion"],
                "imageBase": parsed["imageBase"],
                "timestamp": parsed["timestamp"],
                "imports": parsed["imports"],
                "category": cat,
                "runnableX86Hle": runnable_hle,
                "hasIcon": bool(parsed.get("hasIcon")),
            }
            vi = parsed.get("versionInfo") or {}
            for k in ("fileVersion", "productVersion", "fileDescription", "productName", "companyName", "originalFilename", "internalName"):
                if vi.get(k):
                    entry[k] = vi[k]
            keep_raw = raw if should_pack_file(pl, fn, len(raw)) else None
            # For core EXEs/apps, include real leading 1024-byte PE/NE/MZ header in base64
            # so Explorer/header readers work with zero network fetches.
            if keep_raw is not None and cat != "dll":
                entry["peHeaderBase64"] = base64.b64encode(raw[:1024]).decode("ascii")
            ico_raw = parsed.get("iconBytes")
            return (entry, keep_raw, ico_raw, fn)
        except Exception:
            return None

    scanned = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for res in pool.map(scan_one, bin_targets):
            if res is not None:
                scanned.append(res)
    scanned.sort(key=lambda x: x[0]["path"].lower())

    catalog_entries = []
    packed_count = 0
    for entry, raw, ico_raw, fn in scanned:
        catalog_entries.append(entry)
        if ico_raw:
            isha = hashlib.sha256(ico_raw).hexdigest()
            entry["iconSha256"] = isha
            entry["iconSize"] = len(ico_raw)
            if isha not in icon_blobs:
                icon_blobs[isha] = ico_raw
                icon_order.append(isha)
        if raw is not None:
            packed_count += 1
            pkey = program_key_for_filename(fn)
            entry["_programKey"] = pkey
            ck = (pkey, entry["sha256"])
            if ck not in program_seen_sha:
                rec = {
                    "sha256": entry["sha256"],
                    "raw": raw,
                    "size": len(raw),
                    "osIds": [os_id],
                    "arch": entry["arch"],
                    "fileVersion": entry.get("fileVersion"),
                    "productVersion": entry.get("productVersion"),
                    "fileDescription": entry.get("fileDescription"),
                    "runnableX86Hle": entry["runnableX86Hle"],
                    "category": entry["category"],
                    "sampleName": entry["name"],
                    "iconSha256": entry.get("iconSha256"),
                }
                program_seen_sha[ck] = rec
                program_versions.setdefault(pkey, []).append(rec)
            else:
                rec = program_seen_sha[ck]
                if os_id not in rec["osIds"]:
                    rec["osIds"].append(os_id)

    # Detect exact build number
    build_number = ed["defaultBuild"]
    for probe in ("ntoskrnl.exe", "kernel32.dll", "user32.dll", "explorer.exe", "progman.exe"):
        for e in catalog_entries:
            if e["name"].lower() == probe and e.get("fileVersion"):
                m = re.search(r"(\d+\.\d+\.\d+(?:\.\d+)?)", e["fileVersion"])
                if m:
                    build_number = m.group(1)
                    break
        if build_number != ed["defaultBuild"]:
            break

    dt = time.time() - t0
    hratio = (hive_uncomp / hive_comp) if hive_comp else 1.0
    print(
        f"[SCAN] {os_id:8s} ({ed['osName']:16s}) | build={build_number:16s} | PE={len(catalog_entries):4d} | "
        f"packed={packed_count:3d} | hives={len(hive_metas):2d} ({hive_uncomp/1048576:5.2f}->{hive_comp/1048576:4.2f}MiB {hratio:.1f}x) | {dt:.1f}s",
        flush=True,
    )

    return {
        "ed": ed,
        "buildNumber": build_number,
        "fsDirsCount": len(fs_dirs),
        "fsFilesCount": len(fs_files),
        "fsRawSz": fs_raw_sz,
        "fsBrSz": fs_br_sz,
        "hivePackUrl": hive_pack_url,
        "hiveUncomp": hive_uncomp,
        "hiveComp": hive_comp,
        "hiveMetas": hive_metas,
        "entries": catalog_entries,
    }

def main():
    t_start = time.time()
    os.makedirs(OUT_DIR, exist_ok=True)
    # Remove any legacy blobs/ or programs/ dir so output tree is spotless
    for stale in ("blobs", "programs"):
        sp = os.path.join(OUT_DIR, stale)
        if os.path.exists(sp):
            shutil.rmtree(sp)

    programs_dir = os.path.join(OUT_DIR, "programs")
    os.makedirs(programs_dir, exist_ok=True)

    # Phase 1: scan all editions in chronological order
    scanned_editions = []
    for ed in EDITIONS:
        if OS_FILTER and ed["id"] not in OS_FILTER:
            continue
        res = scan_edition(ed)
        if res is not None:
            scanned_editions.append(res)

    # Phase 2: compress cross-version solid Brotli packs per program in parallel!
    print(f"\n[PACK] Building {len(program_versions)} cross-version solid program packs (lgwin=24, q=9)...", flush=True)
    t_pack = time.time()

    def build_one_program_pack(item):
        pkey, recs = item
        raws = [r["raw"] for r in recs]
        out_path = os.path.join(programs_dir, f"{pkey}.vpack.br")
        url = f"{BASE_URL}/programs/{pkey}.vpack.br"
        pack_url, uncomp_sz, comp_sz, offsets = write_solid_vpack_file(out_path, url, raws)
        ratio = round(uncomp_sz / comp_sz, 2) if comp_sz else 1.0
        versions_meta = []
        offset_map = {}
        for r, off in zip(recs, offsets):
            offset_map[(pkey, r["sha256"])] = (pack_url, off)
            v = {
                "osIds": r["osIds"],
                "sha256": r["sha256"],
                "packOffset": off,
                "size": r["size"],
                "arch": r["arch"],
                "runnableX86Hle": r["runnableX86Hle"],
            }
            if r.get("fileVersion"):
                v["fileVersion"] = r["fileVersion"]
            if r.get("productVersion"):
                v["productVersion"] = r["productVersion"]
            if r.get("fileDescription"):
                v["fileDescription"] = r["fileDescription"]
            versions_meta.append(v)
            # Free raw bytes immediately
            r["raw"] = None
        prog_meta = {
            "id": pkey,
            "name": recs[0]["sampleName"],
            "category": recs[0]["category"],
            "packUrl": pack_url,
            "packUncompressedBytes": uncomp_sz,
            "packCompressedBytes": comp_sz,
            "compressionRatio": ratio,
            "uniqueVersionCount": len(versions_meta),
            "versions": versions_meta,
        }
        return pkey, prog_meta, offset_map

    programs_index = {}
    sha_to_pack_loc = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for pkey, prog_meta, omap in pool.map(build_one_program_pack, sorted(program_versions.items())):
            programs_index[pkey] = prog_meta
            sha_to_pack_loc.update(omap)

    prog_raw_total = sum(p["packUncompressedBytes"] for p in programs_index.values())
    prog_br_total = sum(p["packCompressedBytes"] for p in programs_index.values())
    prog_ratio = (prog_raw_total / prog_br_total) if prog_br_total else 1.0
    print(
        f"[PACK] Done in {time.time() - t_pack:.1f}s: {len(programs_index)} program packs | "
        f"raw={prog_raw_total/1048576:.2f} MiB -> solid .vpack.br={prog_br_total/1048576:.2f} MiB ({prog_ratio:.2f}x)",
        flush=True,
    )

    # Phase 2b: pack all deduplicated .ico icons across all 17 OSes into one solid icons.vpack.br
    icon_raws = [icon_blobs[h] for h in icon_order]
    icons_pack_url, icons_raw_sz, icons_br_sz, icon_offsets = write_solid_vpack_file(
        os.path.join(OUT_DIR, "icons.vpack.br"),
        f"{BASE_URL}/icons.vpack.br",
        icon_raws,
    )
    icon_loc_map = {}  # sha256 -> (offset, size)
    for h, off in zip(icon_order, icon_offsets):
        icon_loc_map[h] = (off, len(icon_blobs[h]))
    icon_blobs.clear()
    icons_ratio = round(icons_raw_sz / icons_br_sz, 2) if icons_br_sz else 1.0
    print(
        f"[ICONS] Packed {len(icon_loc_map)} unique .ico icons | "
        f"raw={icons_raw_sz/1048576:.2f} MiB -> icons.vpack.br={icons_br_sz/1048576:.2f} MiB ({icons_ratio:.2f}x)",
        flush=True,
    )

    # Phase 3: backfill packUrl, packOffset, and iconOffset into each edition's catalog.json and build master index.json
    editions_out = {}
    software_matrix = {app: {} for app in MATRIX_APPS}
    PKG_SPECS = [
        ("shell",        "Shell & Desktop"),
        ("accessories",  "Accessories"),
        ("games",        "Games"),
        ("system-tools", "System Tools"),
        ("system-files", "System Files & Core DLLs"),
    ]

    for se in scanned_editions:
        ed = se["ed"]
        os_id = ed["id"]
        os_dir = os.path.join(OUT_DIR, os_id)
        entries = se["entries"]

        pkg_items = {k: [] for k, _ in PKG_SPECS}
        pkg_total_scanned = {k: 0 for k, _ in PKG_SPECS}

        for e in entries:
            pk = package_for_category(e["category"])
            pkg_total_scanned[pk] += 1
            isha = e.get("iconSha256")
            if isha and isha in icon_loc_map:
                ioff, isz = icon_loc_map[isha]
                e["iconOffset"] = ioff
                e["iconSize"] = isz
            pkey = e.pop("_programKey", None)
            if pkey and (pkey, e["sha256"]) in sha_to_pack_loc:
                pack_url, pack_off = sha_to_pack_loc[(pkey, e["sha256"])]
                e["programId"] = pkey
                e["packUrl"] = pack_url
                e["packOffset"] = pack_off
                f_item = {
                    "name": e["name"],
                    "path": e["path"],
                    "programId": pkey,
                    "packUrl": pack_url,
                    "packOffset": pack_off,
                    "size": e["size"],
                    "mtime": e["mtime"],
                    "sha256": e["sha256"],
                    "arch": e["arch"],
                    "category": e["category"],
                    "runnableX86Hle": e["runnableX86Hle"],
                    "hasIcon": e["hasIcon"],
                }
                if isha and isha in icon_loc_map:
                    f_item["iconSha256"] = isha
                    f_item["iconOffset"] = e["iconOffset"]
                    f_item["iconSize"] = e["iconSize"]
                if e.get("fileVersion"):
                    f_item["fileVersion"] = e["fileVersion"]
                if e.get("productVersion"):
                    f_item["productVersion"] = e["productVersion"]
                if e.get("fileDescription"):
                    f_item["fileDescription"] = e["fileDescription"]
                pkg_items[pk].append(f_item)

        packages = {
            "fs-layout": {
                "id": f"{os_id}-fs-layout",
                "package": "fs-layout",
                "name": "Filesystem Layout",
                "osId": os_id,
                "dirCount": se["fsDirsCount"],
                "fileCount": se["fsFilesCount"],
                "fsTreeUrl": f"{BASE_URL}/{os_id}/fs-tree.json",
                "fsTreeBrUrl": f"{BASE_URL}/{os_id}/fs-tree.json.br",
                "packUncompressedBytes": se["fsRawSz"],
                "packCompressedBytes": se["fsBrSz"],
                "compressionRatio": round(se["fsRawSz"] / se["fsBrSz"], 2) if se["fsBrSz"] else 1.0,
            },
            "registry-hives": {
                "id": f"{os_id}-registry-hives",
                "package": "registry-hives",
                "name": "Registry Hives & OS Config",
                "osId": os_id,
                "packUrl": se["hivePackUrl"],
                "packUncompressedBytes": se["hiveUncomp"],
                "packCompressedBytes": se["hiveComp"],
                "compressionRatio": round(se["hiveUncomp"] / se["hiveComp"], 2) if se["hiveComp"] else 1.0,
                "fileCount": len(se["hiveMetas"]),
                "files": se["hiveMetas"],
            },
        }
        for pk, display_name in PKG_SPECS:
            items = pkg_items[pk]
            packages[pk] = {
                "id": f"{os_id}-{pk}",
                "package": pk,
                "name": display_name,
                "osId": os_id,
                "catalogedCount": pkg_total_scanned[pk],
                "fileCount": len(items),
                "uncompressedBytes": sum(x["size"] for x in items),
                "files": items,
            }

        # Core apps quick-lookup map
        core_apps = {}
        for e in entries:
            if not e.get("packUrl") or e["category"] == "dll":
                continue
            key = os.path.splitext(e["name"].lower())[0]
            existing = core_apps.get(key)
            def rank(ent):
                p = ent["path"].lower()
                r = 0
                if ent["runnableX86Hle"]: r += 100
                if "/syswow64/" in p: r += 20
                elif "/system32/" in p or p.startswith("windows/") or p.startswith("winnt/"): r += 15
                return r
            if existing is None or rank(e) > rank(existing):
                core_apps[key] = e

        core_apps_slim = {}
        for k, e in sorted(core_apps.items()):
            core_apps_slim[k] = {
                "name": e["name"],
                "path": e["path"],
                "programId": e["programId"],
                "sha256": e["sha256"],
                "packUrl": e["packUrl"],
                "packOffset": e["packOffset"],
                "size": e["size"],
                "arch": e["arch"],
                "subsystem": e["subsystem"],
                "category": e["category"],
                "runnableX86Hle": e["runnableX86Hle"],
                "hasIcon": e["hasIcon"],
                "iconSha256": e.get("iconSha256"),
                "iconOffset": e.get("iconOffset"),
                "iconSize": e.get("iconSize"),
                "fileVersion": e.get("fileVersion"),
                "productVersion": e.get("productVersion"),
                "fileDescription": e.get("fileDescription"),
            }

        catalog_obj = {
            "schemaVersion": 4,
            "osId": os_id,
            "osName": ed["osName"],
            "family": ed["family"],
            "buildNumber": se["buildNumber"],
            "arch": ed["arch"],
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "packages": packages,
            "coreApps": core_apps_slim,
            "entryCount": len(entries),
            "entries": entries,
        }
        cat_raw_sz, cat_br_sz = write_json_and_br(os.path.join(os_dir, "catalog.json"), catalog_obj)

        editions_out[os_id] = {
            "id": os_id,
            "osName": ed["osName"],
            "family": ed["family"],
            "buildNumber": se["buildNumber"],
            "arch": ed["arch"],
            "catalogUrl": f"{BASE_URL}/{os_id}/catalog.json",
            "catalogBrUrl": f"{BASE_URL}/{os_id}/catalog.json.br",
            "fsTreeUrl": f"{BASE_URL}/{os_id}/fs-tree.json",
            "fsTreeBrUrl": f"{BASE_URL}/{os_id}/fs-tree.json.br",
            "packages": packages,
            "coreApps": core_apps_slim,
            "stats": {
                "peCount": len(entries),
                "dirCount": se["fsDirsCount"],
                "fileCount": se["fsFilesCount"],
                "hiveCount": len(se["hiveMetas"]),
                "hivePackUncompressedBytes": se["hiveUncomp"],
                "hivePackCompressedBytes": se["hiveComp"],
                "packedProgramFiles": sum(len(pkg_items[k]) for k, _ in PKG_SPECS),
                "catalogBytes": cat_raw_sz,
                "catalogBrBytes": cat_br_sz,
                "fsTreeBytes": se["fsRawSz"],
                "fsTreeBrBytes": se["fsBrSz"],
            },
        }

        # Populate cross-OS softwareMatrix
        by_name = {}
        for e in entries:
            nl = e["name"].lower()
            if nl not in software_matrix:
                continue
            prev = by_name.get(nl)
            def score(x):
                s = 0
                if x.get("packUrl"): s += 100
                if x["runnableX86Hle"]: s += 50
                p = x["path"].lower()
                if "/syswow64/" in p: s += 20
                elif "/system32/" in p or p.startswith("windows/") or p.startswith("winnt/"): s += 15
                return s
            if prev is None or score(e) > score(prev):
                by_name[nl] = e
        for nl, e in by_name.items():
            software_matrix[nl][os_id] = {
                "path": e["path"],
                "size": e["size"],
                "sha256": e["sha256"],
                "programId": e.get("programId"),
                "packUrl": e.get("packUrl"),
                "packOffset": e.get("packOffset"),
                "arch": e["arch"],
                "machine": e["machine"],
                "subsystem": e["subsystem"],
                "osVersion": e.get("osVersion"),
                "fileVersion": e.get("fileVersion"),
                "productVersion": e.get("productVersion"),
                "fileDescription": e.get("fileDescription"),
                "runnableX86Hle": e["runnableX86Hle"],
            }

    software_matrix = {k: v for k, v in software_matrix.items() if v}

    hive_raw_total = sum(e["stats"]["hivePackUncompressedBytes"] for e in editions_out.values())
    hive_br_total = sum(e["stats"]["hivePackCompressedBytes"] for e in editions_out.values())
    total_raw_packs = prog_raw_total + hive_raw_total
    total_br_packs = prog_br_total + hive_br_total
    total_ratio = round(total_raw_packs / total_br_packs, 2) if total_br_packs else 1.0

    index_obj = {
        "schemaVersion": 4,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "baseUrl": BASE_URL,
        "programsBaseUrl": f"{BASE_URL}/programs",
        "iconsPack": {
            "packUrl": icons_pack_url,
            "iconCount": len(icon_loc_map),
            "packUncompressedBytes": icons_raw_sz,
            "packCompressedBytes": icons_br_sz,
            "compressionRatio": icons_ratio,
        },
        "summary": {
            "osCount": len(editions_out),
            "totalCatalogEntries": sum(e["stats"]["peCount"] for e in editions_out.values()),
            "totalHives": sum(e["stats"]["hiveCount"] for e in editions_out.values()),
            "totalUniqueIcons": len(icon_loc_map),
            "totalProgramPacks": len(programs_index),
            "totalUniqueProgramVersions": sum(p["uniqueVersionCount"] for p in programs_index.values()),
            "programPacksUncompressedBytes": prog_raw_total,
            "programPacksCompressedBytes": prog_br_total,
            "programPacksCompressionRatio": round(prog_ratio, 2),
            "hivePacksUncompressedBytes": hive_raw_total,
            "hivePacksCompressedBytes": hive_br_total,
            "hivePacksCompressionRatio": round(hive_raw_total / hive_br_total, 2) if hive_br_total else 1.0,
            "totalPackUncompressedBytes": total_raw_packs,
            "totalPackCompressedBytes": total_br_packs,
            "solidCompressionRatio": total_ratio,
        },
        "programs": programs_index,
        "editions": editions_out,
        "softwareMatrix": software_matrix,
    }
    write_json_and_br(os.path.join(OUT_DIR, "index.json"), index_obj)

    total_disk_bytes = 0
    for root, _, fnames in os.walk(OUT_DIR):
        for fn in fnames:
            total_disk_bytes += os.path.getsize(os.path.join(root, fn))

    print("\n=== CROSS-VERSION SOLID BROTLI SUMMARY ===")
    print(f"OS editions:          {len(editions_out)}")
    print(f"Total PE entries:     {index_obj['summary']['totalCatalogEntries']}")
    print(f"Total hives/configs:  {index_obj['summary']['totalHives']}")
    print(f"Program packs (.br):  {len(programs_index)} packs ({index_obj['summary']['totalUniqueProgramVersions']} unique versions)")
    print(f"  Programs raw -> br: {prog_raw_total/1048576:.2f} MiB -> {prog_br_total/1048576:.2f} MiB ({prog_ratio:.2f}x)")
    print(f"  Hives    raw -> br: {hive_raw_total/1048576:.2f} MiB -> {hive_br_total/1048576:.2f} MiB ({(hive_raw_total/hive_br_total) if hive_br_total else 1.0:.2f}x)")
    print(f"  Combined raw -> br: {total_raw_packs/1048576:.2f} MiB -> {total_br_packs/1048576:.2f} MiB ({total_ratio:.2f}x)")
    print(f"Total disk usage:     {total_disk_bytes/1048576:.2f} MiB (all json + json.br + vpack.br)")
    print(f"Elapsed:              {time.time() - t_start:.1f}s")

    # Show top sample cross-version program compression wins
    print("\nTop cross-version program packs:")
    for key in ("explorer", "notepad", "calc", "cmd", "mspaint", "regedit", "taskmgr", "kernel32-dll", "user32-dll"):
        p = programs_index.get(key)
        if p:
            print(f"  {key:14s}: {p['uniqueVersionCount']:2d} versions | {p['packUncompressedBytes']/1048576:6.2f} MiB -> {p['packCompressedBytes']/1048576:5.2f} MiB ({p['compressionRatio']:5.2f}x)")

if __name__ == "__main__":
    main()
`;

function main() {
	console.log(`[build-windows-catalogs] Target host=${HOST} out=${OUT_DIR}`);
	if (existsSync(LOCAL_LIBWIM)) {
		execFileSync('scp', ['-q', LOCAL_LIBWIM, `${HOST}:/tmp/libwim.so.15`], { stdio: 'inherit' });
	}
	try {
		const res = spawnSync(
			'ssh',
			[HOST, 'python3', '-', IMG_ROOT, OUT_DIR, BASE_URL, OS_FILTER],
			{ input: PYTHON_EXTRACTOR, stdio: ['pipe', 'inherit', 'inherit'] },
		);
		if (res.status !== 0) {
			process.exit(res.status || 1);
		}
		execFileSync(
			'ssh',
			[HOST, `chown -R static:static ${OUT_DIR} 2>/dev/null || true; chmod -R a+rX ${OUT_DIR}`],
			{ stdio: 'inherit' },
		);
	} finally {
		try {
			execFileSync('ssh', [HOST, 'rm -f /tmp/libwim.so.15'], { stdio: 'ignore' });
		} catch {}
	}

	if (DO_VERIFY) {
		const urls = [
			`${BASE_URL}/index.json`,
			`${BASE_URL}/index.json.br`,
			`${BASE_URL}/icons.vpack.br`,
			`${BASE_URL}/programs/notepad.vpack.br`,
			`${BASE_URL}/programs/explorer.vpack.br`,
			`${BASE_URL}/programs/calc.vpack.br`,
			`${BASE_URL}/programs/cmd.vpack.br`,
			`${BASE_URL}/programs/regedit.vpack.br`,
			`${BASE_URL}/winxp/catalog.json`,
			`${BASE_URL}/winxp/fs-tree.json`,
			`${BASE_URL}/winxp/packs/registry-hives.vpack.br`,
			`${BASE_URL}/win10/catalog.json`,
			`${BASE_URL}/win10/packs/registry-hives.vpack.br`,
			`${BASE_URL}/win31/catalog.json`,
			`${BASE_URL}/msdos/packs/registry-hives.vpack.br`,
		];
		console.log('\n[verify] Checking HTTP endpoints:');
		for (const u of urls) {
			const out = execFileSync('curl', ['-sI', '--max-time', '10', u], { encoding: 'utf8' });
			const status = out.split(/\r?\n/)[0] || '';
			const cors = out.split(/\r?\n/).find((l) => /^access-control-allow-origin:/i.test(l)) || '';
			console.log(`  ${status.trim()} | ${cors.trim()} | ${u}`);
		}
	}
}

main();
