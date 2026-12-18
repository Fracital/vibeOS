/* Compact PE32 linker script for vibeapp_real.exe (<= 3584 bytes, 1 NTFS cluster). */
OUTPUT_FORMAT(pei-i386)
SECTIONS {
  . = SIZEOF_HEADERS;
  . = ALIGN(0x1000);
  .text __image_base__ + 0x1000 : {
    *(.text*)
    *(.rdata*)
    *(.rodata*)
  }
  .idata BLOCK(0x1000) : {
    SORT(*)(.idata$2)
    SORT(*)(.idata$3)
    LONG(0); LONG(0); LONG(0); LONG(0); LONG(0);
    SORT(*)(.idata$4)
    SORT(*)(.idata$5)
    SORT(*)(.idata$6)
    SORT(*)(.idata$7)
  }
  /DISCARD/ : {
    *(.eh_frame*)
    *(.comment*)
    *(.reloc*)
    *(.ctors*)
    *(.dtors*)
  }
}
