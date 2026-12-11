/* vibe-kernel layout. The image starts at physical 1 MiB with the Multiboot headers and
 * the 32-bit entry (.boot, identity addressed). Everything else runs in the higher half at
 * KERNEL_VMA + physical address. A UEFI load at another physical address keeps the same
 * virtual layout: the loader maps KERNEL_VMA to (load address - 1 MiB). */
ENTRY(_start32)

KERNEL_PHYS = 0x100000;
KERNEL_VMA  = 0xffffffff80000000;

SECTIONS
{
	. = KERNEL_PHYS;
	__image_start_phys = .;

	.boot : {
		KEEP(*(.multiboot))
		*(.boot.text)
		*(.boot.data)
	}
	.boot.bss (NOLOAD) : ALIGN(4096) {
		*(.boot.bss)
	}

	. = ALIGN(4096);
	. += KERNEL_VMA;
	__kernel_virt_start = .;

	.text : AT(ADDR(.text) - KERNEL_VMA) ALIGN(4096) {
		__text_start = .;
		*(.text.entry)
		*(.text .text.*)
		__text_end = .;
	}
	.rodata : AT(ADDR(.rodata) - KERNEL_VMA) ALIGN(4096) {
		__rodata_start = .;
		*(.rodata .rodata.*)
		*(.eh_frame*)
		__rodata_end = .;
	}
	.data : AT(ADDR(.data) - KERNEL_VMA) ALIGN(4096) {
		__data_start = .;
		*(.data .data.*)
		*(.got .got.*)
	}
	__load_end_phys = LOADADDR(.data) + SIZEOF(.data);
	.bss (NOLOAD) : AT(ADDR(.bss) - KERNEL_VMA) ALIGN(16) {
		*(.bss .bss.*)
		*(COMMON)
		. = ALIGN(4096);
		__data_end = .;
	}
	__bss_end_phys = LOADADDR(.bss) + SIZEOF(.bss);
	__kernel_virt_end = .;

	/DISCARD/ : {
		*(.comment)
		*(.note*)
	}
}
