#!/usr/bin/env python3
"""Read files back out of a FAT16 hard disk image built by tooling/build-driver-hd.py.

The vibeBox guest writes its phase logs onto D:\\ (the FAT16 image attached with
`--disk 0x81=...`). Reading them back from the host gives exact guest console
text instead of OCR-ing PNGs.

Usage:
    python3 tooling/fat16-read.py IMAGE [FILE ...]
    python3 tooling/fat16-read.py IMAGE --ls
"""

import argparse
import os
import struct
import sys

SECTOR_SIZE = 512
PARTITION_START_LBA = 63


class Fat16:
    def __init__(self, path):
        self.f = open(path, "rb")
        self.data = self.f.read()
        self.part_offset = PARTITION_START_LBA * SECTOR_SIZE
        self._parse_vbr()

    def _parse_vbr(self):
        vbr = self.data[self.part_offset : self.part_offset + SECTOR_SIZE]
        (
            _bps,
            spc,
            _rsvd,
            _nfats,
            _root_entries,
            _total16,
            _media,
            spf,
            _spt,
            _heads,
            _hidden,
            _total32,
        ) = struct.unpack_from("<HBHBHHBHHHII", vbr, 11)
        self.spc = spc
        self.cluster_size = SECTOR_SIZE * spc
        self.spf = spf
        self.root_dir_sectors = (_root_entries * 32) // SECTOR_SIZE
        self.data_start = 1 + 2 * spf + self.root_dir_sectors
        self.fat = self.data[
            self.part_offset + SECTOR_SIZE : self.part_offset + SECTOR_SIZE + spf * SECTOR_SIZE
        ]

    def _fat_entry(self, cluster):
        off = cluster * 2
        return struct.unpack_from("<H", self.fat, off)[0]

    def _cluster_offset(self, cluster):
        lba = PARTITION_START_LBA + self.data_start + (cluster - 2) * self.spc
        return lba * SECTOR_SIZE

    def _read_chain(self, cluster):
        out = bytearray()
        seen = set()
        while cluster not in (0xFFF8, 0xFFFF) and cluster >= 2 and cluster not in seen:
            seen.add(cluster)
            off = self._cluster_offset(cluster)
            out += self.data[off : off + self.cluster_size]
            cluster = self._fat_entry(cluster)
        return bytes(out)

    def _root_entries(self):
        root_off = self.part_offset + (1 + 2 * self.spf) * SECTOR_SIZE
        for i in range(512):
            e = self.data[root_off + i * 32 : root_off + (i + 1) * 32]
            if len(e) < 32:
                break
            if e[0] in (0x00,):
                break
            if e[0] == 0xE5:
                continue
            if e[11] & 0x08:  # volume label
                continue
            name = e[0:8].decode("ascii", "replace").rstrip()
            ext = e[8:11].decode("ascii", "replace").rstrip()
            attr = e[11]
            first = struct.unpack_from("<H", e, 26)[0]
            size = struct.unpack_from("<I", e, 28)[0]
            yield {
                "name": f"{name}.{ext}" if ext else name,
                "attr": attr,
                "cluster": first,
                "size": size,
            }

    def listdir(self):
        return list(self._root_entries())

    def read(self, name):
        want = name.upper()
        for entry in self._root_entries():
            if entry["name"].upper() == want:
                raw = self._read_chain(entry["cluster"])
                return raw[: entry["size"]] if entry["size"] else raw
        raise KeyError(name)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image")
    ap.add_argument("files", nargs="*")
    ap.add_argument("--ls", action="store_true")
    args = ap.parse_args()

    fs = Fat16(args.image)
    if args.ls or not args.files:
        for e in fs.listdir():
            print(f"{e['name']:16s} {e['size']:10d} attr=0x{e['attr']:02x}")
    for name in args.files:
        try:
            data = fs.read(name)
        except KeyError:
            print(f"--- {name}: NOT FOUND ---", file=sys.stderr)
            continue
        print(f"===== {name} ({len(data)} bytes) =====")
        sys.stdout.write(data.decode("cp1252", "replace"))
        print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
