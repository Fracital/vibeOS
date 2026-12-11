//! Guest address layout shared by the reference child and src/dos/cpuDiffHarness.ts.
//! The harness hardcodes the same selector values and segment bases; change both together.

/// 16-bit mode: code, data and stack segments are LDT entries with this base and a 64 KiB limit.
pub const SEG16_BASE: u64 = 0x0002_0000;
/// FS and GS in 16 and 32-bit modes: an LDT data segment (selector 0x17) at this base, 64 KiB.
pub const FS32_BASE: u64 = 0x7FFD_0000;

pub const SEL_CODE32: u16 = 0x23;
pub const SEL_DATA: u16 = 0x2B;
pub const SEL_CODE64: u16 = 0x33;
pub const SEL_LDT_CODE16: u16 = 0x07;
pub const SEL_LDT_DATA16: u16 = 0x0F;
pub const SEL_LDT_FS32: u16 = 0x17;

/// 64-bit layout: code above 4 GiB catches RIP truncation, a low code page covers addr32 and
/// RIP-relative forms that wrap.
pub const CODE64_HIGH: u64 = 0x0000_2000_0040_0000;
pub const CODE64_LOW: u64 = 0x0040_0000;
pub const DATA64: u64 = 0x0000_3000_0000_0000;
pub const DATA_LOW: u64 = 0x1000_0000;
pub const STACK64: u64 = 0x0000_3000_0100_0000;

pub const CODE32: u64 = 0x0040_1000;
pub const STACK32: u64 = 0x0012_0000;

/// 16-bit offsets inside SEG16_BASE.
pub const CODE16: u64 = 0x1000;
pub const DATA16: u64 = 0x4000;
pub const STACK16: u64 = 0xE000;

/// Bytes of the data region that memory operands are steered into.
pub const DATA_SPAN: u64 = 0x8000;

/// The reference child's syscall stub page; never handed to a case.
pub const STUB_ADDR: u64 = 0x0000_6fff_0000_0000;

/// At most this many pages per case (initial plus demand-mapped).
pub const MAX_PAGES: usize = 24;

/// Linear ranges a case page may never occupy: the null area below mmap_min_addr and the top
/// 64 KiB of the 32-bit space, where the harness keeps its GDT and LDT.
pub fn page_forbidden(addr: u64) -> bool {
    addr < 0x10000 || (0xFFFF_0000..0x1_0000_0000).contains(&addr) || addr >= 0x0000_7000_0000_0000
}
