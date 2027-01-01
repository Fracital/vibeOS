//! VMware VMMouse backdoor device (I/O ports 0x5658 / 0x5659, magic 0x564D5868 'VMXh').
//!
//! Matches `src/dos/vmmouse.ts` with `CMD_GETVERSION` (10), `CMD_ABSPOINTER_DATA` (39),
//! `CMD_ABSPOINTER_STATUS` (40), `CMD_ABSPOINTER_COMMAND` (41), ring queue, and binary snapshots.

use std::collections::VecDeque;

use super::{BinReader, SnapshotError};

pub const VMPORT_PORT: u16 = 0x5658;
pub const VMPORT_PORT_HB: u16 = 0x5659;
pub const VMMOUSE_MAGIC: u32 = 0x564D_5868; // 'VMXh'
pub const VMMOUSE_VERSION: u32 = 6;
pub const VMMOUSE_VERSION_ID: u32 = 0x3442_554A; // 'JUB4'

pub const VMMOUSE_CMD_GETVERSION: u16 = 10;
pub const VMMOUSE_CMD_ABSPOINTER_DATA: u16 = 39;
pub const VMMOUSE_CMD_ABSPOINTER_STATUS: u16 = 40;
pub const VMMOUSE_CMD_ABSPOINTER_COMMAND: u16 = 41;

pub const VMMOUSE_SUBCMD_ENABLE: u32 = 0x4541_4552;
pub const VMMOUSE_SUBCMD_DISABLE: u32 = 0x0000_00F5;
pub const VMMOUSE_SUBCMD_REQUEST_ABSOLUTE: u32 = 0x5342_4152;
pub const VMMOUSE_SUBCMD_REQUEST_RELATIVE: u32 = 0x454C_4552;

pub const VMMOUSE_LEFT_BUTTON: u32 = 0x20;
pub const VMMOUSE_RIGHT_BUTTON: u32 = 0x10;
pub const VMMOUSE_MIDDLE_BUTTON: u32 = 0x08;
pub const VMMOUSE_RELATIVE_PACKET: u32 = 0x0001_0000;
pub const VMMOUSE_ERROR_STATUS: u32 = 0xFFFF_0000;

pub const VMMOUSE_QUEUE_MAX_WORDS: usize = 1024;

const SNAPSHOT_MAGIC: [u8; 4] = *b"VMMO";
const SNAPSHOT_VERSION: u32 = 1;

/// CPU register snapshot passed to the VMware backdoor I/O port handler.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct VmportRegs {
    pub eax: u32,
    pub ebx: u32,
    pub ecx: u32,
    pub edx: u32,
    pub esi: u32,
    pub edi: u32,
    pub ebp: u32,
}

/// Scale a guest pixel coordinate into the 0..65535 VMMouse range.
pub fn scale_to_vmmouse_coord(coord: f64, screen_size: u32) -> u16 {
    if screen_size <= 1 {
        return 0;
    }
    let span = (screen_size - 1) as f64;
    let clamped = coord.round().clamp(0.0, span);
    // Center within the pixel bucket so guest drivers computing (raw * screen_size) >> 16
    // land on the exact pixel instead of truncating 1px short (e.g. Win95 vmmouse.vxd).
    (((clamped + 0.5) * 65536.0) / (screen_size as f64)).floor().clamp(0.0, 65535.0) as u16
}

/// Encode standard button mask (bit0=L, bit1=R, bit2=M) into VMMouse status word.
pub fn encode_vmmouse_buttons(buttons: u8, relative: bool) -> u32 {
    let mut flags = if relative { VMMOUSE_RELATIVE_PACKET } else { 0 };
    if (buttons & 0x01) != 0 {
        flags |= VMMOUSE_LEFT_BUTTON;
    }
    if (buttons & 0x02) != 0 {
        flags |= VMMOUSE_RIGHT_BUTTON;
    }
    if (buttons & 0x04) != 0 {
        flags |= VMMOUSE_MIDDLE_BUTTON;
    }
    flags
}

/// VMware VMMouse backdoor state machine.
#[derive(Debug, Clone)]
pub struct VmMouse {
    enabled: bool,
    absolute: bool,
    status: u16,
    queue: VecDeque<u32>,
    last_x: u16,
    last_y: u16,
    last_buttons: u8,
}

