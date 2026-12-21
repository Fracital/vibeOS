#!/usr/bin/env python3
"""Build an MBR-partitioned FAT16 hard disk image containing files from the host.

Pure Python, no root mount or mkfs.vfat required. Attached to vibeBox as
primary IDE slave (`--disk 0x81=drivers-hd.img`), Windows XP mounts it as D:\\.

Usage:
    python3 tooling/build-driver-hd.py --out drivers-hd.img [--label VIBEOSDRV] [--size-mb 16] FILE[:DOSNAME] ...
"""

import argparse
import os
import re
import struct
import sys

SECTOR_SIZE = 512
PARTITION_START_LBA = 63
HEADS = 16
SECTORS_PER_TRACK = 63
RESERVED_SECTORS = 1
NUM_FATS = 2
ROOT_DIR_ENTRIES = 512
ROOT_DIR_SECTORS = (ROOT_DIR_ENTRIES * 32) // SECTOR_SIZE


def to_dos_name(name: str) -> bytes:
    """Convert a filename to an 11-byte uppercase FAT 8.3 directory name."""
    base_name = os.path.basename(name).upper()
    if "." in base_name:
        stem, ext = base_name.rsplit(".", 1)
    else:
        stem, ext = base_name, ""
    stem = re.sub(r"[^A-Z0-9_~-]", "_", stem)[:8]
    ext = re.sub(r"[^A-Z0-9_~-]", "_", ext)[:3]
    if not stem:
        raise ValueError(f"cannot convert {name!r} to FAT 8.3 name")
    return stem.ljust(8, " ").encode("ascii") + ext.ljust(3, " ").encode("ascii")


def lba_to_chs(lba: int) -> bytes:
    cyl = lba // (HEADS * SECTORS_PER_TRACK)
    temp = lba % (HEADS * SECTORS_PER_TRACK)
    head = temp // SECTORS_PER_TRACK
    sec = (temp % SECTORS_PER_TRACK) + 1
    if cyl > 1023:
        cyl = 1023
        head = HEADS - 1
        sec = SECTORS_PER_TRACK
    return bytes([head & 0xFF, ((cyl >> 2) & 0xC0) | (sec & 0x3F), cyl & 0xFF])


def build_mbr(part_start: int, part_sectors: int) -> bytes:
    mbr = bytearray(SECTOR_SIZE)
    entry = bytearray(16)
    entry[0] = 0x00  # non-bootable data disk
    entry[1:4] = lba_to_chs(part_start)
    entry[4] = 0x06  # FAT16 (>32MB or standard FAT16)
    entry[5:8] = lba_to_chs(part_start + part_sectors - 1)
    struct.pack_into("<II", entry, 8, part_start, part_sectors)
    mbr[446:462] = entry
    mbr[510] = 0x55
    mbr[511] = 0xAA
    return bytes(mbr)


def build_vbr(part_sectors: int, spc: int, spf: int, label: str) -> bytes:
    vbr = bytearray(SECTOR_SIZE)
    vbr[0:3] = b"\xEB\x3C\x90"
    vbr[3:11] = b"VIBEOS  "
    total16 = part_sectors if part_sectors < 65536 else 0
    total32 = 0 if part_sectors < 65536 else part_sectors
    struct.pack_into(
        "<HBHBHHBHHHII",
        vbr,
        11,
        SECTOR_SIZE,
        spc,
        RESERVED_SECTORS,
        NUM_FATS,
        ROOT_DIR_ENTRIES,
        total16,
        0xF8,  # fixed disk
        spf,
        SECTORS_PER_TRACK,
        HEADS,
        PARTITION_START_LBA,
        total32,
    )
    vbr[36] = 0x81  # drive number
    vbr[37] = 0x00
    vbr[38] = 0x29  # extended boot sig
    struct.pack_into("<I", vbr, 39, 0x20261221)
    vbr[43:54] = label.upper().ljust(11, " ")[:11].encode("ascii")
    vbr[54:62] = b"FAT16   "
    vbr[510] = 0x55
    vbr[511] = 0xAA
    return bytes(vbr)


