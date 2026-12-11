#!/usr/bin/env python3
"""Builds the BIOS boot disk: bios.bin (boot sector and stage 2, 32 sectors) followed by
kernel.bin, padded to whole 16-head, 63-sector cylinders so CHS-only BIOSes see a sane
geometry. Patches the kernel sector count and the command line into stage 2.

usage: mkdisk.py bios.bin kernel.bin out.img [kernel command line]
"""
import sys

CYL = 16 * 63 * 512


def main():
    bios_path, kernel_path, out_path = sys.argv[1:4]
    cmdline = " ".join(sys.argv[4:]).encode()
    bios = bytearray(open(bios_path, "rb").read())
    kernel = open(kernel_path, "rb").read()
    if len(bios) != 32 * 512:
        sys.exit(f"bios.bin is {len(bios)} bytes, expected {32 * 512}")
    if len(cmdline) > 119:
        sys.exit("command line longer than 119 bytes")
    sectors = (len(kernel) + 511) // 512
    k = bios.find(b"VIBEKSEC")
    c = bios.find(b"VIBECMDL")
    if k < 0 or c < 0:
        sys.exit("markers not found in bios.bin")
    bios[k + 8:k + 12] = sectors.to_bytes(4, "little")
    bios[c + 8] = 1 if b"novbe" in cmdline.split() else 0
    bios[c + 9:c + 9 + 120] = cmdline + bytes(120 - len(cmdline))
    img = bytes(bios) + kernel + bytes(sectors * 512 - len(kernel))
    size = (len(img) + CYL - 1) // CYL * CYL
    img += bytes(size - len(img))
    open(out_path, "wb").write(img)
    print(f"{out_path}: {len(img)} bytes, kernel {sectors} sectors at LBA 32, cmdline {cmdline.decode()!r}")


if __name__ == "__main__":
    main()
