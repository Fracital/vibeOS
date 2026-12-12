// Bulk guest physical memory copies for bus master devices (IDE BMDMA, AHCI, NE2000 remote DMA).
// A per-byte readPhysFast8/writePhysFast8 loop costs a bounds check, an A20 mask and a JIT page
// probe per byte, which made a 128 KiB disk read spend most of its time in the copy. Plain RAM
// ranges are copied with one TypedArray.set; anything that touches MMIO, the VGA hole, BIOS ROM,
// or a page holding JIT translated code goes through the per-byte path so MMIO side effects and
// self-modifying-code invalidation stay exact. PCI bus masters do not see the A20 gate (A20M# is a
// CPU input), so addresses are used as is.

import { CONVENTIONAL_END, type DosMemory } from './memory';

function isPlainRam(memory: DosMemory, addr: number, len: number): boolean {
	if (memory.hasLowMmio || len <= 0) return false;
	const end = addr + len;
	if (end <= CONVENTIONAL_END) return true;
	return addr >= 0x100000 && end <= memory.ramSize;
}

function touchesJitCode(memory: DosMemory, addr: number, len: number): boolean {
	if (!memory.hasJitPages) return false;
	const pages = memory.jitCodePages;
	const last = (addr + len - 1) >>> 12;
	for (let p = addr >>> 12; p <= last; p++) {
		if (p < pages.length && pages[p] !== 0) return true;
	}
	return false;
}

// copies len bytes from guest physical memory at addr into dest[destOff..]
export function dmaReadGuest(memory: DosMemory, addr: number, dest: Uint8Array, destOff: number, len: number): void {
	const a = addr >>> 0;
	if (isPlainRam(memory, a, len)) {
		dest.set(memory.ram.subarray(a, a + len), destOff);
		return;
	}
	for (let i = 0; i < len; i++) dest[destOff + i] = memory.readPhysFast8((a + i) >>> 0);
}

// copies src[srcOff..srcOff+len) into guest physical memory at addr
export function dmaWriteGuest(memory: DosMemory, addr: number, src: Uint8Array, srcOff: number, len: number): void {
	const a = addr >>> 0;
	if (isPlainRam(memory, a, len) && !touchesJitCode(memory, a, len)) {
		memory.ram.set(src.subarray(srcOff, srcOff + len), a);
		return;
	}
	for (let i = 0; i < len; i++) memory.writePhysFast8((a + i) >>> 0, src[srcOff + i]);
}