impl Default for VmMouse {
    fn default() -> Self {
        Self::new()
    }
}

impl VmMouse {
    pub fn new() -> Self {
        Self {
            enabled: false,
            absolute: false,
            status: 0xFFFF,
            queue: VecDeque::new(),
            last_x: 0,
            last_y: 0,
            last_buttons: 0,
        }
    }

    pub fn reset(&mut self) {
        self.enabled = false;
        self.absolute = false;
        self.status = 0xFFFF;
        self.queue.clear();
        self.last_x = 0;
        self.last_y = 0;
        self.last_buttons = 0;
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled
    }

    pub fn is_absolute_active(&self) -> bool {
        self.enabled && self.absolute
    }

    pub fn is_relative_requested(&self) -> bool {
        self.enabled && !self.absolute
    }

    pub fn status(&self) -> u16 {
        self.status
    }

    pub fn queue_len(&self) -> usize {
        self.queue.len()
    }

    pub fn last_x(&self) -> u16 {
        self.last_x
    }

    pub fn last_y(&self) -> u16 {
        self.last_y
    }

    pub fn last_buttons(&self) -> u8 {
        self.last_buttons
    }

    fn push_word(&mut self, word: u32) {
        if self.queue.len() >= VMMOUSE_QUEUE_MAX_WORDS {
            // Drop oldest 4-word event to keep latest pointer state fresh.
            for _ in 0..4.min(self.queue.len()) {
                self.queue.pop_front();
            }
        }
        self.queue.push_back(word);
    }

    /// Queue a 4-word absolute pointer packet (0..65535 scaled x, y).
    /// Returns true if enabled and a PS/2 IRQ12 doorbell packet should be pushed.
    pub fn set_absolute_position(
        &mut self,
        x: f64,
        y: f64,
        screen_width: u32,
        screen_height: u32,
        buttons: u8,
        wheel: i32,
    ) -> bool {
        let sx = scale_to_vmmouse_coord(x, screen_width);
        let sy = scale_to_vmmouse_coord(y, screen_height);
        let btn = buttons & 0x07;
        let z = wheel.clamp(-127, 127) as i32 as u32;
        self.last_x = sx;
        self.last_y = sy;
        self.last_buttons = btn;

        if !self.enabled {
            return false;
        }

        let status_word = encode_vmmouse_buttons(btn, !self.absolute);
        self.push_word(status_word);
        self.push_word(sx as u32);
        self.push_word(sy as u32);
        self.push_word(z);
        true
    }

    /// Queue a 4-word relative packet (signed dx, dy) even while absolute mode is active.
    /// Returns true if enabled and a PS/2 IRQ12 doorbell packet should be pushed.
    pub fn push_relative_packet(&mut self, dx: i32, dy: i32, buttons: u8, wheel: i32) -> bool {
        if !self.enabled {
            return false;
        }
        let btn = buttons & 0x07;
        self.last_buttons = btn;
        self.push_word(encode_vmmouse_buttons(btn, true));
        self.push_word(dx as u32);
        self.push_word(dy as u32);
        self.push_word(wheel.clamp(-127, 127) as u32);
        true
    }

    /// Check port (`0x5658` or `0x5659`) and dispatch VMware backdoor command if `EAX == VMMOUSE_MAGIC`.
    pub fn handle_port_io(&mut self, port: u16, regs: &mut VmportRegs) -> bool {
        if port != VMPORT_PORT && port != VMPORT_PORT_HB {
            return false;
        }
        self.handle_backdoor(regs)
    }

