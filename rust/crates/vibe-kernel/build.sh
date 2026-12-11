#!/usr/bin/env bash
# Builds every vibe-kernel boot artifact into $VIBENATIVE_BUILD (default
# ~/.cache/vibenative-build/kernel):
#   kernel.elf      the linked kernel (symbols, for addr2line)
#   kernel.bin      flat image for QEMU -kernel (Multiboot 1) and the loaders
#   esp/            EFI system partition tree with EFI/BOOT/BOOTX64.EFI (UEFI loader + kernel)
#   disk.img        BIOS-bootable disk: boot sector, stage 2, kernel (vibeDOS, QEMU -hda)
# Usage: build.sh [kernel command line for disk.img]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="${VIBENATIVE_BUILD:-$HOME/.cache/vibenative-build/kernel}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/vibeos-cargo-target}"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-8}"
mkdir -p "$out/esp/EFI/BOOT"
cd "$here"

cargo build --release --target x86_64-unknown-none -p vibe-kernel
cp "$CARGO_TARGET_DIR/x86_64-unknown-none/release/vibe-kernel" "$out/kernel.elf"
objcopy -O binary "$out/kernel.elf" "$out/kernel.bin"

VIBE_KERNEL_BIN="$out/kernel.bin" cargo build --release --target x86_64-unknown-uefi -p vibe-kernel-efi
cp "$CARGO_TARGET_DIR/x86_64-unknown-uefi/release/vibe-kernel-efi.efi" "$out/esp/EFI/BOOT/BOOTX64.EFI"

as --32 -o "$out/bios.o" bios/boot.S
ld -m elf_i386 -Ttext=0x7C00 --oformat binary -o "$out/bios.bin" "$out/bios.o"
python3 bios/mkdisk.py "$out/bios.bin" "$out/kernel.bin" "$out/disk.img" "$@"

ls -l "$out/kernel.bin" "$out/esp/EFI/BOOT/BOOTX64.EFI" "$out/disk.img"
