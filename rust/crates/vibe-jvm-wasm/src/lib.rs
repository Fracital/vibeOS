//! Standalone zero-import `no_std` Rust/WASM JVM core for `src/nt/java/jvm.ts`:
//! - Java `.class` header parser (`0xCAFEBABE`, minor, major, constant_pool_count)
//! - Bytecode opcode length lookup
//! - Operand-stack integer arithmetic micro-VM (`iconst`, `bipush`, `iadd`, `isub`, `imul`,
//!   `idiv`, `ineg`, `dup`, `swap`, `pop`, `ireturn`)

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const JVM_VERSION: u32 = 1;
pub const CLASS_MAGIC: u32 = 0xCAFE_BABE;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct ClassHeader {
    pub valid: u32,
    pub minor: u16,
    pub major: u16,
    pub cp_count: u16,
    pub _pad: u16,
}

pub fn parse_class_header(data: &[u8]) -> ClassHeader {
    if data.len() < 10 { return ClassHeader::default(); }
    let magic = u32::from_be_bytes([data[0], data[1], data[2], data[3]]);
    if magic != CLASS_MAGIC { return ClassHeader::default(); }
    let minor = u16::from_be_bytes([data[4], data[5]]);
    let major = u16::from_be_bytes([data[6], data[7]]);
    let cp_count = u16::from_be_bytes([data[8], data[9]]);
    ClassHeader { valid: 1, minor, major, cp_count, _pad: 0 }
}

/// Returns instruction byte length for common JVM opcodes (0 for variable-length tableswitch/lookupswitch).
#[inline]
pub fn opcode_len(op: u8) -> u32 {
    match op {
        0x10 | 0x12 | 0x15..=0x19 | 0x36..=0x3a | 0xa9 | 0xbc => 2,
        0x11 | 0x13 | 0x14 | 0x84 | 0x99..=0xa8 | 0xb2..=0xb8 | 0xbb | 0xbd | 0xc0 | 0xc1 => 3,
        0xc5 => 4,
        0xb9 | 0xba | 0xc8 | 0xc9 => 5,
        0xaa | 0xab | 0xc4 => 0,
        _ => 1,
    }
}

/// Executes integer JVM bytecode on a 64-slot operand stack and returns the `ireturn` value.
pub fn exec_int_bytecode(code: &[u8]) -> i32 {
    let mut stack = [0i32; 64];
    let mut sp = 0usize;
    let mut pc = 0usize;
    while pc < code.len() {
        let op = code[pc];
        pc += 1;
        match op {
            0x02..=0x08 => { // iconst_m1 .. iconst_5
                if sp < 64 { stack[sp] = (op as i32) - 3; sp += 1; }
            }
            0x10 => { // bipush
                if pc < code.len() && sp < 64 {
                    stack[sp] = (code[pc] as i8) as i32;
                    sp += 1;
                    pc += 1;
                }
            }
            0x57 => { if sp > 0 { sp -= 1; } } // pop
            0x59 => { if sp > 0 && sp < 64 { stack[sp] = stack[sp - 1]; sp += 1; } } // dup
            0x5f => { if sp >= 2 { stack.swap(sp - 1, sp - 2); } } // swap
            0x60 => { if sp >= 2 { sp -= 1; stack[sp - 1] = stack[sp - 1].wrapping_add(stack[sp]); } } // iadd
            0x64 => { if sp >= 2 { sp -= 1; stack[sp - 1] = stack[sp - 1].wrapping_sub(stack[sp]); } } // isub
            0x68 => { if sp >= 2 { sp -= 1; stack[sp - 1] = stack[sp - 1].wrapping_mul(stack[sp]); } } // imul
            0x6c => { if sp >= 2 { sp -= 1; let b = stack[sp]; stack[sp - 1] = if b != 0 { stack[sp - 1].wrapping_div(b) } else { 0 }; } } // idiv
            0x74 => { if sp > 0 { stack[sp - 1] = stack[sp - 1].wrapping_neg(); } } // ineg
            0xac => { return if sp > 0 { stack[sp - 1] } else { 0 }; } // ireturn
            _ => {}
        }
    }
    if sp > 0 { stack[sp - 1] } else { 0 }
}

static mut IN_BUF: [u8; 4096] = [0; 4096];
static mut LAST_HDR: ClassHeader = ClassHeader { valid: 0, minor: 0, major: 0, cp_count: 0, _pad: 0 };

#[unsafe(no_mangle)] pub extern "C" fn jvm_version() -> u32 { JVM_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn jvm_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn jvm_hdr_ptr() -> *const ClassHeader { core::ptr::addr_of!(LAST_HDR) }
#[unsafe(no_mangle)] pub extern "C" fn jvm_opcode_len(op: u32) -> u32 { opcode_len(op as u8) }

#[unsafe(no_mangle)]
pub extern "C" fn jvm_parse_class_header(len: u32) -> u32 {
    let n = (len as usize).min(4096);
    unsafe {
        let h = parse_class_header(&(&*core::ptr::addr_of!(IN_BUF))[..n]);
        LAST_HDR = h;
        h.valid
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn jvm_exec_int(len: u32) -> i32 {
    let n = (len as usize).min(4096);
    unsafe { exec_int_bytecode(&(&*core::ptr::addr_of!(IN_BUF))[..n]) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn class_and_exec() {
        let hdr = [0xCA, 0xFE, 0xBA, 0xBE, 0x00, 0x00, 0x00, 0x34, 0x00, 0x10];
        let h = parse_class_header(&hdr);
        assert_eq!((h.valid, h.major, h.cp_count), (1, 52, 16));
        // (10 + 5) * 3 - 2 = 43
        let code = [0x10, 10, 0x08, 0x60, 0x06, 0x68, 0x05, 0x64, 0xac];
        assert_eq!(exec_int_bytecode(&code), 43);
    }
}