def main() -> int:
    parser = argparse.ArgumentParser(description="Build an MBR-partitioned FAT16 HDD image.")
    parser.add_argument("--out", required=True, help="Output image path (.img)")
    parser.add_argument("--label", default="VIBEOSDRV", help="FAT16 volume label (max 11 chars)")
    parser.add_argument("--size-mb", type=int, default=16, help="Disk size in MB (default: 16)")
    parser.add_argument("files", nargs="*", help="Files as HOST_PATH or HOST_PATH:DOSNAME")
    args = parser.parse_args()

    total_sectors = (args.size_mb * 1024 * 1024) // SECTOR_SIZE
    part_sectors = total_sectors - PARTITION_START_LBA
    spc = 4 if args.size_mb <= 64 else 8  # 2 KB clusters for 16 MB
    cluster_size = SECTOR_SIZE * spc

    # Calculate FAT16 size in sectors.
    est_clusters = part_sectors // spc
    spf = ((est_clusters + 2) * 2 + SECTOR_SIZE - 1) // SECTOR_SIZE
    data_start = RESERVED_SECTORS + NUM_FATS * spf + ROOT_DIR_SECTORS
    max_clusters = (part_sectors - data_start) // spc

    if max_clusters < 4085 or max_clusters >= 65525:
        print(f"error: cluster count {max_clusters} is outside FAT16 range; adjust --size-mb", file=sys.stderr)
        return 1

    image = bytearray(total_sectors * SECTOR_SIZE)
    image[0:SECTOR_SIZE] = build_mbr(PARTITION_START_LBA, part_sectors)

    part_offset = PARTITION_START_LBA * SECTOR_SIZE
    image[part_offset : part_offset + SECTOR_SIZE] = build_vbr(part_sectors, spc, spf, args.label)

    fat = bytearray(spf * SECTOR_SIZE)
    struct.pack_into("<HH", fat, 0, 0xFFF8, 0xFFFF)

    root_dir = bytearray(ROOT_DIR_SECTORS * SECTOR_SIZE)
    root_idx = 0
    root_dir[0:11] = args.label.upper().ljust(11, " ")[:11].encode("ascii")
    root_dir[11] = 0x08  # ATTR_VOLUME_ID
    root_idx += 1

    next_cluster = 2
    seen_names = set()

    for spec in args.files:
        if ":" in spec and not os.path.exists(spec):
            host_path, dos_spec = spec.rsplit(":", 1)
        else:
            host_path, dos_spec = spec, os.path.basename(spec)
        if not os.path.isfile(host_path):
            print(f"error: file not found: {host_path}", file=sys.stderr)
            return 1
        dos_name = to_dos_name(dos_spec)
        if dos_name in seen_names:
            print(f"error: duplicate FAT 8.3 name: {dos_name.decode('ascii')}", file=sys.stderr)
            return 1
        seen_names.add(dos_name)

        if root_idx >= ROOT_DIR_ENTRIES:
            print("error: root directory full", file=sys.stderr)
            return 1

        with open(host_path, "rb") as f:
            data = f.read()

        if len(data) == 0:
            first_cluster = 0
        else:
            n_clusters = (len(data) + cluster_size - 1) // cluster_size
            if next_cluster + n_clusters - 2 > max_clusters:
                print(
                    f"error: disk out of space adding {host_path} ({len(data)} bytes)",
                    file=sys.stderr,
                )
                return 1
            first_cluster = next_cluster
            for i in range(n_clusters):
                c = next_cluster + i
                chunk = data[i * cluster_size : (i + 1) * cluster_size]
                sec = PARTITION_START_LBA + data_start + (c - 2) * spc
                off = sec * SECTOR_SIZE
                image[off : off + len(chunk)] = chunk
                nxt = (c + 1) if (i + 1 < n_clusters) else 0xFFFF
                struct.pack_into("<H", fat, c * 2, nxt)
            next_cluster += n_clusters

        dos_time = (12 << 11) | (0 << 5) | 0
        dos_date = ((2026 - 1980) << 9) | (12 << 5) | 21
        entry_off = root_idx * 32
        root_dir[entry_off : entry_off + 11] = dos_name
        root_dir[entry_off + 11] = 0x20  # ATTR_ARCHIVE
        struct.pack_into("<HHHHHHI", root_dir, entry_off + 12, 0, dos_time, dos_date, dos_date, 0, dos_time, 0)
        struct.pack_into("<HHHI", root_dir, entry_off + 22, dos_time, dos_date, first_cluster, len(data))
        root_idx += 1

    fat1_off = part_offset + RESERVED_SECTORS * SECTOR_SIZE
    fat2_off = fat1_off + spf * SECTOR_SIZE
    root_off = fat2_off + spf * SECTOR_SIZE
    image[fat1_off : fat1_off + len(fat)] = fat
    image[fat2_off : fat2_off + len(fat)] = fat
    image[root_off : root_off + len(root_dir)] = root_dir

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "wb") as f:
        f.write(image)

    used_bytes = (next_cluster - 2) * cluster_size
    print(f"wrote {args.out} ({len(image)} bytes, FAT16, {root_idx - 1} files, {used_bytes} used)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
