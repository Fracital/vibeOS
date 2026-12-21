#!/usr/bin/env python3
"""Build a 1.44 MB FAT12 floppy image containing files from a host directory.

Pure Python, no root mount or mkfs.vfat required.
Usage:
    python3 tooling/build-driver-floppy.py --out drivers.img [--label VIBEOSDRV] FILE[:DOSNAME] ...
"""

import argparse
import os
import re
import struct
import sys

SECTOR_SIZE = 512
TOTAL_SECTORS = 2880  # 1.44 MB (80 tracks * 2 heads * 18 sectors)
SECTORS_PER_CLUSTER = 1
RESERVED_SECTORS = 1
NUM_FATS = 2
ROOT_DIR_ENTRIES = 224  # 14 sectors
SECTORS_PER_FAT = 9
ROOT_DIR_SECTORS = (ROOT_DIR_ENTRIES * 32) // SECTOR_SIZE
DATA_START_SECTOR = RESERVED_SECTORS + NUM_FATS * SECTORS_PER_FAT + ROOT_DIR_SECTORS
CLUSTER_SIZE = SECTOR_SIZE * SECTORS_PER_CLUSTER
MAX_CLUSTERS = (TOTAL_SECTORS - DATA_START_SECTOR) // SECTORS_PER_CLUSTER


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


def set_fat12_entry(fat: bytearray, cluster: int, value: int) -> None:
    offset = (cluster * 3) // 2
    if cluster % 2 == 0:
        fat[offset] = value & 0xFF
        fat[offset + 1] = (fat[offset + 1] & 0xF0) | ((value >> 8) & 0x0F)
    else:
        fat[offset] = (fat[offset] & 0x0F) | ((value << 4) & 0xF0)
        fat[offset + 1] = (value >> 4) & 0xFF


def build_boot_sector(label: str) -> bytes:
    bs = bytearray(SECTOR_SIZE)
    bs[0:3] = b"\xEB\x3C\x90"  # JMP short + NOP
    bs[3:11] = b"VIBEOS  "
    struct.pack_into(
        "<HBHBHHBHHHIII",
        bs,
        11,
        SECTOR_SIZE,        # bytes per sector
        SECTORS_PER_CLUSTER,
        RESERVED_SECTORS,
        NUM_FATS,
        ROOT_DIR_ENTRIES,
        TOTAL_SECTORS,
        0xF0,               # media descriptor (1.44 MB floppy)
        SECTORS_PER_FAT,
        18,                 # sectors per track
        2,                  # heads
        0,                  # hidden sectors
        0,                  # large total sectors
        0,                  # drive number / reserved / boot sig placeholder
    )
    bs[36] = 0x00           # drive number
    bs[37] = 0x00           # reserved
    bs[38] = 0x29           # extended boot signature
    struct.pack_into("<I", bs, 39, 0x20261221)  # volume serial
    bs[43:54] = label.upper().ljust(11, " ")[:11].encode("ascii")
    bs[54:62] = b"FAT12   "
    bs[510] = 0x55
    bs[511] = 0xAA
    return bytes(bs)


def main() -> int:
    parser = argparse.ArgumentParser(description="Build a 1.44 MB FAT12 floppy image.")
    parser.add_argument("--out", required=True, help="Output image path (.img)")
    parser.add_argument("--label", default="VIBEOSDRV", help="FAT12 volume label (max 11 chars)")
    parser.add_argument("files", nargs="*", help="Files as HOST_PATH or HOST_PATH:DOSNAME")
    args = parser.parse_args()

    image = bytearray(TOTAL_SECTORS * SECTOR_SIZE)
    image[0:SECTOR_SIZE] = build_boot_sector(args.label)

    fat = bytearray(SECTORS_PER_FAT * SECTOR_SIZE)
    set_fat12_entry(fat, 0, 0xFF0)
    set_fat12_entry(fat, 1, 0xFFF)

    root_dir = bytearray(ROOT_DIR_SECTORS * SECTOR_SIZE)
    root_idx = 0

    # Volume label entry at slot 0.
    vol_label = args.label.upper().ljust(11, " ")[:11].encode("ascii")
    root_dir[0:11] = vol_label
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
            n_clusters = (len(data) + CLUSTER_SIZE - 1) // CLUSTER_SIZE
            if next_cluster + n_clusters - 1 > MAX_CLUSTERS + 1:
                print(
                    f"error: floppy out of space adding {host_path} ({len(data)} bytes)",
                    file=sys.stderr,
                )
                return 1
            first_cluster = next_cluster
            for i in range(n_clusters):
                c = next_cluster + i
                chunk = data[i * CLUSTER_SIZE : (i + 1) * CLUSTER_SIZE]
                sector = DATA_START_SECTOR + (c - 2) * SECTORS_PER_CLUSTER
                offset = sector * SECTOR_SIZE
                image[offset : offset + len(chunk)] = chunk
                nxt = (c + 1) if (i + 1 < n_clusters) else 0xFFF
                set_fat12_entry(fat, c, nxt)
            next_cluster += n_clusters

        # Pack DOS date/time (2026-12-21 12:00:00).
        dos_time = (12 << 11) | (0 << 5) | 0
        dos_date = ((2026 - 1980) << 9) | (12 << 5) | 21

        entry_off = root_idx * 32
        root_dir[entry_off : entry_off + 11] = dos_name
        root_dir[entry_off + 11] = 0x20  # ATTR_ARCHIVE
        struct.pack_into("<HHHHHHI", root_dir, entry_off + 12, 0, dos_time, dos_date, dos_date, 0, dos_time, 0)
        struct.pack_into("<HHHI", root_dir, entry_off + 22, dos_time, dos_date, first_cluster, len(data))
        root_idx += 1

    # Write both FAT copies and root directory.
    fat_offset_1 = RESERVED_SECTORS * SECTOR_SIZE
    fat_offset_2 = (RESERVED_SECTORS + SECTORS_PER_FAT) * SECTOR_SIZE
    image[fat_offset_1 : fat_offset_1 + len(fat)] = fat
    image[fat_offset_2 : fat_offset_2 + len(fat)] = fat

    root_offset = (RESERVED_SECTORS + NUM_FATS * SECTORS_PER_FAT) * SECTOR_SIZE
    image[root_offset : root_offset + len(root_dir)] = root_dir

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "wb") as f:
        f.write(image)

    used_bytes = (next_cluster - 2) * CLUSTER_SIZE
    free_bytes = (MAX_CLUSTERS - (next_cluster - 2)) * CLUSTER_SIZE
    print(f"wrote {args.out} ({len(image)} bytes, {root_idx - 1} files, {used_bytes} used, {free_bytes} free)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