    /// Execute a VMware backdoor command directly against CPU registers.
    pub fn handle_backdoor(&mut self, regs: &mut VmportRegs) -> bool {
        if regs.eax != VMMOUSE_MAGIC {
            return false;
        }
        let cmd = (regs.ecx & 0xFFFF) as u16;
        match cmd {
            VMMOUSE_CMD_GETVERSION => {
                regs.eax = VMMOUSE_VERSION;
                regs.ebx = VMMOUSE_MAGIC;
                regs.ecx = 0x0001_0000;
                true
            }
            VMMOUSE_CMD_ABSPOINTER_STATUS => {
                if self.status == 0xFFFF {
                    regs.eax = VMMOUSE_ERROR_STATUS;
                } else {
                    regs.eax = ((self.status as u32) << 16) | ((self.queue.len() as u32) & 0xFFFF);
                }
                true
            }
            VMMOUSE_CMD_ABSPOINTER_DATA => {
                let words = (regs.ebx & 0xFFFF).min(4);
                if words >= 1 {
                    regs.eax = self.queue.pop_front().unwrap_or(0);
                }
                if words >= 2 {
                    regs.ebx = self.queue.pop_front().unwrap_or(0);
                }
                if words >= 3 {
                    regs.ecx = self.queue.pop_front().unwrap_or(0);
                }
                if words >= 4 {
                    regs.edx = self.queue.pop_front().unwrap_or(0);
                }
                true
            }
            VMMOUSE_CMD_ABSPOINTER_COMMAND => {
                match regs.ebx {
                    VMMOUSE_SUBCMD_ENABLE => {
                        self.queue.clear();
                        self.enabled = true;
                        self.status = 0;
                        self.push_word(VMMOUSE_VERSION_ID);
                    }
                    VMMOUSE_SUBCMD_DISABLE => {
                        self.queue.clear();
                        self.enabled = false;
                        self.absolute = false;
                        self.status = 0xFFFF;
                    }
                    VMMOUSE_SUBCMD_REQUEST_ABSOLUTE => {
                        self.enabled = true;
                        self.absolute = true;
                        self.status = 0;
                    }
                    VMMOUSE_SUBCMD_REQUEST_RELATIVE => {
                        self.enabled = true;
                        self.absolute = false;
                        self.status = 0;
                    }
                    _ => {}
                }
                true
            }
            _ => false,
        }
    }

    pub fn to_snapshot(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(24 + self.queue.len() * 4);
        out.extend_from_slice(&SNAPSHOT_MAGIC);
        out.extend_from_slice(&SNAPSHOT_VERSION.to_le_bytes());
        out.push(u8::from(self.enabled));
        out.push(u8::from(self.absolute));
        out.extend_from_slice(&self.status.to_le_bytes());
        out.extend_from_slice(&self.last_x.to_le_bytes());
        out.extend_from_slice(&self.last_y.to_le_bytes());
        out.push(self.last_buttons & 0x07);
        out.extend_from_slice(&(self.queue.len() as u32).to_le_bytes());
        for &w in &self.queue {
            out.extend_from_slice(&w.to_le_bytes());
        }
        out
    }

