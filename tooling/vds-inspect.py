#!/usr/bin/env python3
"""Inspect a VDS1 snapshot: CPU registers, VGA text buffer (0xB8000), and search strings in dirty disk sectors."""

import argparse
import base64
import json
import struct
import sys

PAGE = 4096


def load_vds(path):
    with open(path, "rb") as f:
        hdr = f.read(12)
        if hdr[:4] != b"VDS1":
            raise ValueError(f"not VDS1: {hdr[:4]!r}")
        meta_len = struct.unpack_from("<I", hdr, 8)[0]
        meta = json.loads(f.read(meta_len).decode("utf-8"))
        ram_count = struct.unpack("<I", f.read(4))[0]
        ram_pages = {}
        for _ in range(ram_count):
            idx = struct.unpack("<I", f.read(4))[0]
            ram_pages[idx] = f.read(PAGE)
        vram_count = struct.unpack("<I", f.read(4))[0]
        f.seek(vram_count * (4 + PAGE), 1)
        vga_count = struct.unpack("<I", f.read(4))[0]
        vga_pages = {}
        for _ in range(vga_count):
            idx = struct.unpack("<I", f.read(4))[0]
            vga_pages[idx] = f.read(PAGE)
    return meta, ram_pages, vga_pages


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("vds")
    ap.add_argument("--dirty", action="store_true", help="Dump printable runs from ide.drives[0].deviceDirtySectors")
    ap.add_argument("--grep", default=None, help="Search ASCII substring in dirty sectors")
    args = ap.parse_args()

    meta, ram_pages, vga_pages = load_vds(args.vds)
    cpu = meta.get("cpu", {})
    print("CPU:", {k: cpu.get(k) for k in ("eip", "ip", "esp", "cs", "cr0", "cr3", "halted") if k in cpu})

    # VGA text memory lives in VGA planes 0..1 or RAM 0xB8000 (page 0xB8)
    for label, pages in [("RAM 0xB8", ram_pages.get(0xB8)), ("VGA plane0", vga_pages.get(0))]:
        if pages:
            chars = "".join(chr(pages[i]) if 32 <= pages[i] < 127 else " " for i in range(0, min(4000, len(pages)), 2))
            lines = [chars[r * 80 : (r + 1) * 80].rstrip() for r in range(25)]
            nonempty = [l for l in lines if l]
            if nonempty:
                print(f"=== {label} ===")
                for l in nonempty:
                    print(l)

    drives = meta.get("ide", {}).get("drives", [])
    print("IDE drives:", len(drives))
    for i, d in enumerate(drives):
        if not isinstance(d, dict):
            continue
        ds = d.get("deviceDirtySectors", [])
        print(f"  drive[{i}] dirty sectors: {len(ds)}")
        if args.dirty or args.grep:
            for s in ds:
                raw = base64.b64decode(s["dataB64"])
                txt = raw.decode("ascii", "ignore")
                if args.grep:
                    if args.grep.lower() in txt.lower():
                        print(f"    LBA {s['lba']}: {txt!r}")
                elif len("".join(c for c in txt if 32 <= ord(c) < 127)) > 30:
                    cleaned = "".join(c if (32 <= ord(c) < 127 or c in "\r\n\t") else "." for c in txt)
                    print(f"    LBA {s['lba']}: {cleaned[:200]}")


if __name__ == "__main__":
    main()
