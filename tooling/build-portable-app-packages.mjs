#!/usr/bin/env node
// Build cross-version solid Brotli portable app packages (.vapp.br + .manifest.json.br)
// and master index (index.json + index.json.br) directly on `edge` over SSH.
//
// Discovers every installed program across all 17 Windows/DOS editions, bundles
// all affiliated files + configs per version (SHA-256 deduplicated across versions),
// extracts affiliated registry keys from real binary regf and Win9x CREG hives for
// hive overlay, and builds cross-version Windows subsystem packages.
//
// Usage:
//   node tooling/build-portable-app-packages.mjs [--host edge] [--out /srv/static/pages.eli.gift/vibedos/catalogs/apps] [--verify]

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const args = process.argv.slice(2);
function getArg(flag, fallback) {
	const idx = args.indexOf(flag);
	return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const HOST = getArg('--host', 'edge');
const CATALOG_ROOT = getArg('--catalog-root', '/srv/static/pages.eli.gift/vibedos/catalogs');
const OUT_DIR = getArg('--out', `${CATALOG_ROOT}/apps`);
const BASE_URL = getArg('--base-url', 'https://pages.eli.gift/vibedos/catalogs/apps');
const IMG_ROOT = getArg('--img-root', '/srv/static/pages.eli.gift/vibedos');
const APP_FILTER = getArg('--apps', '');
const DO_VERIFY = args.includes('--verify');
const LOCAL_LIBWIM = '/usr/lib/x86_64-linux-gnu/libwim.so.15';

const PYTHON_BUILDER = String.raw`#!/usr/bin/env python3
import collections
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
CATALOG_ROOT = sys.argv[2]
OUT_DIR = sys.argv[3]
BASE_URL = sys.argv[4].rstrip("/")
APP_FILTER = set(x.strip().lower() for x in sys.argv[5].split(",") if x.strip()) if len(sys.argv) > 5 and sys.argv[5] else None

# ============================================================
# Native Brotli encoder/decoder via libbrotlienc / libbrotlidec
# ============================================================
_brotli_enc = ctypes.CDLL("libbrotlienc.so.1")
_brotli_enc.BrotliEncoderMaxCompressedSize.argtypes = [ctypes.c_size_t]
_brotli_enc.BrotliEncoderMaxCompressedSize.restype = ctypes.c_size_t
_brotli_enc.BrotliEncoderCompress.argtypes = [
    ctypes.c_int, ctypes.c_int, ctypes.c_int,
    ctypes.c_size_t, ctypes.c_void_p,
    ctypes.POINTER(ctypes.c_size_t), ctypes.c_void_p,
]
_brotli_enc.BrotliEncoderCompress.restype = ctypes.c_int

_brotli_dec = ctypes.CDLL("libbrotlidec.so.1")
_brotli_dec.BrotliDecoderDecompress.argtypes = [
    ctypes.c_size_t, ctypes.c_void_p,
    ctypes.POINTER(ctypes.c_size_t), ctypes.c_void_p,
]
_brotli_dec.BrotliDecoderDecompress.restype = ctypes.c_int

def brotli_compress(data: bytes, quality: int = 7, lgwin: int = 24) -> bytes:
    if not data:
        data = b""
    max_sz = _brotli_enc.BrotliEncoderMaxCompressedSize(len(data))
    if max_sz < 64:
        max_sz = 64
    out = ctypes.create_string_buffer(max_sz)
    out_sz = ctypes.c_size_t(max_sz)
    ok = _brotli_enc.BrotliEncoderCompress(quality, lgwin, 0, len(data), data, ctypes.byref(out_sz), out)
    if ok != 1:
        raise RuntimeError(f"BrotliEncoderCompress failed for {len(data)} bytes")
    return out.raw[:out_sz.value]

def brotli_decompress(data: bytes, expected_size: int) -> bytes:
    cap = max(expected_size + 1024, 4096)
    out = ctypes.create_string_buffer(cap)
    out_sz = ctypes.c_size_t(cap)
    rc = _brotli_dec.BrotliDecoderDecompress(len(data), data, ctypes.byref(out_sz), out)
    if rc != 1:
        raise RuntimeError(f"BrotliDecoderDecompress failed rc={rc}")
    return out.raw[:out_sz.value]

# ============================================================
# Optional libwim for NTFS CompactOS (WOF) decompression
# ============================================================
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

WOF_ALGO_MAP = {0: (1, 4096), 1: (2, 32768), 2: (1, 8192), 3: (1, 16384)}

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

# ============================================================
# All 17 Windows / DOS Editions (chronological order)
# ============================================================
EDITIONS = [
    {"id": "msdos",    "osName": "MS-DOS 6.22",       "family": "dos",   "arch": "dos16", "image": "images/msdos.img",            "offset": 63},
    {"id": "drdos9",   "osName": "DR-DOS 9",          "family": "dos",   "arch": "dos16", "image": "images/drdos9_boot16_en.img", "offset": 2048},
    {"id": "win2",     "osName": "Windows 2.0",       "family": "win16", "arch": "win16", "image": "images/windows2.img",         "offset": 63},
    {"id": "win30",    "osName": "Windows 3.0",       "family": "win16", "arch": "win16", "image": "images/windows30.img",        "offset": 63},
    {"id": "win31",    "osName": "Windows 3.1",       "family": "win16", "arch": "win16", "image": "images/win31.img",            "offset": 63},
    {"id": "winnt31",  "osName": "Windows NT 3.1",    "family": "nt",    "arch": "x86",   "image": "images/winnt31.img",          "offset": 63},
    {"id": "winnt351", "osName": "Windows NT 3.51",   "family": "nt",    "arch": "x86",   "image": "images/winnt351.img",         "offset": 63},
    {"id": "win95",    "osName": "Windows 95",        "family": "win9x", "arch": "x86",   "image": "images/win95.img",            "offset": 63},
    {"id": "win98",    "osName": "Windows 98",        "family": "win9x", "arch": "x86",   "image": "images/win98.img",            "offset": 63},
    {"id": "winme",    "osName": "Windows ME",        "family": "win9x", "arch": "x86",   "image": "images/winme.img",            "offset": 63},
    {"id": "winnt4",   "osName": "Windows NT 4.0",    "family": "nt",    "arch": "x86",   "image": "images/winnt4.img",           "offset": 63},
    {"id": "win2k",    "osName": "Windows 2000",      "family": "nt",    "arch": "x86",   "image": "images/win2k.img",            "offset": 63},
    {"id": "winxp",    "osName": "Windows XP",        "family": "nt",    "arch": "x86",   "image": "images/xp.img",               "offset": 63},
    {"id": "win7",     "osName": "Windows 7",         "family": "nt",    "arch": "x86",   "image": "tiny7-x86.img",               "offset": 206848},
    {"id": "win81",    "osName": "Windows 8.1",       "family": "nt",    "arch": "x86",   "image": "tiny81-x86.img",              "offset": 2048},
    {"id": "win10",    "osName": "Windows 10",        "family": "nt",    "arch": "x86",   "image": "tiny10-x86.img",              "offset": 2048},
    {"id": "win11",    "osName": "Windows 11",        "family": "nt",    "arch": "x64",   "image": "tiny11-x64.img",              "offset": 2048},
]
EDITION_MAP = {e["id"]: e for e in EDITIONS}

# ============================================================
# Sleuthkit Helpers
# ============================================================
def fls_list_files(img_path: str, offset: int):
    cmd = ["fls", "-l", "-r", "-p", "-o", str(offset), img_path]
    out = subprocess.check_output(cmd, text=True, errors="replace")
    files = []
    wof_ads = {}
    for line in out.splitlines():
        parts = line.split("\t")
        if len(parts) < 7:
            continue
        meta = parts[0].strip()
        path = parts[1].strip()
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
        if ftype.startswith("r/"):
            if ":WofCompressedData" in path:
                base_ino = ino.split("-")[0]
                wof_ads[base_ino] = (ino, size)
                continue
            if ":" in path.split("/")[-1]:
                continue
            files.append((ino, path, size))
    return files, wof_ads

def read_file_from_img(img_path: str, offset: int, ino: str, size: int, wof_ads: dict) -> bytes:
    if size == 0:
        return b""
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

# ============================================================
# Lightweight PE / NE / MZ Version & Arch Parser
# ============================================================
def rva_to_offset(rva: int, sections: list) -> int:
    for vaddr, vsize, raw_ptr, raw_sz in sections:
        span = max(vsize, raw_sz)
        if vaddr <= rva < vaddr + span:
            return raw_ptr + (rva - vaddr)
    return -1

def parse_vs_fixed_version(blob: bytes) -> dict:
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
    return res

def parse_exe_meta(data: bytes, fname_lower: str) -> dict:
    if len(data) >= 64 and data[:2] == b"MZ":
        lfanew = struct.unpack_from("<I", data, 0x3C)[0]
        if 0 < lfanew <= len(data) - 24:
            sig = data[lfanew:lfanew + 4]
            if sig == b"PE\x00\x00":
                machine, num_sec = struct.unpack_from("<HH", data, lfanew + 4)
                opt_sz = struct.unpack_from("<H", data, lfanew + 20)[0]
                arch = {0x014C: "x86", 0x8664: "x64", 0xAA64: "arm64"}.get(machine, "x86")
                opt_off = lfanew + 24
                rsrc_rva = rsrc_sz = 0
                if opt_sz >= 2 and opt_off + 2 <= len(data):
                    magic = struct.unpack_from("<H", data, opt_off)[0]
                    dd_off = opt_off + (112 if magic == 0x020B else 96)
                    num_dd = struct.unpack_from("<I", data, opt_off + (108 if magic == 0x020B else 92))[0] if opt_off + 112 <= len(data) else 0
                    if num_dd >= 3 and dd_off + 24 <= len(data):
                        rsrc_rva, rsrc_sz = struct.unpack_from("<II", data, dd_off + 16)
                ver = {}
                if rsrc_rva > 0 and rsrc_sz > 0:
                    sec_off = opt_off + opt_sz
                    sections = []
                    for i in range(min(num_sec, 64)):
                        s = sec_off + i * 40
                        if s + 40 > len(data):
                            break
                        vsize, vaddr, raw_sz, raw_ptr = struct.unpack_from("<IIII", data, s + 8)
                        sections.append((vaddr, vsize, raw_ptr, raw_sz))
                    rbase = rva_to_offset(rsrc_rva, sections)
                    if 0 <= rbase < len(data):
                        chunk = data[rbase:min(len(data), rbase + min(rsrc_sz, 524288))]
                        ver = parse_vs_fixed_version(chunk)
                out = {"arch": arch}
                if "fileVersion" in ver:
                    out["fileVersion"] = ver["fileVersion"]
                if "productVersion" in ver:
                    out["productVersion"] = ver["productVersion"]
                return out
            elif sig[:2] == b"NE":
                return {"arch": "ne"}
        return {"arch": "mz"}
    if fname_lower.endswith(".com"):
        return {"arch": "mz"}
    return {}

def classify_file_role(rel_path: str) -> str:
    bn = os.path.basename(rel_path)
    bn_l = bn.lower()
    if bn_l in (".bkey", ".bbkey", ".b.blend", ".bfs", ".blender"):
        return "config"
    ext = os.path.splitext(bn_l)[1]
    if ext in (".exe", ".com", ".scr", ".cpl"):
        return "exe"
    if ext in (".dll", ".ocx", ".drv", ".sys", ".ax", ".pyd", ".vxd", ".386"):
        return "dll"
    if ext in (".ini", ".cfg", ".conf", ".xml", ".json", ".inf", ".reg", ".toml", ".yaml", ".yml", ".properties", ".manifest", ".theme", ".bat"):
        return "config"
    if ext in (".hlp", ".chm", ".cnt", ".gid", ".txt", ".rtf", ".htm", ".html", ".pdf", ".doc", ".md", ".man"):
        return "help"
    if ext in (".lnk", ".pif", ".url"):
        return "shortcut"
    return "data"

# ============================================================
# Pure-Python NT regf + Win9x CREG Registry Hive Parsers
# ============================================================
HIVE_BINS_OFFSET = 0x1000
INVALID_CELL = 0xFFFFFFFF

def decode_utf16_cstr(raw: bytes) -> str:
    try:
        return raw.decode("utf-16le", errors="ignore").split("\x00", 1)[0]
    except Exception:
        return ""

def decode_multi_sz(raw: bytes) -> list:
    try:
        s = raw.decode("utf-16le", errors="ignore")
    except Exception:
        return []
    parts = s.split("\x00")
    out = []
    for p in parts:
        if p == "":
            break
        out.append(p)
    return out

def decode_reg_val_json(vtype: int, raw: bytes, is_ansi: bool = False):
    if vtype in (1, 2):  # REG_SZ, REG_EXPAND_SZ
        if is_ansi:
            txt = raw.split(b"\x00", 1)[0].decode("latin-1", errors="ignore")
        else:
            txt = decode_utf16_cstr(raw)
        return {"type": vtype, "data": txt}
    if vtype == 4:  # REG_DWORD
        val = struct.unpack_from("<I", raw, 0)[0] if len(raw) >= 4 else 0
        return {"type": 4, "data": val}
    if vtype == 5:  # REG_DWORD_BIG_ENDIAN
        val = struct.unpack_from(">I", raw, 0)[0] if len(raw) >= 4 else 0
        return {"type": 4, "data": val}
    if vtype == 7:  # REG_MULTI_SZ
        if is_ansi:
            items = [x.decode("latin-1", errors="ignore") for x in raw.split(b"\x00") if x]
        else:
            items = decode_multi_sz(raw)
        return {"type": 7, "data": items}
    if vtype == 11:  # REG_QWORD
        val = struct.unpack_from("<Q", raw, 0)[0] if len(raw) >= 8 else 0
        return {"type": 11, "data": val if val <= (1 << 53) - 1 else str(val)}
    # REG_BINARY (3) or REG_NONE (0) or other
    if len(raw) > 2048:
        return None
    return {"type": 3 if vtype != 0 else 0, "data": raw.hex()}

def parse_regf_hive(data: bytes) -> dict:
    """Parse NT regf hive into flat dict: key_path_lower -> (orig_key_path, values_dict)."""
    if len(data) < HIVE_BINS_OFFSET or data[:4] != b"regf":
        return {}
    root_off = struct.unpack_from("<I", data, 0x24)[0]

    def get_cell(off: int):
        if off == INVALID_CELL or off > 0x7FFFFFFF:
            return None
        foff = HIVE_BINS_OFFSET + off
        if foff < HIVE_BINS_OFFSET or foff + 4 > len(data):
            return None
        raw_sz = struct.unpack_from("<i", data, foff)[0]
        if raw_sz >= 0:
            return None
        total = -raw_sz
        if total < 4 or foff + total > len(data):
            return None
        return (foff + 4, total - 4)

    def read_vk(vk_off: int):
        c = get_cell(vk_off)
        if not c or c[1] < 20:
            return None
        off, length = c
        if data[off:off + 2] != b"vk":
            return None
        name_len = struct.unpack_from("<H", data, off + 2)[0]
        data_len_raw = struct.unpack_from("<I", data, off + 4)[0]
        data_off = struct.unpack_from("<I", data, off + 8)[0]
        vtype = struct.unpack_from("<I", data, off + 12)[0]
        flags = struct.unpack_from("<H", data, off + 16)[0]
        if name_len == 0:
            vname = ""
        elif flags & 0x0001:
            vname = data[off + 20:off + 20 + name_len].decode("latin-1", errors="ignore")
        else:
            vname = data[off + 20:off + 20 + name_len].decode("utf-16le", errors="ignore")
        inline = bool(data_len_raw & 0x80000000)
        dlen = data_len_raw & 0x7FFFFFFF
        if dlen == 0:
            vraw = b""
        elif inline:
            vraw = struct.pack("<I", data_off)[:min(dlen, 4)]
        else:
            dc = get_cell(data_off)
            if not dc:
                return None
            doff, dl = dc
            if dl >= 8 and data[doff:doff + 2] == b"db" and dlen > dl:
                seg_cnt = struct.unpack_from("<H", data, doff + 2)[0]
                seg_list_off = struct.unpack_from("<I", data, doff + 4)[0]
                slc = get_cell(seg_list_off)
                if not slc or slc[1] < seg_cnt * 4:
                    return None
                buf = bytearray()
                for i in range(seg_cnt):
                    co = struct.unpack_from("<I", data, slc[0] + i * 4)[0]
                    cc = get_cell(co)
                    if not cc:
                        break
                    take = min(16344, cc[1], dlen - len(buf))
                    buf.extend(data[cc[0]:cc[0] + take])
                    if len(buf) >= dlen:
                        break
                vraw = bytes(buf[:dlen])
            else:
                vraw = data[doff:doff + min(dlen, dl)]
        val_obj = decode_reg_val_json(vtype, vraw, is_ansi=False)
        if val_obj is None:
            return None
        return (vname, val_obj)

    def collect_subkeys(list_off: int, depth: int = 0):
        if depth > 4:
            return []
        c = get_cell(list_off)
        if not c or c[1] < 4:
            return []
        off, length = c
        sig = data[off:off + 2]
        cnt = struct.unpack_from("<H", data, off + 2)[0]
        res = []
        if sig in (b"lf", b"lh"):
            max_i = min(cnt, (length - 4) // 8)
            for i in range(max_i):
                res.append(struct.unpack_from("<I", data, off + 4 + i * 8)[0])
        elif sig == b"li":
            max_i = min(cnt, (length - 4) // 4)
            for i in range(max_i):
                res.append(struct.unpack_from("<I", data, off + 4 + i * 4)[0])
        elif sig == b"ri":
            max_i = min(cnt, (length - 4) // 4)
            for i in range(max_i):
                sub_off = struct.unpack_from("<I", data, off + 4 + i * 4)[0]
                res.extend(collect_subkeys(sub_off, depth + 1))
        return res

    out = {}
    visited = set()
    stack = [(root_off, "", True)]  # (cell_off, path, is_root)
    max_keys = 120000
    while stack and len(out) < max_keys:
        nk_off, cur_path, is_root = stack.pop()
        if nk_off in visited:
            continue
        visited.add(nk_off)
        c = get_cell(nk_off)
        if not c or c[1] < 76:
            continue
        off, length = c
        if data[off:off + 2] != b"nk":
            continue
        flags = struct.unpack_from("<H", data, off + 2)[0]
        sub_cnt = struct.unpack_from("<I", data, off + 20)[0]
        sub_list_off = struct.unpack_from("<I", data, off + 28)[0]
        val_cnt = struct.unpack_from("<I", data, off + 36)[0]
        val_list_off = struct.unpack_from("<I", data, off + 40)[0]
        name_len = struct.unpack_from("<H", data, off + 72)[0]
        if flags & 0x0020:
            kname = data[off + 76:off + 76 + name_len].decode("latin-1", errors="ignore")
        else:
            kname = data[off + 76:off + 76 + name_len].decode("utf-16le", errors="ignore")
        if is_root:
            full_path = ""
        else:
            full_path = f"{cur_path}\\{kname}" if cur_path else kname
        if full_path:
            vals = {}
            if val_cnt > 0 and val_cnt < 4096 and val_list_off != INVALID_CELL:
                vc = get_cell(val_list_off)
                if vc:
                    max_v = min(val_cnt, vc[1] // 4)
                    for i in range(max_v):
                        voff = struct.unpack_from("<I", data, vc[0] + i * 4)[0]
                        vr = read_vk(voff)
                        if vr is not None:
                            vals[vr[0]] = vr[1]
            out[full_path.lower()] = (full_path, vals)
        if sub_cnt > 0 and sub_list_off != INVALID_CELL:
            for child_off in collect_subkeys(sub_list_off):
                stack.append((child_off, full_path, False))
    return out

def parse_creg_hive(data: bytes) -> dict:
    """Parse Win9x CREG hive (SYSTEM.DAT / USER.DAT / CLASSES.DAT)."""
    if len(data) < 32 or data[:4] != b"CREG":
        return {}
    rgdb_off = struct.unpack_from("<I", data, 8)[0]
    if data[32:36] != b"RGKN":
        return {}
    rgkn_size = struct.unpack_from("<I", data, 36)[0]
    root_idx = struct.unpack_from("<I", data, 40)[0]
    rgkn_base = 32

    # Parse all RGDB blocks into (block_idx, key_id) -> (name, values_dict)
    rgdb_entries = {}
    pos = rgdb_off
    block_idx = 0
    while pos + 32 <= len(data) and data[pos:pos + 4] == b"RGDB":
        bsize = struct.unpack_from("<I", data, pos + 4)[0]
        if bsize < 32 or pos + bsize > len(data):
            break
        epos = pos + 32
        bend = pos + bsize
        while epos + 24 <= bend:
            esize = struct.unpack_from("<I", data, epos)[0]
            if esize < 24 or epos + esize > bend:
                break
            key_id = struct.unpack_from("<H", data, epos + 4)[0]
            used_sz = struct.unpack_from("<I", data, epos + 8)[0]
            name_len = struct.unpack_from("<H", data, epos + 12)[0]
            val_cnt = struct.unpack_from("<H", data, epos + 14)[0]
            if key_id != 0xFFFF and used_sz >= 24 and epos + 24 + name_len <= bend:
                kname = data[epos + 24:epos + 24 + name_len].decode("latin-1", errors="ignore")
                vpos = epos + 24 + name_len
                vals = {}
                for _ in range(min(val_cnt, 512)):
                    if vpos + 12 > epos + esize:
                        break
                    vtype = struct.unpack_from("<I", data, vpos)[0]
                    vn_len = struct.unpack_from("<H", data, vpos + 6)[0]
                    vd_len = struct.unpack_from("<H", data, vpos + 8)[0]
                    vpos += 12
                    if vpos + vn_len + vd_len > epos + esize:
                        break
                    vname = data[vpos:vpos + vn_len].decode("latin-1", errors="ignore")
                    vraw = data[vpos + vn_len:vpos + vn_len + vd_len]
                    vpos += vn_len + vd_len
                    vobj = decode_reg_val_json(vtype, vraw, is_ansi=True)
                    if vobj is not None:
                        vals[vname] = vobj
                rgdb_entries[(block_idx, key_id)] = (kname, vals)
            epos += esize
        pos += bsize
        block_idx += 1

    out = {}
    visited = set()
    stack = [(root_idx, "", True)]
    while stack and len(out) < 80000:
        idx, parent_path, is_root = stack.pop()
        if idx in visited or idx == 0xFFFFFFFF or idx + 28 > rgkn_size:
            continue
        visited.add(idx)
        noff = rgkn_base + idx
        if noff + 28 > len(data):
            continue
        child_idx = struct.unpack_from("<I", data, noff + 12)[0]
        sib_idx = struct.unpack_from("<I", data, noff + 16)[0]
        kid = struct.unpack_from("<H", data, noff + 20)[0]
        bidx = struct.unpack_from("<H", data, noff + 22)[0]
        if sib_idx != 0xFFFFFFFF:
            stack.append((sib_idx, parent_path, False))
        entry = rgdb_entries.get((bidx, kid))
        if is_root:
            full_path = ""
        elif entry:
            kname, vals = entry
            full_path = f"{parent_path}\\{kname}" if parent_path else kname
            out[full_path.lower()] = (full_path, vals)
        else:
            full_path = parent_path
        if child_idx != 0xFFFFFFFF:
            stack.append((child_idx, full_path, False))
    return out

def load_os_registries(os_id: str) -> dict:
    """Return {'HKLM': {low: (path, vals)}, 'HKCU': ..., 'HKCR': ...} for an OS."""
    cat_path = os.path.join(CATALOG_ROOT, os_id, "catalog.json")
    pack_path = os.path.join(CATALOG_ROOT, os_id, "packs", "registry-hives.vpack.br")
    if not os.path.exists(cat_path) or not os.path.exists(pack_path):
        return {}
    cat = json.load(open(cat_path))
    hp = cat.get("packages", {}).get("registry-hives")
    if not hp:
        return {}
    raw_pack = brotli_decompress(open(pack_path, "rb").read(), hp["packUncompressedBytes"])
    hives = {"HKLM": {}, "HKCU": {}, "HKCR": {}}
    for f in hp.get("files", []):
        name = f["name"].upper()
        off = f["packOffset"]
        sz = f["size"]
        blob = raw_pack[off:off + sz]
        if blob[:4] == b"regf":
            parsed = parse_regf_hive(blob)
            if name == "SOFTWARE":
                for kl, (kp, vals) in parsed.items():
                    if kl.startswith("classes\\"):
                        cpath = kp[8:]
                        hives["HKCR"][cpath.lower()] = (cpath, vals)
                    else:
                        hives["HKLM"]["software\\" + kl] = ("SOFTWARE\\" + kp, vals)
            elif name == "SYSTEM":
                for kl, (kp, vals) in parsed.items():
                    hives["HKLM"]["system\\" + kl] = ("SYSTEM\\" + kp, vals)
            elif name.startswith("NTUSER_") or name == "DEFAULT":
                # Prefer real user NTUSER over DEFAULT
                overwrite = name.startswith("NTUSER_") and "DEFAULT" not in name
                for kl, (kp, vals) in parsed.items():
                    if overwrite or kl not in hives["HKCU"]:
                        hives["HKCU"][kl] = (kp, vals)
        elif blob[:4] == b"CREG":
            parsed = parse_creg_hive(blob)
            if name == "SYSTEM.DAT":
                for kl, (kp, vals) in parsed.items():
                    if kl.startswith("hkey_local_machine\\"):
                        sp = kp[19:]
                        hives["HKLM"][sp.lower()] = (sp, vals)
                    elif kl.startswith("software\\classes\\"):
                        cp = kp[17:]
                        hives["HKCR"][cp.lower()] = (cp, vals)
                    else:
                        hives["HKLM"][kl] = (kp, vals)
            elif name == "USER.DAT":
                for kl, (kp, vals) in parsed.items():
                    if kl.startswith(".default\\"):
                        sp = kp[9:]
                        hives["HKCU"][sp.lower()] = (sp, vals)
                    else:
                        hives["HKCU"][kl] = (kp, vals)
            elif name == "CLASSES.DAT":
                for kl, (kp, vals) in parsed.items():
                    hives["HKCR"][kl] = (kp, vals)
    return hives

def extract_registry_overlay_for_app(
    hives: dict,
    match_tokens: list,
    exe_names: list,
    install_dir: str,
    explicit_prefixes: list = None,
    max_keys: int = 350,
) -> list:
    if not hives:
        return []
    tokens = [t.lower() for t in match_tokens if t and len(t) >= 3]
    exes = [e.lower() for e in exe_names if e]
    idir_win = install_dir.replace("/", "\\").lower() if install_dir else ""
    explicit = [(h, p.lower()) for h, p in (explicit_prefixes or [])]

    overlay = []
    seen = set()

    def add_key(hive_name: str, orig_path: str, vals: dict):
        if len(overlay) >= max_keys:
            return
        k = (hive_name, orig_path.lower())
        if k in seen:
            return
        seen.add(k)
        overlay.append({"hive": hive_name, "keyPath": orig_path, "values": vals})

    # 1. Explicit prefixes first (for subsystems & well-known apps)
    for hive_name, pref in explicit:
        hmap = hives.get(hive_name, {})
        for kl, (kp, vals) in hmap.items():
            if kl == pref or kl.startswith(pref + "\\"):
                add_key(hive_name, kp, vals)
                if len(overlay) >= max_keys:
                    return overlay

    if not tokens and not exes and not idir_win:
        return overlay

    def vals_mention(vals: dict) -> bool:
        for v in vals.values():
            d = v.get("data")
            if isinstance(d, str):
                dl = d.lower()
                if idir_win and idir_win in dl:
                    return True
                for ex in exes:
                    if ex in dl:
                        return True
        return False

    # 2. HKLM: Uninstall, App Paths, and SOFTWARE\<PublisherOrApp>\*
    hklm = hives.get("HKLM", {})
    for kl, (kp, vals) in hklm.items():
        if len(overlay) >= max_keys:
            break
        if kl.startswith("software\\microsoft\\windows\\currentversion\\uninstall\\"):
            sub = kl.split("\\")[5] if len(kl.split("\\")) > 5 else ""
            if any(t in sub for t in tokens) or vals_mention(vals):
                add_key("HKLM", kp, vals)
        elif kl.startswith("software\\microsoft\\windows\\currentversion\\app paths\\"):
            sub = kl.split("\\")[5] if len(kl.split("\\")) > 5 else ""
            if sub in exes or any(t in sub for t in tokens) or vals_mention(vals):
                add_key("HKLM", kp, vals)
        elif kl.startswith("software\\"):
            parts = kl.split("\\")
            if len(parts) >= 2:
                vendor = parts[1]
                sub2 = parts[2] if len(parts) >= 3 else ""
                if vendor != "microsoft" and vendor != "classes" and vendor != "policies":
                    if any(t == vendor or (len(t) >= 4 and t in vendor) for t in tokens):
                        add_key("HKLM", kp, vals)
                elif vendor == "microsoft" and sub2:
                    if any(t == sub2 or (len(t) >= 5 and t in sub2) for t in tokens):
                        add_key("HKLM", kp, vals)

    # 3. HKCU: Software\<PublisherOrApp>\* and CurrentVersion\Applets\<App>\*
    hkcu = hives.get("HKCU", {})
    for kl, (kp, vals) in hkcu.items():
        if len(overlay) >= max_keys:
            break
        if kl.startswith("software\\microsoft\\windows\\currentversion\\applets\\"):
            parts = kl.split("\\")
            if len(parts) >= 6 and any(t in parts[5] for t in tokens):
                add_key("HKCU", kp, vals)
        elif kl.startswith("software\\"):
            parts = kl.split("\\")
            if len(parts) >= 2:
                vendor = parts[1]
                sub2 = parts[2] if len(parts) >= 3 else ""
                if vendor != "microsoft" and vendor != "classes" and vendor != "policies":
                    if any(t == vendor or (len(t) >= 4 and t in vendor) for t in tokens):
                        add_key("HKCU", kp, vals)
                elif vendor == "microsoft" and sub2:
                    if any(t == sub2 or (len(t) >= 5 and t in sub2) for t in tokens):
                        add_key("HKCU", kp, vals)

    # 4. HKCR: ProgIDs and file extensions referencing app EXE or install path
    hkcr = hives.get("HKCR", {})
    matched_progids = set()
    for kl, (kp, vals) in hkcr.items():
        if len(overlay) >= max_keys:
            break
        if vals_mention(vals):
            add_key("HKCR", kp, vals)
            top = kl.split("\\", 1)[0]
            if top and not top.startswith("."):
                matched_progids.add(top)
    if matched_progids and len(overlay) < max_keys:
        for kl, (kp, vals) in hkcr.items():
            if len(overlay) >= max_keys:
                break
            if kl.startswith(".") and "\\" not in kl:
                default_val = vals.get("", {}).get("data")
                if isinstance(default_val, str) and default_val.lower() in matched_progids:
                    add_key("HKCR", kp, vals)

    overlay.sort(key=lambda x: (x["hive"], x["keyPath"].lower()))
    return overlay

# ============================================================
# App Normalization & Discovery Rules
# ============================================================
SKIP_PF_DIRS = {
    "common files", "uninstall information", "installshield installation information",
    "microsoft.net", "reference assemblies", "windowsupdate", "windows defender",
    "windows defender advanced threat protection", "windows portable devices",
    "msbuild", "windows nt", "accessories", "directx", "web publish",
    "the microsoft network", "microsoft", "windowsapps",
}

SKIP_TOP_DIRS = {
    "windows", "winnt", "winnt35", "dos", "drdos", "users", "documents and settings",
    "programdata", "program files", "program files (x86)", "recovery", "perflogs",
    "msocache", "intel", "drivers", "driver", "temp", "tmp", "recycled", "recycler",
    "system volume information", "$recycle.bin", "boot", "efi", "config.msi",
    "i386", "win32app", "win386", "system", "my documents", "downloaded program files",
    "msdos", "olddos", "backup", "setup", "vbe_driver", "pixelsuftdrv", "multimedia files",
    "webshare",
}

# Canonical mapping: lowercased directory name (or regex) -> (appId, displayName, category, regTokens)
CANONICAL_APP_RULES = [
    (r"^blender",                         "blender",              "Blender",                      "3d-graphics",   ["blender"]),
    (r"^gimp",                            "gimp",                 "GIMP",                         "graphics",      ["gimp", "gtk"]),
    (r"^freeciv",                         "freeciv",              "Freeciv",                      "games",         ["freeciv"]),
    (r"^xaos",                            "xaos",                 "XaoS",                         "graphics",      ["xaos"]),
    (r"^fasm",                            "fasm",                 "flat assembler (FASM)",        "development",   ["fasm"]),
    (r"^pov-?ray",                        "povray",               "POV-Ray for Windows",          "3d-graphics",   ["pov-ray", "povray"]),
    (r"^audacity$",                       "audacity",             "Audacity",                     "multimedia",    ["audacity"]),
    (r"^cavestory$",                      "cavestory",            "Cave Story",                   "games",         ["cavestory", "doukutsu"]),
    (r"^cinebench",                       "cinebench",            "Cinebench 2000",               "benchmark",     ["cinebench", "maxon"]),
    (r"^ida free$",                       "idafree",              "IDA Free",                     "development",   ["idafree", "datarescue", "hex-rays"]),
    (r"^inkscape$",                       "inkscape",             "Inkscape",                     "graphics",      ["inkscape"]),
    (r"^lynx$",                           "lynx",                 "Lynx Browser",                 "internet",      ["lynx"]),
    (r"^madonion",                        "madonion",             "MadOnion 3DMark",              "benchmark",     ["madonion", "3dmark"]),
    (r"^notepad\+\+$",                    "notepadpp",            "Notepad++",                    "editors",       ["notepad++"]),
    (r"^videolan$",                       "vlc",                  "VLC media player",             "multimedia",    ["videolan", "vlc"]),
    (r"^winzip$",                         "winzip",               "WinZip",                       "utilities",     ["winzip"]),
    (r"^winamp$",                         "winamp",               "Winamp",                       "multimedia",    ["winamp", "nullsoft"]),
    (r"^milkytracker$",                   "milkytracker",         "MilkyTracker",                 "multimedia",    ["milkytracker"]),
    (r"^nethack$",                        "nethack",              "NetHack",                      "games",         ["nethack"]),
    (r"^retrozilla",                      "retrozilla",           "RetroZilla (ProtoWeb)",        "internet",      ["retrozilla", "mozilla"]),
    (r"^kmforwin2k$",                     "kmforwin2k",           "K-Meleon",                     "internet",      ["k-meleon", "kmforwin2k"]),
    (r"^jasspa$",                         "jasspa",               "JASSPA MicroEmacs",            "editors",       ["jasspa", "microemacs"]),
    (r"^borland$",                        "borland",              "Borland Development Suite",    "development",   ["borland"]),
    (r"^javasoft$",                       "javasoft",             "JavaSoft JRE",                 "runtime",       ["javasoft"]),
    (r"^hpsw$",                           "hpsw",                 "HP Software",                  "utilities",     ["hpsw", "hewlett-packard"]),
    (r"^pce$",                            "pce",                  "PCE Emulator",                 "emulators",     ["pce"]),
    (r"^picoxt$",                         "picoxt",               "PicoXT",                       "emulators",     ["picoxt"]),
    (r"^atomicftp$",                      "atomicftp",            "AtomicFTP",                    "internet",      ["atomicftp"]),
    (r"^atomicweb$",                      "atomicweb",            "AtomicWeb",                    "internet",      ["atomicweb"]),
    (r"^hover$",                          "hover",                "Hover!",                       "games",         ["hover"]),
    (r"^superpi$",                        "superpi",              "Super PI",                     "benchmark",     ["superpi"]),
    (r"^devstudio$",                      "devstudio",            "Microsoft DevStudio",          "development",   ["devstudio", "visual studio", "msdev"]),
    (r"^microsoft office$",               "microsoft-office",     "Microsoft Office",             "office",        ["office", "winword", "excel", "powerpnt"]),
    (r"^movie maker$",                    "movie-maker",          "Windows Movie Maker",          "multimedia",    ["moviemaker", "movie maker"]),
    (r"^msn gaming zone$",                "msn-gaming-zone",      "MSN Gaming Zone",              "games",         ["gaming zone", "zone"]),
    (r"^messenger$",                      "messenger",            "MSN Messenger",                "internet",      ["messenger", "msmsgs"]),
    (r"^microsoft games$",                "microsoft-games",      "Microsoft Games",              "games",         ["microsoft games"]),
    (r"^(microsoft chat|chat)$",          "microsoft-chat",       "Microsoft Chat",               "internet",      ["microsoft chat", "cchat"]),
    (r"^microsoft frontpage express$",    "frontpage-express",    "Microsoft FrontPage Express",  "internet",      ["frontpage"]),
    (r"^microsoft netshow$",              "netshow",              "Microsoft NetShow",            "multimedia",    ["netshow"]),
    (r"^windows messaging$",              "windows-messaging",    "Windows Messaging",            "internet",      ["windows messaging", "exchange"]),
    (r"^everything$",                     "everything",           "Everything Search",            "utilities",     ["everything", "voidtools"]),
    (r"^foxit software$",                 "foxit",                "Foxit Reader",                 "office",        ["foxit"]),
    (r"^winrar$",                         "winrar",               "WinRAR",                       "utilities",     ["winrar"]),
    (r"^hashtab shell extension$",        "hashtab",              "HashTab Shell Extension",      "utilities",     ["hashtab", "implbits"]),
    (r"^oracle$",                         "oracle-java",          "Oracle Java / VirtualBox",     "runtime",       ["oracle"]),
    (r"^windows media player$",           "windows-media-player", "Windows Media Player",         "multimedia",    ["mediaplayer", "windows media", "wmplayer"]),
    (r"^windows photo viewer$",           "windows-photo-viewer", "Windows Photo Viewer",         "graphics",      ["photo viewer", "photoviewer"]),
    (r"^windows sidebar$",                "windows-sidebar",      "Windows Sidebar",              "shell",         ["sidebar"]),
    (r"^windows mail$",                   "windows-mail",         "Windows Mail",                 "internet",      ["windows mail", "winmail"]),
    (r"^(internet explorer|iexplore)$",   "internet-explorer",    "Internet Explorer",            "internet",      ["internet explorer", "iexplore"]),
    (r"^outlook express$",                "outlook-express",      "Outlook Express",              "internet",      ["outlook express", "msimn"]),
    (r"^netmeeting$",                     "netmeeting",           "Microsoft NetMeeting",         "internet",      ["netmeeting", "conferencing"]),
    (r"^plus!$",                          "plus",                 "Microsoft Plus!",              "themes",        ["plus!"]),
    (r"^real$",                           "real",                 "RealPlayer",                   "multimedia",    ["realnetworks", "realplayer"]),
    (r"^websvr$",                         "websvr",               "Personal Web Server",          "internet",      ["websvr", "w3svc"]),
    (r"^online services$",                "online-services",      "Online Services",              "internet",      ["online services"]),
    (r"^dev-cpp$",                        "dev-cpp",              "Dev-C++",                      "development",   ["dev-cpp", "devcpp"]),
    (r"^python20$",                       "python",               "Python 2.0",                   "development",   ["python"]),
    (r"^inferno$",                        "inferno",              "Inferno OS",                   "emulators",     ["inferno"]),
    (r"^vfp$",                            "vfp",                  "Visual FoxPro",                "development",   ["foxpro", "vfp"]),
    (r"^actor$",                          "actor",                "Actor for Windows",            "development",   ["actor"]),
    (r"^bowep$",                          "bowep",                "Best of Windows Entertainment Pack", "games",   ["bowep"]),
    (r"^vbados$",                         "vbados",               "VBA DOS",                      "development",   ["vbados"]),
    (r"^windowspowershell$",              "windows-powershell",   "Windows PowerShell",           "system-tools",  ["powershell"]),
    (r"^games$",                          "dos-games",            "DOS Games & Demos",            "games",         []),
]

CURATED_UWP_APPS = [
    ("Microsoft.WindowsTerminal_",      "windows-terminal",       "Windows Terminal",      "system-tools", ["windowsterminal"]),
    ("Microsoft.WindowsCalculator_",    "windows-calculator-uwp", "Windows Calculator",    "accessories",  ["windowscalculator"]),
    ("Microsoft.WindowsNotepad_",       "windows-notepad-uwp",    "Windows Notepad (UWP)", "accessories",  ["windowsnotepad"]),
    ("Microsoft.Paint_",                "windows-paint-uwp",      "Windows Paint (UWP)",   "accessories",  ["microsoft.paint"]),
    ("Microsoft.MicrosoftStickyNotes_", "windows-sticky-notes",   "Sticky Notes",          "accessories",  ["stickynotes"]),
    ("Microsoft.ScreenSketch_",         "windows-snipping-tool",  "Snipping Tool",         "accessories",  ["screensketch"]),
    ("Microsoft.WindowsCamera_",        "windows-camera",         "Windows Camera",        "multimedia",   ["windowscamera"]),
]

BUILTIN_APPS = [
    ("notepad",  "Notepad",                 "accessories",  ["notepad.exe"],                 ["notepad.hlp", "notepad.chm"],               ["notepad"]),
    ("calc",     "Calculator",              "accessories",  ["calc.exe"],                    ["calc.hlp", "calc.chm"],                     ["calc"]),
    ("mspaint",  "Paint",                   "accessories",  ["mspaint.exe", "pbrush.exe"],   ["mspaint.hlp", "mspaint.chm", "pbrush.hlp"], ["mspaint", "paint", "pbrush"]),
    ("wordpad",  "WordPad",                 "accessories",  ["wordpad.exe", "write.exe"],    ["wordpad.hlp", "wordpad.chm", "mfc42u.dll"], ["wordpad", "write"]),
    ("charmap",  "Character Map",           "accessories",  ["charmap.exe"],                 ["charmap.hlp", "charmap.chm"],               ["charmap"]),
    ("mplay32",  "Media Player",            "multimedia",   ["mplay32.exe", "mplayer.exe"],  ["mplay32.hlp", "mplayer.hlp"],               ["mplay32", "mplayer"]),
    ("dxdiag",   "DirectX Diagnostic Tool", "system-tools", ["dxdiag.exe"],                  ["dxdiag.chm", "dxdiagn.dll"],                ["dxdiag", "directx diagnostic tool"]),
    ("taskmgr",  "Task Manager",            "system-tools", ["taskmgr.exe", "taskman.exe"],  ["taskmgr.hlp", "taskmgr.chm"],               ["taskmgr", "taskmanager"]),
    ("winver",   "About Windows",           "system-tools", ["winver.exe"],                  [],                                           ["winver"]),
    ("regedit",  "Registry Editor",         "system-tools", ["regedit.exe", "regedt32.exe"], ["regedit.hlp", "regedit.chm"],               ["regedit", "regedt32"]),
    ("sol",      "Solitaire",               "games",        ["sol.exe"],                     ["cards.dll", "sol.hlp", "sol.chm"],          ["solitaire"]),
    ("winmine",  "Minesweeper",             "games",        ["winmine.exe"],                 ["winmine.hlp", "winmine.chm"],               ["winmine", "minesweeper"]),
    ("freecell", "FreeCell",                "games",        ["freecell.exe"],                ["cards.dll", "freecell.hlp", "freecell.chm"],["freecell"]),
    ("mshearts", "Hearts",                  "games",        ["mshearts.exe"],                ["cards.dll", "mshearts.hlp", "mshearts.chm"],["mshearts", "hearts"]),
    ("spider",   "Spider Solitaire",        "games",        ["spider.exe"],                  ["cards.dll", "spider.hlp", "spider.chm"],    ["spider"]),
    ("pinball",  "3D Pinball Space Cadet",  "games",        ["pinball.exe"],                 [],                                           ["pinball"]),
    ("explorer", "Windows Explorer",        "shell",        ["explorer.exe", "progman.exe"], ["explorer.scf"],                             ["explorer"]),
    ("cmd",      "Command Prompt",          "system-tools", ["cmd.exe", "command.com"],      [],                                           ["command processor", "console"]),
    ("sndrec32", "Sound Recorder",          "multimedia",   ["sndrec32.exe", "soundrec.exe"],["sndrec32.hlp", "sndrec32.chm"],             ["sndrec32", "soundrec"]),
    ("sndvol32", "Volume Control",          "multimedia",   ["sndvol32.exe", "sndvol.exe"],  ["sndvol32.hlp", "sndvol32.chm"],             ["sndvol32", "volume control"]),
    ("hypertrm", "HyperTerminal",           "internet",     ["hypertrm.exe", "terminal.exe"],["hypertrm.dll", "hticons.dll", "hypertrm.hlp"],["hyperterminal", "hypertrm"]),
]

SUBSYSTEM_SPECS = [
    {
        "appId": "windows-shell",
        "displayName": "Windows Shell & Desktop",
        "category": "subsystem",
        "exactNames": {
            "explorer.exe", "dwm.exe", "uxtheme.dll", "themeui.dll", "shell32.dll",
            "shdocvw.dll", "browseui.dll", "explorerframe.dll", "shcore.dll",
            "dwmapi.dll", "basebrd.dll", "progman.exe", "winfile.exe",
        },
        "exts": {".msstyles", ".theme"},
        "dirPrefixes": [],
        "regPrefixes": [
            ("HKLM", "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon"),
            ("HKLM", "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer"),
            ("HKCU", "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer"),
            ("HKCU", "Software\\Microsoft\\Windows\\CurrentVersion\\ThemeManager"),
        ],
    },
    {
        "appId": "windows-accessories",
        "displayName": "Windows Accessories Suite",
        "category": "subsystem",
        "exactNames": {
            "notepad.exe", "mspaint.exe", "pbrush.exe", "wordpad.exe", "write.exe",
            "calc.exe", "charmap.exe", "sndrec32.exe", "soundrec.exe", "sndvol32.exe",
            "sndvol.exe", "mplay32.exe", "mplayer.exe", "hypertrm.exe", "terminal.exe",
            "clipbrd.exe", "clock.exe", "cardfile.exe", "calendar.exe", "osk.exe",
            "snippingtool.exe", "stikynot.exe", "hypertrm.dll", "hticons.dll",
            "notepad.hlp", "calc.hlp", "mspaint.hlp", "wordpad.hlp", "charmap.hlp",
        },
        "exts": set(),
        "dirPrefixes": ["program files/accessories/"],
        "regPrefixes": [
            ("HKCU", "Software\\Microsoft\\Windows\\CurrentVersion\\Applets"),
            ("HKCU", "Software\\Microsoft\\Notepad"),
            ("HKCU", "Software\\Microsoft\\Calc"),
        ],
    },
    {
        "appId": "windows-games",
        "displayName": "Windows Classic Games Collection",
        "category": "subsystem",
        "exactNames": {
            "sol.exe", "winmine.exe", "freecell.exe", "mshearts.exe", "spider.exe",
            "pinball.exe", "reversi.exe", "cards.dll",
            "sol.hlp", "winmine.hlp", "freecell.hlp", "mshearts.hlp", "spider.hlp",
        },
        "exts": set(),
        "dirPrefixes": [
            "program files/windows nt/pinball/",
            "program files/hover/",
            "program files/microsoft games/",
            "program files/msn gaming zone/",
        ],
        "regPrefixes": [
            ("HKLM", "SOFTWARE\\Microsoft\\Plus!\\Pinball"),
            ("HKCU", "Software\\Microsoft\\Windows\\CurrentVersion\\Applets\\Hearts"),
            ("HKCU", "Software\\Microsoft\\Windows\\CurrentVersion\\Applets\\FreeCell"),
            ("HKCU", "Software\\Microsoft\\Windows\\CurrentVersion\\Applets\\Solitaire"),
            ("HKCU", "Software\\Microsoft\\Winmine"),
            ("HKLM", "SOFTWARE\\Microsoft\\Microsoft Games"),
        ],
    },
    {
        "appId": "windows-system-tools",
        "displayName": "Windows System Tools",
        "category": "subsystem",
        "exactNames": {
            "taskmgr.exe", "taskman.exe", "regedit.exe", "regedt32.exe", "dxdiag.exe",
            "winver.exe", "cmd.exe", "command.com", "control.exe", "msconfig.exe",
            "msinfo32.exe", "sysedit.exe", "cleanmgr.exe", "defrag.exe", "chkdsk.exe",
            "perfmon.exe", "eventvwr.exe", "mmc.exe",
        },
        "exts": {".cpl"},
        "dirPrefixes": [],
        "regPrefixes": [
            ("HKLM", "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"),
            ("HKLM", "SOFTWARE\\Microsoft\\Command Processor"),
            ("HKCU", "Console"),
            ("HKCU", "Software\\Microsoft\\Windows\\CurrentVersion\\Applets\\Regedit"),
            ("HKCU", "Software\\Microsoft\\DirectX Diagnostic Tool"),
        ],
    },
    {
        "appId": "windows-multimedia",
        "displayName": "Windows Multimedia Suite",
        "category": "subsystem",
        "exactNames": {
            "wmplayer.exe", "mplay32.exe", "mplayer.exe", "moviemk.exe",
            "sndrec32.exe", "soundrec.exe", "sndvol32.exe", "sndvol.exe",
            "cdplayer.exe", "wmp.dll", "wmpcore.dll", "wmpui.dll", "wmploc.dll",
        },
        "exts": set(),
        "dirPrefixes": [
            "program files/windows media player/",
            "program files/movie maker/",
        ],
        "regPrefixes": [
            ("HKLM", "SOFTWARE\\Microsoft\\MediaPlayer"),
            ("HKCU", "Software\\Microsoft\\MediaPlayer"),
            ("HKCU", "Software\\Microsoft\\MovieMaker"),
            ("HKLM", "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\MCI32"),
        ],
    },
    {
        "appId": "windows-internet",
        "displayName": "Windows Internet & Communications",
        "category": "subsystem",
        "exactNames": {"iexplore.exe", "msimn.exe", "conf.exe"},
        "exts": set(),
        "dirPrefixes": [
            "iexplore/",
            "program files/internet explorer/",
            "program files/outlook express/",
            "program files/netmeeting/",
            "program files/microsoft chat/",
            "program files/chat/",
            "program files/microsoft frontpage express/",
        ],
        "regPrefixes": [
            ("HKLM", "SOFTWARE\\Microsoft\\Internet Explorer"),
            ("HKCU", "Software\\Microsoft\\Internet Explorer"),
            ("HKLM", "SOFTWARE\\Microsoft\\Outlook Express"),
            ("HKCU", "Identities"),
            ("HKLM", "SOFTWARE\\Microsoft\\Conferencing"),
            ("HKCU", "Software\\Microsoft\\Conferencing"),
        ],
    },
    {
        "appId": "windows-themes-cursors",
        "displayName": "Windows Themes, Cursors & System Sounds",
        "category": "subsystem",
        "exactNames": set(),
        "exts": {".msstyles", ".theme", ".cur", ".ani"},
        "dirPrefixes": [
            "windows/media/",
            "winnt/media/",
            "windows/cursors/",
            "winnt/cursors/",
            "windows/resources/themes/",
        ],
        "regPrefixes": [
            ("HKCU", "Control Panel\\Cursors"),
            ("HKCU", "Control Panel\\Colors"),
            ("HKCU", "Control Panel\\Desktop"),
            ("HKCU", "AppEvents"),
            ("HKCU", "Software\\Microsoft\\Windows\\CurrentVersion\\ThemeManager"),
        ],
    },
    {
        "appId": "dos-shell",
        "displayName": "DOS Shell & Classic Tools",
        "category": "shell",
        "osFamilies": {"dos", "win16", "win9x"},
        "exactNames": {
            "command.com", "autoexec.bat", "config.sys", "edit.com", "qbasic.exe",
            "debug.exe", "debug.com", "mem.exe", "doskey.com", "more.com",
            "sort.exe", "find.exe", "attrib.exe", "xcopy.exe", "tree.com",
            "fc.exe", "format.com", "chkdsk.exe", "scandisk.exe", "choice.com",
            "ansi.sys", "himem.sys", "emm386.exe",
        },
        "exts": set(),
        "dirPrefixes": [],
        "regPrefixes": [],
    },
]

CATEGORY_MENU_LABEL = {
    "3d-graphics": "Graphics",
    "graphics": "Graphics",
    "games": "Games",
    "development": "Development",
    "multimedia": "Multimedia",
    "internet": "Internet",
    "editors": "Editors",
    "utilities": "Utilities",
    "office": "Office",
    "benchmark": "Benchmarks",
    "emulators": "Emulators",
    "runtime": "Runtimes",
    "accessories": "Accessories",
    "system-tools": "System Tools",
    "shell": "Shell & Tools",
    "themes": "Themes & Plus!",
    "subsystem": "Windows Subsystems",
    "installed": "Programs",
}

OS_START_MENU_ROOT = {
    "msdos": "MS-DOS",
    "drdos9": "DR-DOS 9",
    "win2": "Windows 2.0 Apps",
    "win30": "Windows 3.0 Apps",
    "win31": "Windows 3.1 Apps",
    "winnt31": "Windows NT 3.1 Apps",
    "winnt351": "Windows NT 3.51 Apps",
    "win95": "Windows 95 Apps",
    "win98": "Windows 98 Apps",
    "winme": "Windows ME Apps",
    "winnt4": "Windows NT 4.0 Apps",
    "win2k": "Windows 2000 Apps",
    "winxp": "Windows XP Apps",
    "win7": "Windows 7 Apps",
    "win81": "Windows 8.1 Apps",
    "win10": "Windows 10 Apps",
    "win11": "Windows 11 Apps",
}

def index_start_menu_shortcuts(files: list) -> list:
    """Extract (lnk_stem_lower, subfolder_segments_list) from Start Menu/Programs."""
    entries = []
    for _, fpath, _ in files:
        pl = fpath.lower()
        idx = pl.find("start menu/programs/")
        if idx < 0:
            continue
        if not (pl.endswith(".lnk") or pl.endswith(".pif")):
            continue
        tail = fpath[idx + len("start menu/programs/"):]
        parts = [p for p in tail.split("/") if p]
        if not parts:
            continue
        stem = os.path.splitext(parts[-1])[0].lower()
        folders = parts[:-1]
        entries.append((stem, folders))
    return entries

def resolve_start_menu_path(os_id: str, category: str, app_id: str, display_name: str, exe_names: list, sm_entries: list) -> list:
    root = OS_START_MENU_ROOT.get(os_id, f"{os_id} Apps")
    if app_id == "dos-shell":
        return [root, "Shell & Tools"]
    # Try matching real Start Menu .lnk shortcuts
    cand_tokens = set()
    cand_tokens.add(app_id.replace("-", " "))
    cand_tokens.add(display_name.lower())
    for ex in exe_names:
        stem = os.path.splitext(ex.lower())[0]
        if len(stem) >= 3:
            cand_tokens.add(stem)
    for stem, folders in sm_entries:
        if folders and any(t == stem or (len(t) >= 4 and t in stem) for t in cand_tokens):
            return [root] + folders[:2]
    # Windows 3.0 / 3.1 classic Program Manager groups
    if os_id in ("win30", "win31", "win2"):
        if category == "games":
            return [root, "Games"]
        if category in ("accessories", "multimedia", "editors"):
            return [root, "Accessories"]
        return [root, "Main"]
    return [root, CATEGORY_MENU_LABEL.get(category, "Programs")]

BLENDER_COMPANION_EXACT = {
    ".bkey", ".bbkey", ".b.blend", ".bfs", ".blender",
    "glut32.dll", "sdl.dll", "gnu_gettext.dll",
}

def find_blender_companions(files: list, existing_paths_lower: set) -> list:
    """Scan C:/, WINNT, WINDOWS, Documents and Settings, Users for Blender dotfiles and DLLs."""
    extras = []
    for ino, fpath, size in files:
        if size <= 0 or size > 16 * 1024 * 1024:
            continue
        pl = fpath.lower()
        if pl in existing_paths_lower:
            continue
        bn = pl.rsplit("/", 1)[-1]
        is_dot = bn in (".bkey", ".bbkey", ".b.blend", ".bfs", ".blender")
        is_dll = bn in ("glut32.dll", "sdl.dll", "gnu_gettext.dll") or re.match(r"^python\d+\.dll$", bn)
        if not (is_dot or is_dll):
            continue
        parts = pl.split("/")
        if is_dot:
            if len(parts) <= 4 and (len(parts) == 1 or parts[0] in ("winnt", "windows", "documents and settings", "users", "program files")):
                extras.append((ino, fpath, fpath, size, fpath))
                existing_paths_lower.add(pl)
        elif is_dll:
            if len(parts) <= 3 and parts[0] in ("winnt", "windows"):
                extras.append((ino, fpath, fpath, size, fpath))
                existing_paths_lower.add(pl)
    return extras

def normalize_app_dir(dirname: str):
    dl = dirname.lower().strip()
    for pat, app_id, display, cat, tokens in CANONICAL_APP_RULES:
        if re.match(pat, dl):
            return app_id, display, cat, tokens
    slug = re.sub(r"[^a-z0-9]+", "-", dl).strip("-")
    if not slug:
        return None
    return slug, dirname, "installed", [dl]

def guess_version_label(dirname: str, os_id: str) -> str:
    m = re.search(r"(\d+\.\d+(?:\.\d+)?)", dirname)
    if m:
        return m.group(1)
    m = re.search(r"(\d{3,})", dirname)
    if m:
        digits = m.group(1)
        if len(digits) == 3:
            return f"{digits[0]}.{digits[1:]}"
        return digits
    return os_id

def pick_entrypoint(files_meta: list, preferred_exes: list = None) -> str:
    exes = [f for f in files_meta if f["role"] == "exe"]
    if not exes:
        return files_meta[0]["relPath"] if files_meta else ""
    if preferred_exes:
        prefs = [p.lower() for p in preferred_exes]
        for p in prefs:
            for f in exes:
                if os.path.basename(f["relPath"]).lower() == p:
                    return f["relPath"]
    # Filter out obvious uninstallers/helpers
    non_uninst = [
        f for f in exes
        if not any(bad in os.path.basename(f["relPath"]).lower() for bad in ("unins", "uninst", "setup", "install", "helper", "crash", "updater"))
    ]
    pool = non_uninst or exes
    # Prefer shallowest depth, then largest size
    pool.sort(key=lambda f: (f["relPath"].count("/"), -f["size"]))
    return pool[0]["relPath"]

def write_json_and_br(path: str, obj) -> tuple:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    raw = json.dumps(obj, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    with open(path, "wb") as f:
        f.write(raw)
    comp = brotli_compress(raw, quality=8, lgwin=24)
    with open(path + ".br", "wb") as f:
        f.write(comp)
    return len(raw), len(comp)

def main():
    t_start = time.time()
    os.makedirs(OUT_DIR, exist_ok=True)

    # 1. Scan all 17 OS images with fls once and load their registries
    os_files = {}     # os_id -> (img_path, offset, files_list, wof_ads)
    os_hives = {}     # os_id -> hives dict
    os_start_menus = {}  # os_id -> list of (lnk_stem, folders)

    print("[phase 1] Scanning disk images and parsing binary registry hives...")
    for ed in EDITIONS:
        os_id = ed["id"]
        img_path = os.path.join(IMG_ROOT, ed["image"])
        if not os.path.exists(img_path):
            print(f"  [SKIP] {os_id}: missing {img_path}", file=sys.stderr)
            continue
        files, wof_ads = fls_list_files(img_path, ed["offset"])
        os_files[os_id] = (img_path, ed["offset"], files, wof_ads)
        os_start_menus[os_id] = index_start_menu_shortcuts(files)
        hives = load_os_registries(os_id)
        os_hives[os_id] = hives
        hcnt = sum(len(v) for v in hives.values())
        print(f"  {os_id:10s}: {len(files):6d} files | {hcnt:6d} registry keys | {len(os_start_menus[os_id]):3d} Start Menu shortcuts")

    # 2. Discover all packages: installed apps, curated UWP apps, built-in apps, subsystems
    # packages[appId] = {
    #   appId, displayName, category, kind, regTokens, regPrefixes, preferredExes,
    #   versions: [ { versionId, osId, osName, versionLabel, installDir, items: [(ino, origPath, relPath, size)] } ]
    # }
    packages = {}

    def ensure_pkg(app_id, display_name, category, kind, reg_tokens=None, reg_prefixes=None, preferred_exes=None):
        if app_id not in packages:
            packages[app_id] = {
                "appId": app_id,
                "displayName": display_name,
                "category": category,
                "kind": kind,
                "regTokens": list(reg_tokens or []),
                "regPrefixes": list(reg_prefixes or []),
                "preferredExes": list(preferred_exes or []),
                "versions": [],
            }
        return packages[app_id]

    print("\n[phase 2] Discovering installed programs, built-in apps, and cross-version subsystems...")

    # 2a. Installed apps from Program Files, Program Files (x86), WindowsApps, and top-level non-system dirs
    for ed in EDITIONS:
        os_id = ed["id"]
        if os_id not in os_files:
            continue
        _, _, files, _ = os_files[os_id]
        # Group files by candidate install directory
        dir_groups = collections.defaultdict(list)  # (group_key, install_dir, dirname) -> [(ino, path, rel, size)]
        uwp_groups = collections.defaultdict(list)

        for ino, fpath, size in files:
            if size <= 0 or size > 32 * 1024 * 1024:
                continue
            parts = fpath.split("/")
            if len(parts) < 2:
                continue
            top_l = parts[0].lower()
            if top_l in ("program files", "program files (x86)"):
                if len(parts) < 3:
                    continue
                sub = parts[1]
                sub_l = sub.lower()
                if sub_l == "windowsapps" and len(parts) >= 4:
                    uwp_dir = parts[2]
                    for pref, aid, disp, cat, toks in CURATED_UWP_APPS:
                        if uwp_dir.startswith(pref):
                            install_dir = f"{parts[0]}/{parts[1]}/{uwp_dir}"
                            rel = "/".join(parts[3:])
                            uwp_groups[(aid, disp, cat, tuple(toks), install_dir, uwp_dir)].append((ino, fpath, rel, size))
                            break
                    continue
                if sub_l in SKIP_PF_DIRS:
                    continue
                install_dir = f"{parts[0]}/{sub}"
                rel = "/".join(parts[2:])
                dir_groups[(install_dir, sub)].append((ino, fpath, rel, size))
            elif top_l not in SKIP_TOP_DIRS:
                install_dir = parts[0]
                rel = "/".join(parts[1:])
                dir_groups[(install_dir, parts[0])].append((ino, fpath, rel, size))

        # Register discovered Program Files / top-level apps
        for (install_dir, dirname), items in sorted(dir_groups.items()):
            # Require at least one executable/dll/script/game file or known rule
            has_bin = any(os.path.splitext(r.lower())[1] in (".exe", ".com", ".dll", ".bat", ".cpl") for _, _, r, _ in items)
            if not has_bin and dirname.lower() not in ("games", "demos"):
                continue
            norm = normalize_app_dir(dirname)
            if not norm:
                continue
            app_id, display_name, category, reg_tokens = norm
            pkg = ensure_pkg(app_id, display_name, category, "installed", reg_tokens=reg_tokens)
            vlabel = guess_version_label(dirname, os_id)
            vid = f"{os_id}-{vlabel}" if vlabel != os_id else os_id
            # Deduplicate versionId if same OS has both PF and PF(x86)
            existing_vids = {v["versionId"] for v in pkg["versions"]}
            if vid in existing_vids:
                if "(x86)" in install_dir.lower():
                    vid = f"{vid}-x86"
                else:
                    vid = f"{vid}-{len(existing_vids) + 1}"
            ver_items = [(ino, fp, rel, sz, None) for ino, fp, rel, sz in items]
            if app_id == "blender":
                existing_pl = {fp.lower() for _, fp, _, _, _ in ver_items}
                ver_items.extend(find_blender_companions(files, existing_pl))
            pkg["versions"].append({
                "versionId": vid,
                "osId": os_id,
                "osName": ed["osName"],
                "versionLabel": vlabel,
                "installDir": install_dir,
                "items": ver_items,
            })

        # Register curated UWP apps
        for (aid, disp, cat, toks, install_dir, uwp_dir), items in sorted(uwp_groups.items()):
            pkg = ensure_pkg(aid, disp, cat, "installed", reg_tokens=list(toks))
            vlabel = guess_version_label(uwp_dir, os_id)
            pkg["versions"].append({
                "versionId": os_id,
                "osId": os_id,
                "osName": ed["osName"],
                "versionLabel": vlabel,
                "installDir": install_dir,
                "items": [(ino, fp, rel, sz, None) for ino, fp, rel, sz in items],
            })

    # 2b. Core Built-in Windows Apps across all 17 OSes
    for app_id, display_name, category, exe_names, extra_names, reg_tokens in BUILTIN_APPS:
        pkg = ensure_pkg(app_id, display_name, category, "builtin", reg_tokens=reg_tokens, preferred_exes=exe_names)
        target_set = set(exe_names) | set(extra_names)
        for ed in EDITIONS:
            os_id = ed["id"]
            if os_id not in os_files:
                continue
            _, _, files, _ = os_files[os_id]
            matched = []
            seen_rel = set()
            for ino, fpath, size in files:
                if size <= 0 or size > 24 * 1024 * 1024:
                    continue
                pl = fpath.lower()
                if any(s in pl for s in ("/winsxs/", "/servicing/", "/installer/", "/driverstore/", "/softwaredistribution/")):
                    continue
                bn = pl.rsplit("/", 1)[-1]
                # Special handling for pinball folder
                if app_id == "pinball" and "program files/windows nt/pinball/" in pl:
                    if pl not in seen_rel:
                        seen_rel.add(pl)
                        matched.append((ino, fpath, fpath, size))
                    continue
                if bn in target_set:
                    parts = pl.split("/")
                    if len(parts) <= 3 and parts[0] in ("windows", "winnt", "winnt35", "dos", "drdos", "program files"):
                        if pl not in seen_rel:
                            seen_rel.add(pl)
                            matched.append((ino, fpath, fpath, size))
                    elif len(parts) == 1:
                        if pl not in seen_rel:
                            seen_rel.add(pl)
                            matched.append((ino, fpath, fpath, size))
            # Only include OS version if at least one primary EXE is present
            has_primary = any(os.path.basename(r.lower()) in exe_names for _, _, r, _ in matched)
            if has_primary:
                pkg["versions"].append({
                    "versionId": os_id,
                    "osId": os_id,
                    "osName": ed["osName"],
                    "versionLabel": ed["osName"],
                    "installDir": "",
                    "items": [(ino, fp, rel, sz, None) for ino, fp, rel, sz in matched],
                })

    # 2c. Cross-Version Subsystem / Feature Packages across ALL 17 OSes
    for spec in SUBSYSTEM_SPECS:
        pkg = ensure_pkg(
            spec["appId"], spec["displayName"], spec["category"], "subsystem",
            reg_prefixes=spec["regPrefixes"],
        )
        exact_names = spec["exactNames"]
        exts = spec["exts"]
        dir_prefixes = spec["dirPrefixes"]
        allowed_families = spec.get("osFamilies")
        for ed in EDITIONS:
            os_id = ed["id"]
            if os_id not in os_files:
                continue
            if allowed_families and ed["family"] not in allowed_families:
                continue
            _, _, files, _ = os_files[os_id]
            matched = []
            seen_rel = set()
            for ino, fpath, size in files:
                if size <= 0 or size > 24 * 1024 * 1024:
                    continue
                pl = fpath.lower()
                if any(s in pl for s in ("/winsxs/", "/servicing/", "/installer/", "/driverstore/", "/softwaredistribution/", "/catroot", "/mui/")):
                    continue
                bn = pl.rsplit("/", 1)[-1]
                ext = os.path.splitext(bn)[1]
                parts = pl.split("/")
                keep = False
                if bn in exact_names and (len(parts) <= 4):
                    if parts[0] in ("windows", "winnt", "winnt35", "dos", "drdos", "program files", "program files (x86)", "iexplore") or len(parts) == 1:
                        keep = True
                if not keep and exts and ext in exts:
                    if parts[0] in ("windows", "winnt", "winnt35", "program files"):
                        keep = True
                if not keep and dir_prefixes:
                    for dp in dir_prefixes:
                        if pl.startswith(dp):
                            keep = True
                            break
                if keep and pl not in seen_rel:
                    seen_rel.add(pl)
                    matched.append((ino, fpath, fpath, size))
            if matched:
                pkg["versions"].append({
                    "versionId": os_id,
                    "osId": os_id,
                    "osName": ed["osName"],
                    "versionLabel": ed["osName"],
                    "installDir": "",
                    "items": [(ino, fp, rel, sz, None) for ino, fp, rel, sz in matched],
                })

    # Filter if --apps was passed
    app_ids = sorted(packages.keys())
    if APP_FILTER:
        app_ids = [aid for aid in app_ids if aid in APP_FILTER]

    print(f"Discovered {len(app_ids)} portable packages to build.")

    # 3. Build each package one at a time to keep RAM usage low on edge
    print("\n[phase 3] Extracting files, deduplicating by SHA-256, overlaying registry hives, compressing .vapp.br...")
    index_apps = {}
    total_raw_all = 0
    total_br_all = 0
    total_versions_all = 0
    total_file_refs_all = 0
    total_unique_files_all = 0
    total_reg_keys_all = 0
    subsystem_count = 0

    for idx, app_id in enumerate(app_ids, 1):
        pkg = packages[app_id]
        if not pkg["versions"]:
            continue
        t_pkg = time.time()
        unique_blobs = bytearray()
        sha_to_offset = {}
        versions_manifest = []
        versions_summary = []
        pkg_file_refs = 0
        pkg_reg_keys = 0
        os_ids_seen = []

        for ver in pkg["versions"]:
            os_id = ver["osId"]
            img_path, offset, _, wof_ads = os_files[os_id]
            items = ver["items"]

            # Parallel icat reads within this version
            def _read_item(it):
                ino, orig_path, rel_path, sz, target_path = it
                try:
                    raw = read_file_from_img(img_path, offset, ino, sz, wof_ads)
                    return (rel_path, target_path, raw)
                except Exception:
                    return (rel_path, target_path, None)

            read_results = []
            with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
                for res in ex.map(_read_item, items):
                    if res[2] is not None:
                        read_results.append(res)

            # Sort deterministically for optimal Brotli dictionary locality
            read_results.sort(key=lambda x: (os.path.splitext(x[0].lower())[1], x[0].lower()))

            files_meta = []
            configs = []
            exe_names = []
            ver_raw_bytes = 0

            for rel_path, target_path, raw in read_results:
                sha = hashlib.sha256(raw).hexdigest()
                if sha in sha_to_offset:
                    vapp_off = sha_to_offset[sha]
                else:
                    vapp_off = len(unique_blobs)
                    sha_to_offset[sha] = vapp_off
                    unique_blobs.extend(raw)
                role = classify_file_role(rel_path)
                fmeta = {
                    "relPath": rel_path,
                    "size": len(raw),
                    "sha256": sha,
                    "vappOffset": vapp_off,
                    "role": role,
                }
                if target_path is not None:
                    fmeta["targetPath"] = target_path
                if role in ("exe", "dll"):
                    em = parse_exe_meta(raw, rel_path.lower())
                    if em:
                        fmeta.update(em)
                    if role == "exe":
                        exe_names.append(os.path.basename(rel_path))
                if role == "config":
                    configs.append(target_path if target_path is not None else rel_path)
                files_meta.append(fmeta)
                ver_raw_bytes += len(raw)

            if not files_meta:
                continue

            entrypoint = pick_entrypoint(files_meta, pkg["preferredExes"])
            ep_meta = next((f for f in files_meta if f["relPath"] == entrypoint), files_meta[0])

            # Extract affiliated registry keys from this OS's binary hives
            reg_overlay = extract_registry_overlay_for_app(
                os_hives.get(os_id, {}),
                match_tokens=pkg["regTokens"],
                exe_names=exe_names[:24],
                install_dir=ver["installDir"],
                explicit_prefixes=pkg["regPrefixes"],
                max_keys=400 if pkg["kind"] == "subsystem" else 250,
            )

            v_label = ep_meta.get("fileVersion") or ep_meta.get("productVersion") or ver["versionLabel"]
            v_arch = ep_meta.get("arch") or EDITION_MAP[os_id]["arch"]
            sm_path = resolve_start_menu_path(
                os_id, pkg["category"], app_id, pkg["displayName"], exe_names, os_start_menus.get(os_id, []),
            )

            versions_manifest.append({
                "versionId": ver["versionId"],
                "osId": os_id,
                "osName": ver["osName"],
                "versionLabel": v_label,
                "installDir": ver["installDir"],
                "entrypoint": entrypoint,
                "arch": v_arch,
                "startMenuPath": sm_path,
                "fileVersion": ep_meta.get("fileVersion"),
                "productVersion": ep_meta.get("productVersion"),
                "fileCount": len(files_meta),
                "rawBytes": ver_raw_bytes,
                "files": files_meta,
                "configs": configs,
                "registryOverlay": reg_overlay,
            })

            versions_summary.append({
                "versionId": ver["versionId"],
                "osId": os_id,
                "osName": ver["osName"],
                "versionLabel": v_label,
                "installDir": ver["installDir"],
                "entrypoint": entrypoint,
                "arch": v_arch,
                "startMenuPath": sm_path,
                "fileCount": len(files_meta),
                "rawBytes": ver_raw_bytes,
                "registryKeyCount": len(reg_overlay),
            })

            pkg_file_refs += len(files_meta)
            pkg_reg_keys += len(reg_overlay)
            if os_id not in os_ids_seen:
                os_ids_seen.append(os_id)

        if not versions_manifest:
            continue

        # Compress solid .vapp.br archive (quality 6 for very large >40MiB packs, quality 8 otherwise)
        vapp_raw_bytes = len(unique_blobs)
        vapp_sha = hashlib.sha256(unique_blobs).hexdigest()
        br_q = 6 if vapp_raw_bytes > 40 * 1024 * 1024 else 8
        vapp_comp = brotli_compress(bytes(unique_blobs), quality=br_q, lgwin=24)
        vapp_br_bytes = len(vapp_comp)
        del unique_blobs

        vapp_path = os.path.join(OUT_DIR, f"{app_id}.vapp.br")
        with open(vapp_path, "wb") as f:
            f.write(vapp_comp)
        del vapp_comp

        ratio = round(vapp_raw_bytes / vapp_br_bytes, 2) if vapp_br_bytes else 1.0
        vapp_url = f"{BASE_URL}/{app_id}.vapp.br"
        manifest_url = f"{BASE_URL}/{app_id}.manifest.json.br"

        top_sm_path = versions_summary[-1]["startMenuPath"]
        manifest_obj = {
            "schemaVersion": 1,
            "appId": app_id,
            "displayName": pkg["displayName"],
            "category": pkg["category"],
            "kind": pkg["kind"],
            "startMenuPath": top_sm_path,
            "vappUrl": vapp_url,
            "vappSha256": vapp_sha,
            "vappRawBytes": vapp_raw_bytes,
            "vappBrBytes": vapp_br_bytes,
            "compressionRatio": ratio,
            "uniqueFileCount": len(sha_to_offset),
            "versions": versions_manifest,
        }
        write_json_and_br(os.path.join(OUT_DIR, f"{app_id}.manifest.json"), manifest_obj)

        index_apps[app_id] = {
            "appId": app_id,
            "displayName": pkg["displayName"],
            "category": pkg["category"],
            "kind": pkg["kind"],
            "startMenuPath": top_sm_path,
            "versions": versions_summary,
            "versionCount": len(versions_summary),
            "osIds": os_ids_seen,
            "vappBrBytes": vapp_br_bytes,
            "vappRawBytes": vapp_raw_bytes,
            "compressionRatio": ratio,
            "manifestUrl": manifest_url,
            "vappUrl": vapp_url,
            "registryKeyCount": pkg_reg_keys,
            "fileCount": pkg_file_refs,
            "uniqueFileCount": len(sha_to_offset),
        }

        total_raw_all += vapp_raw_bytes
        total_br_all += vapp_br_bytes
        total_versions_all += len(versions_summary)
        total_file_refs_all += pkg_file_refs
        total_unique_files_all += len(sha_to_offset)
        total_reg_keys_all += pkg_reg_keys
        if pkg["kind"] == "subsystem":
            subsystem_count += 1

        print(
            f"  [{idx:3d}/{len(app_ids):3d}] {app_id:24s} ({pkg['kind']:9s}) "
            f"v={len(versions_summary):2d} files={pkg_file_refs:5d} (uniq={len(sha_to_offset):5d}) "
            f"reg={pkg_reg_keys:4d} | {vapp_raw_bytes/1048576:6.2f} -> {vapp_br_bytes/1048576:5.2f} MiB "
            f"({ratio:4.2f}x) [{time.time() - t_pkg:.1f}s]",
            flush=True,
        )

    overall_ratio = round(total_raw_all / total_br_all, 2) if total_br_all else 1.0
    index_obj = {
        "schemaVersion": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "baseUrl": BASE_URL,
        "summary": {
            "appCount": len(index_apps),
            "subsystemCount": subsystem_count,
            "totalVersions": total_versions_all,
            "totalFileRefs": total_file_refs_all,
            "totalUniqueFiles": total_unique_files_all,
            "totalRegistryKeys": total_reg_keys_all,
            "totalVappRawBytes": total_raw_all,
            "totalVappBrBytes": total_br_all,
            "compressionRatio": overall_ratio,
        },
        "apps": index_apps,
    }
    write_json_and_br(os.path.join(OUT_DIR, "index.json"), index_obj)

    print("\n=== PORTABLE APP PACKAGES SUMMARY ===")
    print(f"Total packages:       {len(index_apps)} ({subsystem_count} subsystems)")
    print(f"Total OS versions:    {total_versions_all}")
    print(f"Total file refs:      {total_file_refs_all} ({total_unique_files_all} unique SHA-256 blobs)")
    print(f"Total registry keys:  {total_reg_keys_all}")
    print(f"Solid Brotli total:   {total_raw_all/1048576:.2f} MiB -> {total_br_all/1048576:.2f} MiB ({overall_ratio:.2f}x)")
    print(f"Elapsed:              {time.time() - t_start:.1f}s")

if __name__ == "__main__":
    main()
`;

function main() {
	console.log(`[build-portable-app-packages] Target host=${HOST} out=${OUT_DIR}`);
	if (existsSync(LOCAL_LIBWIM)) {
		execFileSync('scp', ['-q', LOCAL_LIBWIM, `${HOST}:/tmp/libwim.so.15`], { stdio: 'inherit' });
	}
	try {
		const res = spawnSync(
			'ssh',
			[HOST, 'python3', '-', IMG_ROOT, CATALOG_ROOT, OUT_DIR, BASE_URL, APP_FILTER],
			{ input: PYTHON_BUILDER, stdio: ['pipe', 'inherit', 'inherit'] },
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
			`${BASE_URL}/blender.manifest.json.br`,
			`${BASE_URL}/blender.vapp.br`,
			`${BASE_URL}/windows-shell.manifest.json.br`,
			`${BASE_URL}/windows-shell.vapp.br`,
			`${BASE_URL}/windows-games.manifest.json.br`,
			`${BASE_URL}/windows-games.vapp.br`,
			`${BASE_URL}/windows-accessories.manifest.json.br`,
			`${BASE_URL}/windows-themes-cursors.manifest.json.br`,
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
