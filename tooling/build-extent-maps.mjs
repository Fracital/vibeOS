#!/usr/bin/env node
// Build flat deduplicated sparse extent maps (<os>.vext.br) and solid Brotli
// residual base packs (<os>-base.vpack.br) directly on `edge` over SSH.
// Reuses already-extracted programs/*.vpack.br and <os>/packs/registry-hives.vpack.br
// packs wherever disk sectors match cataloged files byte-for-byte.
// Never deletes or modifies existing .img files.
//
// Usage:
//   node tooling/build-extent-maps.mjs [--host edge] [--os msdos,win31,win95,win98] [--quality 9] [--no-verify]

import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
function getArg(flag, fallback) {
	const idx = args.indexOf(flag);
	return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const HOST = getArg('--host', 'edge');
const IMG_ROOT = getArg('--img-root', '/srv/static/pages.eli.gift/vibedos');
const CATALOG_ROOT = getArg('--catalog-root', '/srv/static/pages.eli.gift/vibedos/catalogs');
const OUT_DIR = getArg('--out', '/srv/static/pages.eli.gift/vibedos/catalogs/extents');
const BASE_URL = getArg('--base-url', 'https://pages.eli.gift/vibedos/catalogs');
const OS_FILTER = getArg('--os', 'msdos,win31,win95,win98');
const QUALITY = getArg('--quality', '9');
const DO_VERIFY = !args.includes('--no-verify');

const PYTHON_BUILDER = String.raw`#!/usr/bin/env python3
import ctypes
import hashlib
import json
import os
import random
import struct
import sys
import time
from datetime import datetime, timezone

IMG_ROOT = sys.argv[1]
CATALOG_ROOT = sys.argv[2]
OUT_DIR = sys.argv[3]
BASE_URL = sys.argv[4].rstrip("/")
OS_FILTER = [x.strip() for x in sys.argv[5].split(",") if x.strip()]
QUALITY = int(sys.argv[6])
DO_VERIFY = sys.argv[7] == "1"

SECTOR_SIZE = 512
ZERO_SECTOR = b"\x00" * SECTOR_SIZE
VEXT_MAGIC = b"VEXT"
VEXT_VERSION = 1

# Native libbrotlienc + libbrotlidec via ctypes.
_benc = ctypes.CDLL("libbrotlienc.so.1")
_benc.BrotliEncoderMaxCompressedSize.argtypes = [ctypes.c_size_t]
_benc.BrotliEncoderMaxCompressedSize.restype = ctypes.c_size_t
_benc.BrotliEncoderCompress.argtypes = [
    ctypes.c_int, ctypes.c_int, ctypes.c_int,
    ctypes.c_size_t, ctypes.c_void_p,
    ctypes.POINTER(ctypes.c_size_t), ctypes.c_void_p,
]
_benc.BrotliEncoderCompress.restype = ctypes.c_int

_bdec = ctypes.CDLL("libbrotlidec.so.1")
_bdec.BrotliDecoderCreateInstance.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
_bdec.BrotliDecoderCreateInstance.restype = ctypes.c_void_p
_bdec.BrotliDecoderDestroyInstance.argtypes = [ctypes.c_void_p]
_bdec.BrotliDecoderDecompressStream.argtypes = [
    ctypes.c_void_p,
    ctypes.POINTER(ctypes.c_size_t),
    ctypes.POINTER(ctypes.c_void_p),
    ctypes.POINTER(ctypes.c_size_t),
    ctypes.POINTER(ctypes.c_void_p),
    ctypes.POINTER(ctypes.c_size_t),
]
_bdec.BrotliDecoderDecompressStream.restype = ctypes.c_int

def brotli_compress(data: bytes, quality: int = 9, lgwin: int = 24) -> bytes:
    if not data:
        data = b""
    max_sz = _benc.BrotliEncoderMaxCompressedSize(len(data))
    if max_sz < 64:
        max_sz = 64
    out = ctypes.create_string_buffer(max_sz)
    out_sz = ctypes.c_size_t(max_sz)
    ok = _benc.BrotliEncoderCompress(quality, lgwin, 0, len(data), data, ctypes.byref(out_sz), out)
    if ok != 1:
        raise RuntimeError("BrotliEncoderCompress failed")
    return out.raw[:out_sz.value]

def brotli_decompress(data: bytes) -> bytes:
    state = _bdec.BrotliDecoderCreateInstance(None, None, None)
    if not state:
        raise RuntimeError("BrotliDecoderCreateInstance failed")
    try:
        in_buf = ctypes.create_string_buffer(data, len(data))
        avail_in = ctypes.c_size_t(len(data))
        next_in = ctypes.c_void_p(ctypes.addressof(in_buf))
        chunk_sz = 1 << 20
        out_chunk = ctypes.create_string_buffer(chunk_sz)
        total_out = ctypes.c_size_t(0)
        parts = []
        while True:
            avail_out = ctypes.c_size_t(chunk_sz)
            next_out = ctypes.c_void_p(ctypes.addressof(out_chunk))
            rc = _bdec.BrotliDecoderDecompressStream(
                state,
                ctypes.byref(avail_in), ctypes.byref(next_in),
                ctypes.byref(avail_out), ctypes.byref(next_out),
                ctypes.byref(total_out),
            )
            produced = chunk_sz - avail_out.value
            if produced > 0:
                parts.append(out_chunk.raw[:produced])
            if rc == 1:  # BROTLI_DECODER_RESULT_SUCCESS
                break
            elif rc == 3:  # BROTLI_DECODER_RESULT_NEEDS_MORE_OUTPUT
                continue
            else:
                raise RuntimeError(f"BrotliDecoderDecompressStream failed with rc={rc}")
        return b"".join(parts)
    finally:
        _bdec.BrotliDecoderDestroyInstance(state)

EDITIONS = {
    "msdos":        {"osName": "MS-DOS 6.22",       "image": "images/msdos.img",            "offset": 63},
    "drdos9":       {"osName": "DR-DOS 9",          "image": "images/drdos9_boot16_en.img", "offset": 2048},
    "win2":         {"osName": "Windows 2.0",       "image": "images/windows2.img",         "offset": 63},
    "win30":        {"osName": "Windows 3.0",       "image": "images/windows30.img",        "offset": 63},
    "win31":        {"osName": "Windows 3.1",       "image": "images/win31.img",            "offset": 63},
    "winnt31":      {"osName": "Windows NT 3.1",    "image": "images/winnt31.img",          "offset": 63},
    "winnt351":     {"osName": "Windows NT 3.51",   "image": "images/winnt351.img",         "offset": 63},
    "win95":        {"osName": "Windows 95",        "image": "images/win95.img",            "offset": 63},
    "win98":        {"osName": "Windows 98",        "image": "images/win98.img",            "offset": 63},
    "winme":        {"osName": "Windows ME",        "image": "images/winme.img",            "offset": 63},
    "winnt4":       {"osName": "Windows NT 4.0",    "image": "images/winnt4.img",           "offset": 63},
    "win2k":        {"osName": "Windows 2000",      "image": "images/win2k.img",            "offset": 63},
    "win2k-smp":    {"osName": "Windows 2000 SMP",  "image": "win2k-smp.img",               "offset": 63},
    "winxp":        {"osName": "Windows XP",        "image": "images/xp.img",               "offset": 63},
    "winxp-x64":    {"osName": "Windows XP Professional x64", "image": "images/winxp-x64.img", "offset": 63},
    "win7":         {"osName": "Windows 7",         "image": "tiny7-x86.img",               "offset": 206848},
    "win81":        {"osName": "Windows 8.1",       "image": "tiny81-x86.img",              "offset": 2048},
    "win10":        {"osName": "Windows 10",        "image": "tiny10-x86.img",              "offset": 2048},
    "win11":        {"osName": "Windows 11",        "image": "tiny11-x64.img",              "offset": 2048},
    "freegem":      {"osName": "FreeGEM",           "image": "images/freegem.img",          "offset": 63},
    "reactos":      {"osName": "ReactOS",           "image": "images/reactos.img",          "offset": 63},
    "pc86dos":      {"osName": "86-DOS",            "image": "images/pc86dos.img",          "offset": 0},
    "psychdos":     {"osName": "PsychDOS",          "image": "images/psychdos.img",         "offset": 63},
    "xcom144":      {"osName": "X-COM Floppy",      "image": "images/xcom144.img",          "offset": 0},
    "cpm386":       {"osName": "CP/M-386",          "image": "images/cpm386.img",           "offset": 0},
    "bl3-5":        {"osName": "BasicLinux 3.5",    "image": "images/bl3-5.img",            "offset": 63},
    "elks-hd32-fat":{"osName": "ELKS",              "image": "images/elks-hd32-fat.img",    "offset": 63},
    "freebsd":      {"osName": "FreeBSD",           "image": "images/freebsd.img",          "offset": 63},
    "openbsd":      {"osName": "OpenBSD",           "image": "images/openbsd.img",          "offset": 63},
    "netbsd":       {"osName": "NetBSD",            "image": "images/netbsd.img",           "offset": 63},
    "unix-v7":      {"osName": "UNIX v7",           "image": "images/unix-v7.img",          "offset": 63},
}

BASE_SHARD_MAX_BYTES = 8 * 1024 * 1024  # 8 MiB raw per shard (~2-3 MiB Brotli) for instant on-demand streaming

def encode_varuint(out: bytearray, v: int):
    while v >= 0x80:
        out.append((v & 0x7F) | 0x80)
        v >>= 7
    out.append(v & 0x7F)

def encode_varsint(out: bytearray, v: int):
    enc = (v << 1) if v >= 0 else ((-v << 1) - 1)
    encode_varuint(out, enc)

def decode_varuint(buf: bytes, pos: int):
    val = 0
    shift = 0
    while True:
        b = buf[pos]
        pos += 1
        val |= (b & 0x7F) << shift
        if (b & 0x80) == 0:
            return val, pos
        shift += 7

def decode_varsint(buf: bytes, pos: int):
    zz, pos = decode_varuint(buf, pos)
    val = (zz >> 1) if (zz & 1) == 0 else -((zz + 1) >> 1)
    return val, pos

def serialize_vext(total_sectors: int, pack_urls: list, extents: list) -> bytes:
    # Matches src/dos/catalogExtentBlockDevice.ts VEXT v1 format byte-for-byte.
    out = bytearray()
    out.extend(struct.pack("<4sHHQIII", VEXT_MAGIC, VEXT_VERSION, 0, total_sectors, SECTOR_SIZE, len(pack_urls), len(extents)))
    for url in pack_urls:
        ub = url.encode("utf-8")
        out.extend(struct.pack("<H", len(ub)))
        out.extend(ub)
    prev_lba_end = 0
    prev_pack_id = 0
    prev_pack_end_off = 0
    for lba_start, lba_count, pack_id, pack_off in extents:
        lba_gap = lba_start - prev_lba_end
        expected_off = prev_pack_end_off if pack_id == prev_pack_id else 0
        delta_off = pack_off - expected_off
        encode_varuint(out, lba_gap)
        encode_varuint(out, lba_count)
        encode_varuint(out, pack_id)
        encode_varsint(out, delta_off)
        prev_lba_end = lba_start + lba_count
        prev_pack_id = pack_id
        prev_pack_end_off = pack_off + lba_count * SECTOR_SIZE
    return bytes(out)

def parse_vext(raw: bytes):
    magic, ver, flags, total_sectors, sec_size, pack_count, ext_count = struct.unpack_from("<4sHHQIII", raw, 0)
    assert magic == VEXT_MAGIC and ver == VEXT_VERSION and sec_size == SECTOR_SIZE
    pos = 28
    pack_urls = []
    for _ in range(pack_count):
        ulen = struct.unpack_from("<H", raw, pos)[0]
        pos += 2
        pack_urls.append(raw[pos:pos + ulen].decode("utf-8"))
        pos += ulen
    extents = []
    prev_lba_end = 0
    prev_pack_id = 0
    prev_pack_end_off = 0
    for _ in range(ext_count):
        lba_gap, pos = decode_varuint(raw, pos)
        lba_count, pos = decode_varuint(raw, pos)
        pack_id, pos = decode_varuint(raw, pos)
        delta_off, pos = decode_varsint(raw, pos)
        lba_start = prev_lba_end + lba_gap
        expected_off = prev_pack_end_off if pack_id == prev_pack_id else 0
        pack_off = expected_off + delta_off
        extents.append((lba_start, lba_count, pack_id, pack_off))
        prev_lba_end = lba_start + lba_count
        prev_pack_id = pack_id
        prev_pack_end_off = pack_off + lba_count * sec_size
    return total_sectors, pack_urls, extents

# Cache decompressed catalog packs across OSes so shared programs/*.vpack.br are decoded once.
_pack_cache = {}

def url_to_local_path(url: str) -> str:
    prefix = BASE_URL + "/"
    if url.startswith(prefix):
        rel = url[len(prefix):]
        return os.path.join(CATALOG_ROOT, rel)
    raise ValueError(f"Unexpected pack URL: {url}")

def load_pack_bytes(url: str) -> bytes:
    cached = _pack_cache.get(url)
    if cached is not None:
        return cached
    local_path = url_to_local_path(url)
    with open(local_path, "rb") as f:
        comp = f.read()
    raw = brotli_decompress(comp) if local_path.endswith(".br") else comp
    _pack_cache[url] = raw
    return raw

def build_catalog_sector_index(os_id: str):
    # Index all full 512-byte sectors inside cataloged files (programs/*.vpack.br and registry-hives.vpack.br).
    cat_path = os.path.join(CATALOG_ROOT, os_id, "catalog.json")
    if not os.path.exists(cat_path):
        return {}, {}
    with open(cat_path, "r", encoding="utf-8") as f:
        cat = json.load(f)

    # Map raw 512-byte sector bytes -> (pack_url, pack_byte_offset).
    # Using exact 512-byte bytes keys in Python dict gives zero hash-collision risk and C-speed equality!
    sector_index = {}
    pack_raw_map = {}

    def index_item(pack_url: str, pack_off: int, size: int):
        if not pack_url or size < SECTOR_SIZE:
            return
        raw = pack_raw_map.get(pack_url)
        if raw is None:
            try:
                raw = load_pack_bytes(pack_url)
            except Exception:
                return
            pack_raw_map[pack_url] = raw
        full_sectors = size // SECTOR_SIZE
        end_byte = pack_off + full_sectors * SECTOR_SIZE
        if end_byte > len(raw):
            return
        for s in range(full_sectors):
            off = pack_off + s * SECTOR_SIZE
            sec = raw[off:off + SECTOR_SIZE]
            if sec == ZERO_SECTOR:
                continue
            if sec not in sector_index:
                sector_index[sec] = (pack_url, off)

    packages = cat.get("packages", {})
    for pkg_name, pkg in packages.items():
        if not isinstance(pkg, dict):
            continue
        pkg_pack_url = pkg.get("packUrl")
        for fentry in pkg.get("files", []):
            url = fentry.get("packUrl") or pkg_pack_url
            off = fentry.get("packOffset")
            sz = fentry.get("size", 0)
            if url is not None and off is not None and sz >= SECTOR_SIZE:
                index_item(url, int(off), int(sz))

    return sector_index, pack_raw_map

def build_os_extent_map(os_id: str):
    t0 = time.time()
    ed = EDITIONS[os_id]
    img_path = os.path.join(IMG_ROOT, ed["image"])
    if not os.path.exists(img_path):
        print(f"[{os_id}] SKIP: missing image {img_path}", flush=True)
        return None

    img_size = os.path.getsize(img_path)
    total_sectors = (img_size + SECTOR_SIZE - 1) // SECTOR_SIZE
    print(f"[{os_id}] Scanning {ed['image']} ({img_size/1048576:.2f} MiB, {total_sectors} sectors)...", flush=True)

    sector_index, pack_raw_map = build_catalog_sector_index(os_id)
    print(f"[{os_id}] Indexed {len(sector_index)} unique catalog sectors across {len(pack_raw_map)} packs", flush=True)

    os.makedirs(OUT_DIR, exist_ok=True)
    pack_urls = []
    url_to_pid = {}
    base_shard_pids = {}  # pid -> local_path
    base_shard_index = 0
    cur_shard_buf = bytearray()
    cur_shard_pid = None
    base_raw_total = 0
    base_comp_total = 0

    def get_pid(url: str) -> int:
        pid = url_to_pid.get(url)
        if pid is None:
            pid = len(pack_urls)
            pack_urls.append(url)
            url_to_pid[url] = pid
        return pid

    def open_next_base_shard():
        nonlocal base_shard_index, cur_shard_buf, cur_shard_pid
        shard_name = f"{os_id}-base-{base_shard_index:03d}.vpack.br"
        shard_url = f"{BASE_URL}/extents/{shard_name}"
        cur_shard_pid = get_pid(shard_url)
        base_shard_pids[cur_shard_pid] = os.path.join(OUT_DIR, shard_name)
        cur_shard_buf = bytearray()
        base_shard_index += 1

    def flush_cur_base_shard():
        nonlocal base_raw_total, base_comp_total, cur_shard_buf, cur_shard_pid
        if cur_shard_pid is None or len(cur_shard_buf) == 0:
            return
        raw_bytes = bytes(cur_shard_buf)
        comp = brotli_compress(raw_bytes, quality=QUALITY, lgwin=24)
        with open(base_shard_pids[cur_shard_pid], "wb") as bf:
            bf.write(comp)
        base_raw_total += len(raw_bytes)
        base_comp_total += len(comp)
        cur_shard_buf = bytearray()
        cur_shard_pid = None

    open_next_base_shard()
    extents = []  # list of [lba_start, lba_count, pack_id, pack_byte_offset]
    zero_sectors = 0
    catalog_sectors = 0
    residual_sectors = 0

    # Stream the image in 4 MiB chunks (8192 sectors at a time).
    CHUNK_SECTORS = 8192
    CHUNK_BYTES = CHUNK_SECTORS * SECTOR_SIZE
    lba = 0
    with open(img_path, "rb") as f:
        while True:
            chunk = f.read(CHUNK_BYTES)
            if not chunk:
                break
            rem = len(chunk) % SECTOR_SIZE
            if rem != 0:
                chunk += b"\x00" * (SECTOR_SIZE - rem)
            nsec = len(chunk) // SECTOR_SIZE
            mv = memoryview(chunk)
            for i in range(nsec):
                sec_bytes = bytes(mv[i * SECTOR_SIZE:(i + 1) * SECTOR_SIZE])
                if sec_bytes == ZERO_SECTOR:
                    zero_sectors += 1
                    lba += 1
                    continue

                hit = sector_index.get(sec_bytes)
                if hit is not None:
                    url, poff = hit
                    pid = get_pid(url)
                    catalog_sectors += 1
                else:
                    if cur_shard_pid is None or len(cur_shard_buf) + SECTOR_SIZE > BASE_SHARD_MAX_BYTES:
                        flush_cur_base_shard()
                        open_next_base_shard()
                    pid = cur_shard_pid
                    poff = len(cur_shard_buf)
                    cur_shard_buf.extend(sec_bytes)
                    residual_sectors += 1

                # Coalesce adjacent contiguous extents referencing the same pack sequentially.
                if extents:
                    last = extents[-1]
                    if (
                        last[2] == pid
                        and last[0] + last[1] == lba
                        and last[3] + last[1] * SECTOR_SIZE == poff
                    ):
                        last[1] += 1
                        lba += 1
                        continue

                extents.append([lba, 1, pid, poff])
                lba += 1

    flush_cur_base_shard()
    # If the very first shard ended up empty (100% cataloged/zero disk), write an empty valid brotli file.
    if base_raw_total == 0 and cur_shard_pid is not None:
        empty_comp = brotli_compress(b"", quality=QUALITY, lgwin=24)
        with open(base_shard_pids[cur_shard_pid], "wb") as bf:
            bf.write(empty_comp)
        base_comp_total += len(empty_comp)

    vext_raw = serialize_vext(total_sectors, pack_urls, extents)
    vext_comp = brotli_compress(vext_raw, quality=11, lgwin=24)
    vext_path = os.path.join(OUT_DIR, f"{os_id}.vext.br")
    with open(vext_path, "wb") as f:
        f.write(vext_comp)

    # Verification: decode .vext.br + referenced packs and verify exact sector-for-sector byte equality!
    verified_sectors = 0
    if DO_VERIFY:
        p_total, p_urls, p_exts = parse_vext(brotli_decompress(vext_comp))
        assert p_total == total_sectors, f"{os_id}: totalSectors mismatch"
        assert p_urls == pack_urls, f"{os_id}: packUrls mismatch"
        assert len(p_exts) == len(extents), f"{os_id}: extentCount mismatch"

        verify_pack_cache = {}
        def get_verify_pack(pid: int) -> bytes:
            cached = verify_pack_cache.get(pid)
            if cached is not None:
                return cached
            if pid in base_shard_pids:
                with open(base_shard_pids[pid], "rb") as bf:
                    raw = brotli_decompress(bf.read())
            else:
                raw = load_pack_bytes(p_urls[pid])
            if len(verify_pack_cache) > 32:
                verify_pack_cache.clear()
            verify_pack_cache[pid] = raw
            return raw

        # Full 100% disk verification for images <= 256 MiB; targeted + 2000 random sectors for larger images.
        if img_size <= 256 * 1024 * 1024:
            ext_idx = 0
            n_ext = len(p_exts)
            with open(img_path, "rb") as f:
                cur_lba = 0
                while cur_lba < total_sectors:
                    orig = f.read(SECTOR_SIZE)
                    if len(orig) < SECTOR_SIZE:
                        orig += b"\x00" * (SECTOR_SIZE - len(orig))
                    while ext_idx < n_ext and p_exts[ext_idx][0] + p_exts[ext_idx][1] <= cur_lba:
                        ext_idx += 1
                    if ext_idx < n_ext and p_exts[ext_idx][0] <= cur_lba:
                        es, el, pid, poff = p_exts[ext_idx]
                        byte_off = poff + (cur_lba - es) * SECTOR_SIZE
                        recon = get_verify_pack(pid)[byte_off:byte_off + SECTOR_SIZE]
                    else:
                        recon = ZERO_SECTOR
                    if recon != orig:
                        raise AssertionError(f"{os_id}: BYTE MISMATCH at LBA {cur_lba}!")
                    cur_lba += 1
                verified_sectors = cur_lba
        else:
            check_lbas = {0, min(total_sectors - 1, ed["offset"])}
            for es, el, pid, poff in p_exts:
                if pid not in base_shard_pids:
                    check_lbas.add(es)
                    check_lbas.add(es + el - 1)
            rng = random.Random(42)
            for _ in range(2000):
                check_lbas.add(rng.randrange(total_sectors))

            def read_recon(target_lba):
                lo, hi = 0, len(p_exts) - 1
                while lo <= hi:
                    mid = (lo + hi) >> 1
                    es, el, pid, poff = p_exts[mid]
                    if target_lba < es:
                        hi = mid - 1
                    elif target_lba >= es + el:
                        lo = mid + 1
                    else:
                        off = poff + (target_lba - es) * SECTOR_SIZE
                        return get_verify_pack(pid)[off:off + SECTOR_SIZE]
                return ZERO_SECTOR

            with open(img_path, "rb") as f:
                for target_lba in sorted(check_lbas):
                    f.seek(target_lba * SECTOR_SIZE)
                    orig = f.read(SECTOR_SIZE)
                    if len(orig) < SECTOR_SIZE:
                        orig += b"\x00" * (SECTOR_SIZE - len(orig))
                    recon = read_recon(target_lba)
                    if recon != orig:
                        raise AssertionError(f"{os_id}: BYTE MISMATCH at LBA {target_lba}!")
            verified_sectors = len(check_lbas)

    elapsed = time.time() - t0
    new_total_bytes = len(vext_comp) + base_comp_total
    ratio = img_size / new_total_bytes if new_total_bytes > 0 else 0.0
    print(
        f"[{os_id}] DONE in {elapsed:.1f}s: "
        f"img={img_size/1048576:.2f} MiB -> vext.br={len(vext_comp)/1024:.2f} KiB + {len(base_shard_pids)} shards={base_comp_total/1048576:.2f} MiB "
        f"({ratio:.1f}x reduction!) | extents={len(extents)} packs={len(pack_urls)} "
        f"| zero={zero_sectors} catalog_dedup={catalog_sectors} ({catalog_sectors*512/1048576:.2f} MiB) residual={residual_sectors} "
        f"| verified={verified_sectors} sectors EXACT",
        flush=True,
    )

    return {
        "osId": os_id,
        "osName": ed["osName"],
        "vextUrl": f"{BASE_URL}/extents/{os_id}.vext.br",
        "baseShardCount": len(base_shard_pids),
        "originalImgBytes": img_size,
        "totalSectors": total_sectors,
        "vextRawBytes": len(vext_raw),
        "vextBrBytes": len(vext_comp),
        "basePackRawBytes": base_raw_total,
        "basePackBrBytes": base_comp_total,
        "totalExtentBytes": new_total_bytes,
        "reductionRatio": round(ratio, 2),
        "extentCount": len(extents),
        "packCount": len(pack_urls),
        "sharedCatalogPackCount": len(pack_urls) - len(base_shard_pids),
        "zeroSectors": zero_sectors,
        "catalogDedupSectors": catalog_sectors,
        "catalogDedupBytes": catalog_sectors * SECTOR_SIZE,
        "residualSectors": residual_sectors,
        "verifiedSectors": verified_sectors,
    }

results = []
for os_id in OS_FILTER:
    if os_id not in EDITIONS:
        print(f"Unknown OS id: {os_id}", file=sys.stderr)
        sys.exit(1)
    res = build_os_extent_map(os_id)
    if res is not None:
        results.append(res)

index_path = os.path.join(OUT_DIR, "index.json")
existing = {}
if os.path.exists(index_path):
    try:
        with open(index_path, "r", encoding="utf-8") as f:
            old = json.load(f)
            for item in old.get("images", []):
                existing[item["osId"]] = item
    except Exception:
        pass
for r in results:
    existing[r["osId"]] = r

index_obj = {
    "schemaVersion": 1,
    "generatedAt": datetime.now(timezone.utc).isoformat(),
    "images": [existing[k] for k in EDITIONS if k in existing],
}
index_raw = json.dumps(index_obj, indent=2).encode("utf-8")
with open(index_path, "wb") as f:
    f.write(index_raw)
with open(index_path + ".br", "wb") as f:
    f.write(brotli_compress(index_raw, quality=11, lgwin=24))

print(f"\nWrote {index_path} ({len(index_obj['images'])} OS extent maps).", flush=True)
`;

console.log(`Running build-extent-maps on ${HOST} for OSes: ${OS_FILTER} (quality=${QUALITY}, verify=${DO_VERIFY})...`);

const res = spawnSync(
	'ssh',
	[
		HOST,
		'python3',
		'-',
		IMG_ROOT,
		CATALOG_ROOT,
		OUT_DIR,
		BASE_URL,
		OS_FILTER,
		QUALITY,
		DO_VERIFY ? '1' : '0',
	],
	{
		input: PYTHON_BUILDER,
		stdio: ['pipe', 'inherit', 'inherit'],
	}
);

if (res.status !== 0) {
	process.exit(res.status ?? 1);
}