    pub fn from_snapshot(&mut self, data: &[u8]) -> Result<(), SnapshotError> {
        let mut r = BinReader::new(data);
        if r.read_bytes(4)? != SNAPSHOT_MAGIC {
            return Err(SnapshotError::InvalidMagic);
        }
        let ver = r.read_u32()?;
        if ver != SNAPSHOT_VERSION {
            return Err(SnapshotError::UnsupportedVersion(ver));
        }
        let enabled = r.read_bool()?;
        let absolute = r.read_bool()?;
        let status = r.read_u16()?;
        let last_x = r.read_u16()?;
        let last_y = r.read_u16()?;
        let last_buttons = r.read_u8()? & 0x07;
        let qlen = r.read_u32()? as usize;
        if qlen > VMMOUSE_QUEUE_MAX_WORDS {
            return Err(SnapshotError::InvalidData("vmmouse queue too large"));
        }
        let mut queue = VecDeque::with_capacity(qlen);
        for _ in 0..qlen {
            queue.push_back(r.read_u32()?);
        }

        self.enabled = enabled;
        self.absolute = absolute;
        self.status = status;
        self.last_x = last_x;
        self.last_y = last_y;
        self.last_buttons = last_buttons;
        self.queue = queue;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vmmouse_handshake_packets_and_snapshot() {
        let mut vm = VmMouse::new();

        // GETVERSION on port 0x5658
        let mut regs = VmportRegs {
            eax: VMMOUSE_MAGIC,
            ecx: VMMOUSE_CMD_GETVERSION as u32,
            ..Default::default()
        };
        assert!(vm.handle_port_io(VMPORT_PORT, &mut regs));
        assert_eq!(regs.eax, VMMOUSE_VERSION);
        assert_eq!(regs.ebx, VMMOUSE_MAGIC);

        // ENABLE -> queues VERSION_ID
        regs = VmportRegs {
            eax: VMMOUSE_MAGIC,
            ebx: VMMOUSE_SUBCMD_ENABLE,
            ecx: VMMOUSE_CMD_ABSPOINTER_COMMAND as u32,
            ..Default::default()
        };
        assert!(vm.handle_backdoor(&mut regs));
        assert!(vm.is_enabled());
        assert_eq!(vm.queue_len(), 1);

        // Read VERSION_ID via DATA
        regs = VmportRegs {
            eax: VMMOUSE_MAGIC,
            ebx: 1,
            ecx: VMMOUSE_CMD_ABSPOINTER_DATA as u32,
            ..Default::default()
        };
        assert!(vm.handle_backdoor(&mut regs));
        assert_eq!(regs.eax, VMMOUSE_VERSION_ID);

        // REQUEST_ABSOLUTE
        regs = VmportRegs {
            eax: VMMOUSE_MAGIC,
            ebx: VMMOUSE_SUBCMD_REQUEST_ABSOLUTE,
            ecx: VMMOUSE_CMD_ABSPOINTER_COMMAND as u32,
            ..Default::default()
        };
        assert!(vm.handle_backdoor(&mut regs));
        assert!(vm.is_absolute_active());

        // Push absolute position + snapshot roundtrip
        assert!(vm.set_absolute_position(320.0, 240.0, 640, 480, 0x05, -2));
        let snap = vm.to_snapshot();
        let mut vm2 = VmMouse::new();
        vm2.from_snapshot(&snap).unwrap();

        // Check STATUS reports 4 words
        regs = VmportRegs {
            eax: VMMOUSE_MAGIC,
            ecx: VMMOUSE_CMD_ABSPOINTER_STATUS as u32,
            ..Default::default()
        };
        assert!(vm2.handle_backdoor(&mut regs));
        assert_eq!(regs.eax, 4);

        // Read 4 words
        regs = VmportRegs {
            eax: VMMOUSE_MAGIC,
            ebx: 4,
            ecx: VMMOUSE_CMD_ABSPOINTER_DATA as u32,
            ..Default::default()
        };
        assert!(vm2.handle_backdoor(&mut regs));
        assert_eq!(regs.eax, VMMOUSE_LEFT_BUTTON | VMMOUSE_MIDDLE_BUTTON);
        assert_eq!(regs.ebx, scale_to_vmmouse_coord(320.0, 640) as u32);
        assert_eq!(regs.ecx, scale_to_vmmouse_coord(240.0, 480) as u32);
        assert_eq!(regs.edx as i32, -2);
    }

    #[test]
    fn vmmouse_relative_nudge_and_disable() {
        let mut vm = VmMouse::new();
        let mut regs = VmportRegs {
            eax: VMMOUSE_MAGIC,
            ebx: VMMOUSE_SUBCMD_REQUEST_ABSOLUTE,
            ecx: VMMOUSE_CMD_ABSPOINTER_COMMAND as u32,
            ..Default::default()
        };
        vm.handle_backdoor(&mut regs);
        assert!(vm.push_relative_packet(-1, 2, 0x02, 0));

        regs = VmportRegs {
            eax: VMMOUSE_MAGIC,
            ebx: 4,
            ecx: VMMOUSE_CMD_ABSPOINTER_DATA as u32,
            ..Default::default()
        };
        vm.handle_backdoor(&mut regs);
        assert_eq!(regs.eax, VMMOUSE_RELATIVE_PACKET | VMMOUSE_RIGHT_BUTTON);
        assert_eq!(regs.ebx as i32, -1);
        assert_eq!(regs.ecx as i32, 2);

        regs = VmportRegs {
            eax: VMMOUSE_MAGIC,
            ebx: VMMOUSE_SUBCMD_DISABLE,
            ecx: VMMOUSE_CMD_ABSPOINTER_COMMAND as u32,
            ..Default::default()
        };
        vm.handle_backdoor(&mut regs);
        assert!(!vm.is_enabled());

        regs = VmportRegs {
            eax: VMMOUSE_MAGIC,
            ecx: VMMOUSE_CMD_ABSPOINTER_STATUS as u32,
            ..Default::default()
        };
        vm.handle_backdoor(&mut regs);
        assert_eq!(regs.eax, VMMOUSE_ERROR_STATUS);
    }
}
