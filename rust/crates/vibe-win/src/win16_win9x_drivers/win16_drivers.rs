//! Win16 `.DRV` and `.DLL` driver subsystems for Windows 1.x/2.x/3.x/9x:
//! - `comm.drv` (`CommDrv`): 16-bit serial/parallel I/O (`COM1..COM4`, `LPT1..LPT3`)
//! - `system.drv` (`SystemDrv`): system timers, tick count, `InquireSystem`, 80x87 state size
//! - `keyboard.drv`, `mouse.drv`, `display.drv`/`vga.drv`, `sound.drv`/`mmsystem.dll`,
//!   `fonts.dll` (FNT 2.0/3.0 parser), `shell.dll`, `commdlg.dll`, `ddeml.dll`,
//!   `lzexpand.dll` (SZDD LZSS), and `ver.dll` (`Win16DeviceDrivers`).

use std::collections::{BTreeMap, VecDeque};

// ============================================================================
// comm.drv (Win16 Serial & Parallel Port Driver)
// ============================================================================

pub const IE_BADID: i16 = -1;
pub const IE_OPEN: i16 = -2;
pub const IE_NOPEN: i16 = -3;
pub const IE_MEMORY: i16 = -4;
pub const IE_DEFAULT: i16 = -5;
pub const IE_HARDWARE: i16 = -10;
pub const IE_BYTESIZE: i16 = -11;
pub const IE_BAUDRATE: i16 = -12;

pub const CE_RXOVER: u16 = 0x0001;
pub const CE_OVERRUN: u16 = 0x0002;
pub const CE_RXPARITY: u16 = 0x0004;
pub const CE_FRAME: u16 = 0x0008;
pub const CE_BREAK: u16 = 0x0010;
pub const CE_CTSTO: u16 = 0x0020;
pub const CE_DSRTO: u16 = 0x0040;
pub const CE_RLSDTO: u16 = 0x0080;
pub const CE_TXFULL: u16 = 0x0100;
pub const CE_PTO: u16 = 0x0200;
pub const CE_IOE: u16 = 0x0400;
pub const CE_DNS: u16 = 0x0800;
pub const CE_OOP: u16 = 0x1000;
pub const CE_MODE: u16 = 0x8000;

pub const NOPARITY: u8 = 0;
pub const ODDPARITY: u8 = 1;
pub const EVENPARITY: u8 = 2;
pub const MARKPARITY: u8 = 3;
pub const SPACEPARITY: u8 = 4;

pub const ONESTOPBIT: u8 = 0;
pub const ONE5STOPBITS: u8 = 1;
pub const TWOSTOPBITS: u8 = 2;

/// Win16 `DCB` (Device Control Block) used by `comm.drv`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dcb16 {
    pub id: i16,
    pub baud_rate: u16,
    pub byte_size: u8,
    pub parity: u8,
    pub stop_bits: u8,
    pub rls_timeout: u16,
    pub cts_timeout: u16,
    pub dsr_timeout: u16,
    pub flags: u16,
    pub xon_lim: u16,
    pub xoff_lim: u16,
    pub xon_char: u8,
    pub xoff_char: u8,
    pub eof_char: u8,
    pub evt_char: u8,
    pub tx_delay: u16,
}

impl Dcb16 {
    pub fn default_for_port(id: i16) -> Self {
        Self {
            id,
            baud_rate: 9600,
            byte_size: 8,
            parity: NOPARITY,
            stop_bits: ONESTOPBIT,
            rls_timeout: 0,
            cts_timeout: 0,
            dsr_timeout: 0,
            flags: 0x0001, // fBinary
            xon_lim: 128,
            xoff_lim: 128,
            xon_char: 0x11,
            xoff_char: 0x13,
            eof_char: 0x1A,
            evt_char: 0,
            tx_delay: 0,
        }
    }
}

/// Win16 `COMSTAT` structure returned by `GetCommError`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ComStat16 {
    pub status_flags: u8,
    pub cb_in_que: u16,
    pub cb_out_que: u16,
}

#[derive(Debug, Clone)]
struct CommPortState {
    is_lpt: bool,
    open: bool,
    dcb: Dcb16,
    in_cap: usize,
    out_cap: usize,
    rx_queue: VecDeque<u8>,
    tx_queue: VecDeque<u8>,
    error_flags: u16,
    loopback: bool,
}

impl CommPortState {
    fn new(id: i16, is_lpt: bool) -> Self {
        Self {
            is_lpt,
            open: false,
            dcb: Dcb16::default_for_port(id),
            in_cap: 0,
            out_cap: 0,
            rx_queue: VecDeque::new(),
            tx_queue: VecDeque::new(),
            error_flags: 0,
            loopback: false,
        }
    }
}

/// Win16 `comm.drv` implementation managing `COM1..COM4` (IDs `0..=3`) and
/// `LPT1..LPT3` (IDs `0x80..=0x82`).
#[derive(Debug, Clone)]
pub struct CommDrv {
    ports: BTreeMap<i16, CommPortState>,
}

impl Default for CommDrv {
    fn default() -> Self {
        Self::new()
    }
}

impl CommDrv {
    pub fn new() -> Self {
        let mut ports = BTreeMap::new();
        for com_id in 0..4i16 {
            ports.insert(com_id, CommPortState::new(com_id, false));
        }
        for lpt_idx in 0..3i16 {
            let lpt_id = 0x80 + lpt_idx;
            ports.insert(lpt_id, CommPortState::new(lpt_id, true));
        }
        Self { ports }
    }

    pub fn parse_device_id(device: &str) -> Option<i16> {
        let trimmed = device.trim().trim_end_matches(':').to_ascii_uppercase();
        match trimmed.as_str() {
            "COM1" => Some(0),
            "COM2" => Some(1),
            "COM3" => Some(2),
            "COM4" => Some(3),
            "LPT1" => Some(0x80),
            "LPT2" => Some(0x81),
            "LPT3" => Some(0x82),
            _ => None,
        }
    }

    /// Win16 `OpenComm(lpszDevControl, cbInQueue, cbOutQueue)`.
    pub fn open_comm(&mut self, device: &str, cb_in_queue: u16, cb_out_queue: u16) -> Result<i16, i16> {
        let id = Self::parse_device_id(device).ok_or(IE_BADID)?;
        let port = self.ports.get_mut(&id).ok_or(IE_BADID)?;
        if port.open {
            return Err(IE_OPEN);
        }
        let in_cap = if port.is_lpt {
            cb_in_queue as usize
        } else {
            (cb_in_queue as usize).max(64)
        };
        let out_cap = (cb_out_queue as usize).max(64);
        port.open = true;
        port.in_cap = in_cap;
        port.out_cap = out_cap;
        port.rx_queue.clear();
        port.tx_queue.clear();
        port.error_flags = 0;
        port.dcb = Dcb16::default_for_port(id);
        Ok(id)
    }

    /// Win16 `CloseComm(idComDev)`.
    pub fn close_comm(&mut self, cid: i16) -> i16 {
        let Some(port) = self.ports.get_mut(&cid) else {
            return IE_BADID;
        };
        if !port.open {
            return IE_NOPEN;
        }
        port.open = false;
        port.rx_queue.clear();
        port.tx_queue.clear();
        port.error_flags = 0;
        0
    }

    /// Win16 `SetCommState(lpDCB)`.
    pub fn set_comm_state(&mut self, dcb: &Dcb16) -> i16 {
        let Some(port) = self.ports.get_mut(&dcb.id) else {
            return IE_BADID;
        };
        if !port.open {
            return IE_NOPEN;
        }
        if !port.is_lpt {
            if !(5..=8).contains(&dcb.byte_size) {
                return IE_BYTESIZE;
            }
            if dcb.baud_rate < 110 {
                return IE_BAUDRATE;
            }
            if dcb.parity > SPACEPARITY || dcb.stop_bits > TWOSTOPBITS {
                return IE_DEFAULT;
            }
        }
        port.dcb = dcb.clone();
        0
    }

    /// Win16 `GetCommState(idComDev, lpDCB)`.
    pub fn get_comm_state(&self, cid: i16) -> Result<Dcb16, i16> {
        let port = self.ports.get(&cid).ok_or(IE_BADID)?;
        if !port.open {
            return Err(IE_NOPEN);
        }
        Ok(port.dcb.clone())
    }

    /// Win16 `WriteComm(idComDev, lpvBuf, cbWrite)`.
    pub fn write_comm(&mut self, cid: i16, data: &[u8]) -> Result<usize, i16> {
        let port = self.ports.get_mut(&cid).ok_or(IE_BADID)?;
        if !port.open {
            return Err(IE_NOPEN);
        }
        let mut written = 0usize;
        for &b in data {
            if port.loopback && !port.is_lpt {
                if port.rx_queue.len() >= port.in_cap {
                    port.error_flags |= CE_RXOVER;
                    break;
                }
                port.rx_queue.push_back(b);
                written += 1;
            } else {
                if port.tx_queue.len() >= port.out_cap {
                    port.error_flags |= CE_TXFULL;
                    break;
                }
                port.tx_queue.push_back(b);
                written += 1;
            }
        }
        Ok(written)
    }

    /// Win16 `ReadComm(idComDev, lpvBuf, cbRead)`.
    pub fn read_comm(&mut self, cid: i16, max_len: usize) -> Result<Vec<u8>, i16> {
        let port = self.ports.get_mut(&cid).ok_or(IE_BADID)?;
        if !port.open {
            return Err(IE_NOPEN);
        }
        let count = max_len.min(port.rx_queue.len());
        let mut out = Vec::with_capacity(count);
        for _ in 0..count {
            if let Some(b) = port.rx_queue.pop_front() {
                out.push(b);
            }
        }
        Ok(out)
    }

    /// Win16 `GetCommError(idComDev, lpStat)`. Returns `(error_flags, ComStat16)` and
    /// clears latched error flags, matching Win16 `comm.drv` semantics.
    pub fn get_comm_error(&mut self, cid: i16) -> Result<(u16, ComStat16), i16> {
        let port = self.ports.get_mut(&cid).ok_or(IE_BADID)?;
        if !port.open {
            return Err(IE_NOPEN);
        }
        let errs = port.error_flags;
        port.error_flags = 0;
        let stat = ComStat16 {
            status_flags: 0,
            cb_in_que: port.rx_queue.len().min(u16::MAX as usize) as u16,
            cb_out_que: port.tx_queue.len().min(u16::MAX as usize) as u16,
        };
        Ok((errs, stat))
    }

    /// Win16 `FlushComm(idComDev, fnQueue)`: `0` flushes transmit queue, `1` flushes receive queue.
    pub fn flush_comm(&mut self, cid: i16, queue: u8) -> i16 {
        let Some(port) = self.ports.get_mut(&cid) else {
            return IE_BADID;
        };
        if !port.open {
            return IE_NOPEN;
        }
        match queue {
            0 => port.tx_queue.clear(),
            1 => port.rx_queue.clear(),
            _ => return IE_DEFAULT,
        }
        0
    }

    /// Enables or disables internal TX-to-RX loopback on a serial port.
    pub fn set_loopback(&mut self, cid: i16, enabled: bool) -> Result<(), i16> {
        let port = self.ports.get_mut(&cid).ok_or(IE_BADID)?;
        port.loopback = enabled;
        Ok(())
    }

    /// Injects external received bytes into a port's RX queue (simulating remote serial peer).
    pub fn inject_rx(&mut self, cid: i16, data: &[u8]) -> Result<usize, i16> {
        let port = self.ports.get_mut(&cid).ok_or(IE_BADID)?;
        if !port.open {
            return Err(IE_NOPEN);
        }
        let mut pushed = 0usize;
        for &b in data {
            if port.rx_queue.len() >= port.in_cap {
                port.error_flags |= CE_RXOVER;
                break;
            }
            port.rx_queue.push_back(b);
            pushed += 1;
        }
        Ok(pushed)
    }

    /// Drains all transmitted bytes from a port's TX queue (useful for LPT printer or serial peer).
    pub fn drain_tx(&mut self, cid: i16) -> Result<Vec<u8>, i16> {
        let port = self.ports.get_mut(&cid).ok_or(IE_BADID)?;
        if !port.open {
            return Err(IE_NOPEN);
        }
        Ok(port.tx_queue.drain(..).collect())
    }
}

// ============================================================================
// system.drv (Win16 System Timer & Hardware Inquire Driver)
// ============================================================================

pub const MAX_SYSTEM_TIMERS: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SystemDrvError {
    InvalidRate,
    NoFreeTimers,
    InvalidTimerHandle(u16),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemTimer {
    pub handle: u16,
    pub rate_ms: u32,
    pub next_fire_ms: u64,
    pub callback_id: u32,
    pub fire_count: u64,
}

/// Win16 `system.drv` implementation.
#[derive(Debug, Clone)]
pub struct SystemDrv {
    msec_count: u64,
    timer_resolution_ms: u16,
    single_drive_enabled: bool,
    single_drive_floppy_index: u16,
    protected_32bit_fpu: bool,
    next_timer_handle: u16,
    timers: BTreeMap<u16, SystemTimer>,
}

impl Default for SystemDrv {
    fn default() -> Self {
        Self::new()
    }
}

impl SystemDrv {
    pub fn new() -> Self {
        Self {
            msec_count: 0,
            timer_resolution_ms: 55, // 18.2 Hz PIT default in Win16
            single_drive_enabled: false,
            single_drive_floppy_index: 0,
            protected_32bit_fpu: false,
            next_timer_handle: 1,
            timers: BTreeMap::new(),
        }
    }

    pub fn set_timer_resolution_ms(&mut self, ms: u16) {
        self.timer_resolution_ms = ms.max(1);
    }

    pub fn set_protected_32bit_fpu(&mut self, enabled: bool) {
        self.protected_32bit_fpu = enabled;
    }

    /// Win16 `InquireSystem(what, which)` returning `(ax, dx)`.
    /// - `what == 0`: returns timer resolution in ms in `ax`.
    /// - `what == 1`: queries whether drive `which` is a single-drive floppy (`ax = 1` if yes).
    /// - `what == 2`: sets single-drive mode (`which != 0` enables).
    pub fn inquire_system(&mut self, what: u16, which: u16) -> (u16, u16) {
        match what {
            0 => (self.timer_resolution_ms, 0),
            1 => {
                let is_single = self.single_drive_enabled && which == self.single_drive_floppy_index;
                (u16::from(is_single), 0)
            }
            2 => {
                self.single_drive_enabled = which != 0;
                (u16::from(self.single_drive_enabled), 0)
            }
            _ => (0, 0),
        }
    }

    /// Win16 `CreateSystemTimer(wRate, lpfnCallBack)`.
    pub fn create_system_timer(
        &mut self,
        rate_ms: u32,
        callback_id: u32,
    ) -> Result<u16, SystemDrvError> {
        if rate_ms == 0 {
            return Err(SystemDrvError::InvalidRate);
        }
        if self.timers.len() >= MAX_SYSTEM_TIMERS {
            return Err(SystemDrvError::NoFreeTimers);
        }
        let handle = self.next_timer_handle;
        self.next_timer_handle = self.next_timer_handle.wrapping_add(1).max(1);
        let effective_rate = rate_ms.max(self.timer_resolution_ms as u32);
        self.timers.insert(
            handle,
            SystemTimer {
                handle,
                rate_ms: effective_rate,
                next_fire_ms: self.msec_count.saturating_add(effective_rate as u64),
                callback_id,
                fire_count: 0,
            },
        );
        Ok(handle)
    }

    /// Win16 `KillSystemTimer(hTimer)`.
    pub fn kill_system_timer(&mut self, timer_handle: u16) -> Result<(), SystemDrvError> {
        self.timers
            .remove(&timer_handle)
            .map(|_| ())
            .ok_or(SystemDrvError::InvalidTimerHandle(timer_handle))
    }

    /// Win16 `GetSystemMsecCount()` (32-bit wrapping millisecond counter).
    pub fn get_system_msec_count(&self) -> u32 {
        (self.msec_count & 0xFFFF_FFFF) as u32
    }

    /// Advances the system tick clock by `delta_ms` and returns `(timer_handle, callback_id)`
    /// for every timer firing during the interval.
    pub fn advance_msec(&mut self, delta_ms: u32) -> Vec<(u16, u32)> {
        self.msec_count = self.msec_count.saturating_add(delta_ms as u64);
        let now = self.msec_count;
        let mut fired = Vec::new();
        for timer in self.timers.values_mut() {
            while now >= timer.next_fire_ms {
                timer.fire_count += 1;
                fired.push((timer.handle, timer.callback_id));
                timer.next_fire_ms = timer.next_fire_ms.saturating_add(timer.rate_ms as u64);
            }
        }
        fired
    }

    /// Win16 `Get80x87SaveSize()`: 94 bytes for 16-bit `FSAVE`, 108 bytes for 32-bit `FSAVE`.
    pub fn get_80x87_save_size(&self) -> u16 {
        if self.protected_32bit_fpu { 108 } else { 94 }
    }

    pub fn active_timer_count(&self) -> usize {
        self.timers.len()
    }
}

// ============================================================================
// keyboard.drv
// ============================================================================

pub const VK_BACK: u16 = 0x08;
pub const VK_TAB: u16 = 0x09;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_SHIFT: u16 = 0x10;
pub const VK_CONTROL: u16 = 0x11;
pub const VK_MENU: u16 = 0x12;
pub const VK_CAPITAL: u16 = 0x14;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_SPACE: u16 = 0x20;

/// Win16 `keyboard.drv` US-QWERTY key translation driver.
#[derive(Debug, Clone, Default)]
pub struct KeyboardDrv;

impl KeyboardDrv {
    /// Win16 `OemKeyScan(wOemChar)`: low word is XT scan code, high word is shift state
    /// (bit 0 = Shift, bit 1 = Ctrl, bit 2 = Alt). Returns `0xFFFF_FFFF` if unmapped.
    pub fn oem_key_scan(&self, oem_char: u8) -> u32 {
        let pair: Option<(u16, u16)> = match oem_char {
            0x1B => Some((0x01, 0)),
            b'1' => Some((0x02, 0)),
            b'!' => Some((0x02, 1)),
            b'2' => Some((0x03, 0)),
            b'@' => Some((0x03, 1)),
            b'3' => Some((0x04, 0)),
            b'#' => Some((0x04, 1)),
            b'4' => Some((0x05, 0)),
            b'$' => Some((0x05, 1)),
            b'5' => Some((0x06, 0)),
            b'%' => Some((0x06, 1)),
            b'6' => Some((0x07, 0)),
            b'^' => Some((0x07, 1)),
            b'7' => Some((0x08, 0)),
            b'&' => Some((0x08, 1)),
            b'8' => Some((0x09, 0)),
            b'*' => Some((0x09, 1)),
            b'9' => Some((0x0A, 0)),
            b'(' => Some((0x0A, 1)),
            b'0' => Some((0x0B, 0)),
            b')' => Some((0x0B, 1)),
            b'-' => Some((0x0C, 0)),
            b'_' => Some((0x0C, 1)),
            b'=' => Some((0x0D, 0)),
            b'+' => Some((0x0D, 1)),
            0x08 => Some((0x0E, 0)),
            0x09 => Some((0x0F, 0)),
            b'q' | b'Q' => Some((0x10, u16::from(oem_char.is_ascii_uppercase()))),
            b'w' | b'W' => Some((0x11, u16::from(oem_char.is_ascii_uppercase()))),
            b'e' | b'E' => Some((0x12, u16::from(oem_char.is_ascii_uppercase()))),
            b'r' | b'R' => Some((0x13, u16::from(oem_char.is_ascii_uppercase()))),
            b't' | b'T' => Some((0x14, u16::from(oem_char.is_ascii_uppercase()))),
            b'y' | b'Y' => Some((0x15, u16::from(oem_char.is_ascii_uppercase()))),
            b'u' | b'U' => Some((0x16, u16::from(oem_char.is_ascii_uppercase()))),
            b'i' | b'I' => Some((0x17, u16::from(oem_char.is_ascii_uppercase()))),
            b'o' | b'O' => Some((0x18, u16::from(oem_char.is_ascii_uppercase()))),
            b'p' | b'P' => Some((0x19, u16::from(oem_char.is_ascii_uppercase()))),
            b'[' => Some((0x1A, 0)),
            b'{' => Some((0x1A, 1)),
            b']' => Some((0x1B, 0)),
            b'}' => Some((0x1B, 1)),
            0x0D => Some((0x1C, 0)),
            b'a' | b'A' => Some((0x1E, u16::from(oem_char.is_ascii_uppercase()))),
            b's' | b'S' => Some((0x1F, u16::from(oem_char.is_ascii_uppercase()))),
            b'd' | b'D' => Some((0x20, u16::from(oem_char.is_ascii_uppercase()))),
            b'f' | b'F' => Some((0x21, u16::from(oem_char.is_ascii_uppercase()))),
            b'g' | b'G' => Some((0x22, u16::from(oem_char.is_ascii_uppercase()))),
            b'h' | b'H' => Some((0x23, u16::from(oem_char.is_ascii_uppercase()))),
            b'j' | b'J' => Some((0x24, u16::from(oem_char.is_ascii_uppercase()))),
            b'k' | b'K' => Some((0x25, u16::from(oem_char.is_ascii_uppercase()))),
            b'l' | b'L' => Some((0x26, u16::from(oem_char.is_ascii_uppercase()))),
            b';' => Some((0x27, 0)),
            b':' => Some((0x27, 1)),
            b'\'' => Some((0x28, 0)),
            b'"' => Some((0x28, 1)),
            b'`' => Some((0x29, 0)),
            b'~' => Some((0x29, 1)),
            b'\\' => Some((0x2B, 0)),
            b'|' => Some((0x2B, 1)),
            b'z' | b'Z' => Some((0x2C, u16::from(oem_char.is_ascii_uppercase()))),
            b'x' | b'X' => Some((0x2D, u16::from(oem_char.is_ascii_uppercase()))),
            b'c' | b'C' => Some((0x2E, u16::from(oem_char.is_ascii_uppercase()))),
            b'v' | b'V' => Some((0x2F, u16::from(oem_char.is_ascii_uppercase()))),
            b'b' | b'B' => Some((0x30, u16::from(oem_char.is_ascii_uppercase()))),
            b'n' | b'N' => Some((0x31, u16::from(oem_char.is_ascii_uppercase()))),
            b'm' | b'M' => Some((0x32, u16::from(oem_char.is_ascii_uppercase()))),
            b',' => Some((0x33, 0)),
            b'<' => Some((0x33, 1)),
            b'.' => Some((0x34, 0)),
            b'>' => Some((0x34, 1)),
            b'/' => Some((0x35, 0)),
            b'?' => Some((0x35, 1)),
            b' ' => Some((0x39, 0)),
            _ => None,
        };
        match pair {
            Some((scan, shift)) => ((shift as u32) << 16) | (scan as u32),
            None => 0xFFFF_FFFF,
        }
    }

    /// Win16 `VkKeyScan(cChar)`: low byte is VK code, high byte is shift state
    /// (bit 0 = Shift, bit 1 = Ctrl, bit 2 = Alt). Returns `0xFFFF` if unmapped.
    pub fn vk_key_scan(&self, ch: u8) -> u16 {
        let pair: Option<(u8, u8)> = match ch {
            b'a'..=b'z' => Some((ch.to_ascii_uppercase(), 0)),
            b'A'..=b'Z' => Some((ch, 1)),
            b'0'..=b'9' => Some((ch, 0)),
            b' ' => Some((VK_SPACE as u8, 0)),
            0x08 => Some((VK_BACK as u8, 0)),
            0x09 => Some((VK_TAB as u8, 0)),
            0x0D => Some((VK_RETURN as u8, 0)),
            0x1B => Some((VK_ESCAPE as u8, 0)),
            1..=26 => Some((b'A' + (ch - 1), 2)),
            b'!' => Some((b'1', 1)),
            b'@' => Some((b'2', 1)),
            b'#' => Some((b'3', 1)),
            b'$' => Some((b'4', 1)),
            b'%' => Some((b'5', 1)),
            b'^' => Some((b'6', 1)),
            b'&' => Some((b'7', 1)),
            b'*' => Some((b'8', 1)),
            b'(' => Some((b'9', 1)),
            b')' => Some((b'0', 1)),
            b';' => Some((0xBA, 0)),
            b':' => Some((0xBA, 1)),
            b'=' => Some((0xBB, 0)),
            b'+' => Some((0xBB, 1)),
            b',' => Some((0xBC, 0)),
            b'<' => Some((0xBC, 1)),
            b'-' => Some((0xBD, 0)),
            b'_' => Some((0xBD, 1)),
            b'.' => Some((0xBE, 0)),
            b'>' => Some((0xBE, 1)),
            b'/' => Some((0xBF, 0)),
            b'?' => Some((0xBF, 1)),
            b'`' => Some((0xC0, 0)),
            b'~' => Some((0xC0, 1)),
            b'[' => Some((0xDB, 0)),
            b'{' => Some((0xDB, 1)),
            b'\\' => Some((0xDC, 0)),
            b'|' => Some((0xDC, 1)),
            b']' => Some((0xDD, 0)),
            b'}' => Some((0xDD, 1)),
            b'\'' => Some((0xDE, 0)),
            b'"' => Some((0xDE, 1)),
            _ => None,
        };
        match pair {
            Some((vk, shift)) => ((shift as u16) << 8) | (vk as u16),
            None => 0xFFFF,
        }
    }

    /// Win16 `ToAscii(wVirtKey, wScanCode, lpKeyState, lpChar, wFlags)`.
    pub fn to_ascii(&self, vk: u16, _scan_code: u16, key_state: &[u8; 256]) -> Vec<u8> {
        let shift = (key_state[VK_SHIFT as usize] & 0x80) != 0;
        let ctrl = (key_state[VK_CONTROL as usize] & 0x80) != 0;
        let caps = (key_state[VK_CAPITAL as usize] & 0x01) != 0;

        let ch = match vk {
            0x41..=0x5A => {
                let base = vk as u8;
                if ctrl {
                    Some(base - b'A' + 1)
                } else if shift ^ caps {
                    Some(base)
                } else {
                    Some(base.to_ascii_lowercase())
                }
            }
            0x30..=0x39 => {
                const SHIFTED: [u8; 10] = *b")!@#$%^&*(";
                let idx = (vk - 0x30) as usize;
                Some(if shift { SHIFTED[idx] } else { vk as u8 })
            }
            VK_SPACE => Some(b' '),
            VK_BACK => Some(0x08),
            VK_TAB => Some(0x09),
            VK_RETURN => Some(0x0D),
            VK_ESCAPE => Some(0x1B),
            0xBA => Some(if shift { b':' } else { b';' }),
            0xBB => Some(if shift { b'+' } else { b'=' }),
            0xBC => Some(if shift { b'<' } else { b',' }),
            0xBD => Some(if shift { b'_' } else { b'-' }),
            0xBE => Some(if shift { b'>' } else { b'.' }),
            0xBF => Some(if shift { b'?' } else { b'/' }),
            0xC0 => Some(if shift { b'~' } else { b'`' }),
            0xDB => Some(if shift { b'{' } else { b'[' }),
            0xDC => Some(if shift { b'|' } else { b'\\' }),
            0xDD => Some(if shift { b'}' } else { b']' }),
            0xDE => Some(if shift { b'"' } else { b'\'' }),
            _ => None,
        };
        ch.into_iter().collect()
    }

    pub fn get_keyboard_type(&self, type_flag: i32) -> i32 {
        match type_flag {
            0 => 4,  // IBM Enhanced (101- or 102-key) keyboard
            1 => 0,  // OEM subtype
            2 => 12, // Number of function keys
            _ => 0,
        }
    }
}

// ============================================================================
// mouse.drv
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MouseInfo {
    pub ms_exists: bool,
    pub ms_relative: bool,
    pub ms_num_buttons: u16,
    pub ms_rate: u16,
    pub ms_x_thresh: u16,
    pub ms_y_thresh: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MouseEvent {
    pub dx: i16,
    pub dy: i16,
    pub buttons: u16,
    pub callback_id: u32,
}

/// Win16 `mouse.drv` driver.
#[derive(Debug, Clone)]
pub struct MouseDrv {
    info: MouseInfo,
    enabled: bool,
    callback_id: u32,
    events: Vec<MouseEvent>,
}

impl Default for MouseDrv {
    fn default() -> Self {
        Self::new()
    }
}

impl MouseDrv {
    pub fn new() -> Self {
        Self {
            info: MouseInfo {
                ms_exists: true,
                ms_relative: true,
                ms_num_buttons: 2,
                ms_rate: 40,
                ms_x_thresh: 0,
                ms_y_thresh: 0,
            },
            enabled: false,
            callback_id: 0,
            events: Vec::new(),
        }
    }

    pub fn inquire(&self) -> MouseInfo {
        self.info
    }

    pub fn enable(&mut self, callback_id: u32) {
        self.enabled = true;
        self.callback_id = callback_id;
    }

    pub fn disable(&mut self) {
        self.enabled = false;
        self.callback_id = 0;
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled
    }

    pub fn inject_event(&mut self, dx: i16, dy: i16, buttons: u16) -> Option<MouseEvent> {
        if !self.enabled {
            return None;
        }
        let ev = MouseEvent {
            dx,
            dy,
            buttons,
            callback_id: self.callback_id,
        };
        self.events.push(ev);
        Some(ev)
    }

    pub fn events(&self) -> &[MouseEvent] {
        &self.events
    }
}

// ============================================================================
// display.drv / vga.drv
// ============================================================================

pub const DRIVERVERSION: i32 = 0;
pub const TECHNOLOGY: i32 = 2;
pub const HORZSIZE: i32 = 4;
pub const VERTSIZE: i32 = 6;
pub const HORZRES: i32 = 8;
pub const VERTRES: i32 = 10;
pub const BITSPIXEL: i32 = 12;
pub const PLANES: i32 = 14;
pub const NUMBRUSHES: i32 = 16;
pub const NUMPENS: i32 = 18;
pub const NUMFONTS: i32 = 22;
pub const NUMCOLORS: i32 = 24;
pub const RASTERCAPS: i32 = 38;
pub const LOGPIXELSX: i32 = 88;
pub const LOGPIXELSY: i32 = 90;
pub const COLORRES: i32 = 108;

pub const DT_RASDISPLAY: i32 = 1;

/// Win16 `display.drv` / `vga.drv` device capabilities provider.
#[derive(Debug, Clone)]
pub struct DisplayDrv {
    pub driver_name: String,
    pub width: i32,
    pub height: i32,
    pub bits_per_pixel: i32,
    pub planes: i32,
    pub dpi_x: i32,
    pub dpi_y: i32,
}

impl Default for DisplayDrv {
    fn default() -> Self {
        Self::vga_640x480_16color()
    }
}

impl DisplayDrv {
    pub fn vga_640x480_16color() -> Self {
        Self {
            driver_name: "vga.drv".to_string(),
            width: 640,
            height: 480,
            bits_per_pixel: 1,
            planes: 4,
            dpi_x: 96,
            dpi_y: 96,
        }
    }

    pub fn svga_800x600_256color() -> Self {
        Self {
            driver_name: "supervga.drv".to_string(),
            width: 800,
            height: 600,
            bits_per_pixel: 8,
            planes: 1,
            dpi_x: 96,
            dpi_y: 96,
        }
    }

    pub fn get_device_caps(&self, index: i32) -> i32 {
        match index {
            DRIVERVERSION => 0x030A, // Windows 3.10 display driver
            TECHNOLOGY => DT_RASDISPLAY,
            HORZSIZE => (self.width * 254) / (self.dpi_x * 10),
            VERTSIZE => (self.height * 254) / (self.dpi_y * 10),
            HORZRES => self.width,
            VERTRES => self.height,
            BITSPIXEL => self.bits_per_pixel,
            PLANES => self.planes,
            NUMBRUSHES => 0x7FFF,
            NUMPENS => 80,
            NUMFONTS => 0,
            NUMCOLORS => {
                let total_bits = self.bits_per_pixel * self.planes;
                if total_bits <= 8 {
                    1 << total_bits
                } else {
                    -1
                }
            }
            RASTERCAPS => 0x7E99, // RC_BITBLT | RC_STRETCHBLT | RC_DI_BITMAP | RC_DIBTODEV
            LOGPIXELSX => self.dpi_x,
            LOGPIXELSY => self.dpi_y,
            COLORRES => (self.bits_per_pixel * self.planes).min(24),
            _ => 0,
        }
    }
}

// ============================================================================
// sound.drv / mmsystem.dll
// ============================================================================

pub const SND_SYNC: u32 = 0x0000;
pub const SND_ASYNC: u32 = 0x0001;
pub const SND_NODEFAULT: u32 = 0x0002;
pub const SND_MEMORY: u32 = 0x0004;
pub const SND_LOOP: u32 = 0x0008;
pub const SND_NOSTOP: u32 = 0x0010;

pub const MMSYSERR_NOERROR: u32 = 0;
pub const MMSYSERR_BADDEVICEID: u32 = 2;
pub const MMSYSERR_INVALHANDLE: u32 = 5;
pub const WAVERR_BADFORMAT: u32 = 32;
pub const WAVE_FORMAT_PCM: u16 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WaveFormatEx {
    pub format_tag: u16,
    pub channels: u16,
    pub samples_per_sec: u32,
    pub avg_bytes_per_sec: u32,
    pub block_align: u16,
    pub bits_per_sample: u16,
}

#[derive(Debug, Clone)]
struct WaveOutStream {
    format: WaveFormatEx,
    bytes_written: usize,
}

/// Win16 `sound.drv` / `mmsystem.dll` multimedia audio & timer driver.
#[derive(Debug, Clone, Default)]
pub struct SoundDrv {
    mm_time_ms: u32,
    active_sound: Option<String>,
    next_wave_handle: u32,
    wave_streams: BTreeMap<u32, WaveOutStream>,
}

impl SoundDrv {
    pub fn new() -> Self {
        Self {
            mm_time_ms: 0,
            active_sound: None,
            next_wave_handle: 1,
            wave_streams: BTreeMap::new(),
        }
    }

    pub fn snd_play_sound(&mut self, name: Option<&str>, flags: u32) -> bool {
        match name {
            None => {
                self.active_sound = None;
                true
            }
            Some(sound_name) => {
                if (flags & SND_NOSTOP) != 0 && self.active_sound.is_some() {
                    return false;
                }
                self.active_sound = Some(sound_name.to_string());
                if (flags & SND_ASYNC) == 0 && (flags & SND_LOOP) == 0 {
                    // Synchronous playback completes immediately in headless mode.
                    self.active_sound = None;
                }
                true
            }
        }
    }

    pub fn active_sound(&self) -> Option<&str> {
        self.active_sound.as_deref()
    }

    pub fn wave_out_open(&mut self, device_id: u32, fmt: WaveFormatEx) -> Result<u32, u32> {
        if device_id != 0 && device_id != u32::MAX {
            return Err(MMSYSERR_BADDEVICEID);
        }
        if fmt.format_tag != WAVE_FORMAT_PCM
            || (fmt.channels != 1 && fmt.channels != 2)
            || fmt.samples_per_sec == 0
            || (fmt.bits_per_sample != 8 && fmt.bits_per_sample != 16)
        {
            return Err(WAVERR_BADFORMAT);
        }
        let handle = self.next_wave_handle;
        self.next_wave_handle = self.next_wave_handle.wrapping_add(1).max(1);
        self.wave_streams.insert(
            handle,
            WaveOutStream {
                format: fmt,
                bytes_written: 0,
            },
        );
        Ok(handle)
    }

    pub fn wave_out_write(&mut self, handle: u32, pcm_data: &[u8]) -> u32 {
        let Some(stream) = self.wave_streams.get_mut(&handle) else {
            return MMSYSERR_INVALHANDLE;
        };
        stream.bytes_written += pcm_data.len();
        MMSYSERR_NOERROR
    }

    pub fn wave_out_bytes_written(&self, handle: u32) -> Option<usize> {
        self.wave_streams.get(&handle).map(|s| s.bytes_written)
    }

    pub fn wave_out_format(&self, handle: u32) -> Option<WaveFormatEx> {
        self.wave_streams.get(&handle).map(|s| s.format)
    }

    pub fn wave_out_close(&mut self, handle: u32) -> u32 {
        if self.wave_streams.remove(&handle).is_some() {
            MMSYSERR_NOERROR
        } else {
            MMSYSERR_INVALHANDLE
        }
    }

    pub fn time_get_time(&self) -> u32 {
        self.mm_time_ms
    }

    pub fn advance_time(&mut self, delta_ms: u32) {
        self.mm_time_ms = self.mm_time_ms.wrapping_add(delta_ms);
    }
}

// ============================================================================
// fonts.dll (.FON / FNT 2.0 & 3.0 Bitmap Font Parser)
// ============================================================================

pub const FNT_VERSION_20: u16 = 0x0200;
pub const FNT_VERSION_30: u16 = 0x0300;
pub const FNT_HEADER_SIZE_20: usize = 118;
pub const FNT_HEADER_SIZE_30: usize = 148;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FntParseError {
    TooShort,
    UnsupportedVersion(u16),
    InvalidCharRange { first: u8, last: u8 },
    TruncatedCharTable,
    InvalidFaceOffset,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FntHeader {
    pub version: u16,
    pub size: u32,
    pub copyright: String,
    pub font_type: u16,
    pub points: u16,
    pub vert_res: u16,
    pub horiz_res: u16,
    pub ascent: u16,
    pub internal_leading: u16,
    pub external_leading: u16,
    pub italic: u8,
    pub underline: u8,
    pub strike_out: u8,
    pub weight: u16,
    pub charset: u8,
    pub pix_width: u16,
    pub pix_height: u16,
    pub pitch_and_family: u8,
    pub avg_width: u16,
    pub max_width: u16,
    pub first_char: u8,
    pub last_char: u8,
    pub default_char: u8,
    pub break_char: u8,
    pub width_bytes: u16,
    pub device_offset: u32,
    pub face_offset: u32,
    pub bits_offset: u32,
    pub flags: u32,
    pub face_name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FntGlyphEntry {
    pub ch: u8,
    pub width: u16,
    pub offset: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedFntFont {
    pub header: FntHeader,
    pub glyphs: Vec<FntGlyphEntry>,
}

fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([bytes[off], bytes[off + 1]])
}

fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

fn read_cstr(bytes: &[u8], off: usize) -> Option<String> {
    if off >= bytes.len() {
        return None;
    }
    let slice = &bytes[off..];
    let nul = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    Some(String::from_utf8_lossy(&slice[..nul]).into_owned())
}

/// Parses a Windows `.FNT` (2.0 or 3.0) bitmap font resource as loaded from `.FON` files.
pub fn parse_fnt(bytes: &[u8]) -> Result<ParsedFntFont, FntParseError> {
    if bytes.len() < FNT_HEADER_SIZE_20 {
        return Err(FntParseError::TooShort);
    }
    let version = read_u16_le(bytes, 0);
    let (header_size, entry_size) = match version {
        FNT_VERSION_20 => (FNT_HEADER_SIZE_20, 4usize),
        FNT_VERSION_30 => {
            if bytes.len() < FNT_HEADER_SIZE_30 {
                return Err(FntParseError::TooShort);
            }
            (FNT_HEADER_SIZE_30, 6usize)
        }
        other => return Err(FntParseError::UnsupportedVersion(other)),
    };

    let size = read_u32_le(bytes, 2);
    let copyright_raw = &bytes[6..66];
    let nul_pos = copyright_raw
        .iter()
        .position(|&b| b == 0)
        .unwrap_or(copyright_raw.len());
    let copyright = String::from_utf8_lossy(&copyright_raw[..nul_pos]).into_owned();

    let font_type = read_u16_le(bytes, 66);
    let points = read_u16_le(bytes, 68);
    let vert_res = read_u16_le(bytes, 70);
    let horiz_res = read_u16_le(bytes, 72);
    let ascent = read_u16_le(bytes, 74);
    let internal_leading = read_u16_le(bytes, 76);
    let external_leading = read_u16_le(bytes, 78);
    let italic = bytes[80];
    let underline = bytes[81];
    let strike_out = bytes[82];
    let weight = read_u16_le(bytes, 83);
    let charset = bytes[85];
    let pix_width = read_u16_le(bytes, 86);
    let pix_height = read_u16_le(bytes, 88);
    let pitch_and_family = bytes[90];
    let avg_width = read_u16_le(bytes, 91);
    let max_width = read_u16_le(bytes, 93);
    let first_char = bytes[95];
    let last_char = bytes[96];
    let default_char = bytes[97];
    let break_char = bytes[98];
    let width_bytes = read_u16_le(bytes, 99);
    let device_offset = read_u32_le(bytes, 101);
    let face_offset = read_u32_le(bytes, 105);
    let bits_offset = read_u32_le(bytes, 113);
    let flags = if version == FNT_VERSION_30 {
        read_u32_le(bytes, 118)
    } else {
        0
    };

    if last_char < first_char {
        return Err(FntParseError::InvalidCharRange {
            first: first_char,
            last: last_char,
        });
    }

    let num_chars = (last_char as usize) - (first_char as usize) + 1;
    // Windows FNT char tables include one sentinel entry after dfLastChar.
    let table_bytes = (num_chars + 1) * entry_size;
    if header_size + table_bytes > bytes.len() {
        return Err(FntParseError::TruncatedCharTable);
    }

    let mut glyphs = Vec::with_capacity(num_chars);
    for idx in 0..num_chars {
        let off = header_size + idx * entry_size;
        let width = read_u16_le(bytes, off);
        let glyph_off = if version == FNT_VERSION_20 {
            read_u16_le(bytes, off + 2) as u32
        } else {
            read_u32_le(bytes, off + 2)
        };
        glyphs.push(FntGlyphEntry {
            ch: first_char + (idx as u8),
            width,
            offset: glyph_off,
        });
    }

    let face_name = if face_offset == 0 {
        String::new()
    } else {
        read_cstr(bytes, face_offset as usize).ok_or(FntParseError::InvalidFaceOffset)?
    };

    Ok(ParsedFntFont {
        header: FntHeader {
            version,
            size,
            copyright,
            font_type,
            points,
            vert_res,
            horiz_res,
            ascent,
            internal_leading,
            external_leading,
            italic,
            underline,
            strike_out,
            weight,
            charset,
            pix_width,
            pix_height,
            pitch_and_family,
            avg_width,
            max_width,
            first_char,
            last_char,
            default_char,
            break_char,
            width_bytes,
            device_offset,
            face_offset,
            bits_offset,
            flags,
            face_name,
        },
        glyphs,
    })
}

/// Builds a valid Windows FNT 2.0 or 3.0 binary blob for testing or synthetic raster fonts.
pub fn build_synthetic_fnt(
    version: u16,
    face_name: &str,
    pix_height: u16,
    first_char: u8,
    last_char: u8,
) -> Vec<u8> {
    let is_v3 = version == FNT_VERSION_30;
    let header_size = if is_v3 {
        FNT_HEADER_SIZE_30
    } else {
        FNT_HEADER_SIZE_20
    };
    let entry_size = if is_v3 { 6usize } else { 4usize };
    let num_chars = (last_char.saturating_sub(first_char) as usize) + 1;
    let char_table_bytes = (num_chars + 1) * entry_size;
    let face_offset = (header_size + char_table_bytes) as u32;
    let face_bytes = face_name.as_bytes();
    let bits_offset = face_offset + (face_bytes.len() as u32) + 1;
    let total_size = bits_offset as usize + num_chars * (pix_height as usize);

    let mut buf = vec![0u8; total_size];
    buf[0..2].copy_from_slice(&version.to_le_bytes());
    buf[2..6].copy_from_slice(&(total_size as u32).to_le_bytes());
    let copy_str = b"vibeOS FNT";
    buf[6..6 + copy_str.len()].copy_from_slice(copy_str);
    buf[68..70].copy_from_slice(&10u16.to_le_bytes()); // points
    buf[70..72].copy_from_slice(&96u16.to_le_bytes()); // vert_res
    buf[72..74].copy_from_slice(&96u16.to_le_bytes()); // horiz_res
    buf[74..76].copy_from_slice(&(pix_height.saturating_sub(2)).to_le_bytes()); // ascent
    buf[83..85].copy_from_slice(&400u16.to_le_bytes()); // weight
    buf[86..88].copy_from_slice(&8u16.to_le_bytes()); // pix_width
    buf[88..90].copy_from_slice(&pix_height.to_le_bytes());
    buf[91..93].copy_from_slice(&8u16.to_le_bytes()); // avg_width
    buf[93..95].copy_from_slice(&8u16.to_le_bytes()); // max_width
    buf[95] = first_char;
    buf[96] = last_char;
    buf[97] = b'?'.saturating_sub(first_char);
    buf[98] = b' '.saturating_sub(first_char);
    buf[99..101].copy_from_slice(&(num_chars as u16).to_le_bytes());
    buf[105..109].copy_from_slice(&face_offset.to_le_bytes());
    buf[113..117].copy_from_slice(&bits_offset.to_le_bytes());
    if is_v3 {
        buf[118..122].copy_from_slice(&0x0001u32.to_le_bytes()); // DFF_FIXED
    }

    for idx in 0..=num_chars {
        let off = header_size + idx * entry_size;
        let glyph_offset = bits_offset + (idx as u32) * (pix_height as u32);
        buf[off..off + 2].copy_from_slice(&8u16.to_le_bytes());
        if is_v3 {
            buf[off + 2..off + 6].copy_from_slice(&glyph_offset.to_le_bytes());
        } else {
            buf[off + 2..off + 4].copy_from_slice(&(glyph_offset as u16).to_le_bytes());
        }
    }

    let fo = face_offset as usize;
    buf[fo..fo + face_bytes.len()].copy_from_slice(face_bytes);
    buf[fo + face_bytes.len()] = 0;
    buf
}

// ============================================================================
// shell.dll (Win16 DragAcceptFiles / ExtractIcon)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Icon16 {
    pub handle: u16,
    pub width: u16,
    pub height: u16,
    pub bpp: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExtractIconResult {
    Count(usize),
    Handle(u16),
    NotFound,
}

#[derive(Debug, Clone, Default)]
pub struct Shell16Dll {
    drag_windows: BTreeMap<u16, bool>,
    next_hdrop: u16,
    drops: BTreeMap<u16, Vec<String>>,
    icon_archives: BTreeMap<String, Vec<Icon16>>,
}

impl Shell16Dll {
    pub fn new() -> Self {
        Self {
            drag_windows: BTreeMap::new(),
            next_hdrop: 1,
            drops: BTreeMap::new(),
            icon_archives: BTreeMap::new(),
        }
    }

    pub fn drag_accept_files(&mut self, hwnd: u16, accept: bool) {
        self.drag_windows.insert(hwnd, accept);
    }

    pub fn is_drag_accepted(&self, hwnd: u16) -> bool {
        self.drag_windows.get(&hwnd).copied().unwrap_or(false)
    }

    pub fn drop_files(&mut self, hwnd: u16, files: Vec<String>) -> Option<u16> {
        if !self.is_drag_accepted(hwnd) {
            return None;
        }
        let hdrop = self.next_hdrop;
        self.next_hdrop = self.next_hdrop.wrapping_add(1).max(1);
        self.drops.insert(hdrop, files);
        Some(hdrop)
    }

    pub fn drag_query_file_count(&self, hdrop: u16) -> usize {
        self.drops.get(&hdrop).map_or(0, Vec::len)
    }

    pub fn drag_query_file(&self, hdrop: u16, index: usize) -> Option<&str> {
        self.drops.get(&hdrop)?.get(index).map(String::as_str)
    }

    pub fn drag_finish(&mut self, hdrop: u16) -> bool {
        self.drops.remove(&hdrop).is_some()
    }

    pub fn register_icon_archive(&mut self, path: &str, icons: Vec<Icon16>) {
        self.icon_archives.insert(path.to_ascii_uppercase(), icons);
    }

    /// Win16 `ExtractIcon(hInst, lpszExeFileName, nIconIndex)`.
    /// Passing `icon_index == -1` returns the number of icons in the archive.
    pub fn extract_icon(&self, path: &str, icon_index: i32) -> ExtractIconResult {
        let Some(icons) = self.icon_archives.get(&path.to_ascii_uppercase()) else {
            return ExtractIconResult::NotFound;
        };
        if icon_index == -1 {
            return ExtractIconResult::Count(icons.len());
        }
        if icon_index < 0 {
            return ExtractIconResult::NotFound;
        }
        match icons.get(icon_index as usize) {
            Some(icon) => ExtractIconResult::Handle(icon.handle),
            None => ExtractIconResult::NotFound,
        }
    }
}

// ============================================================================
// commdlg.dll (Win16 Common Dialogs)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenFileName16 {
    pub title: String,
    pub filter: String,
    pub initial_dir: String,
    pub file_path: String,
    pub flags: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChooseColor16 {
    pub rgb_result: u32,
    pub custom_colors: [u32; 16],
    pub flags: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChooseFont16 {
    pub face_name: String,
    pub point_size: u16,
    pub weight: u16,
    pub italic: bool,
}

#[derive(Debug, Clone, Default)]
pub struct CommDlg16Dll {
    last_error: u32,
    queued_open_paths: VecDeque<Option<String>>,
    queued_colors: VecDeque<Option<u32>>,
    queued_fonts: VecDeque<Option<ChooseFont16>>,
}

impl CommDlg16Dll {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn queue_open_file_response(&mut self, path: Option<String>) {
        self.queued_open_paths.push_back(path);
    }

    pub fn queue_color_response(&mut self, rgb: Option<u32>) {
        self.queued_colors.push_back(rgb);
    }

    pub fn queue_font_response(&mut self, font: Option<ChooseFont16>) {
        self.queued_fonts.push_back(font);
    }

    pub fn get_open_file_name(&mut self, ofn: &mut OpenFileName16) -> bool {
        self.last_error = 0;
        match self.queued_open_paths.pop_front() {
            Some(Some(path)) => {
                ofn.file_path = path;
                true
            }
            Some(None) | None => false,
        }
    }

    pub fn get_save_file_name(&mut self, ofn: &mut OpenFileName16) -> bool {
        self.get_open_file_name(ofn)
    }

    pub fn choose_color(&mut self, cc: &mut ChooseColor16) -> bool {
        self.last_error = 0;
        match self.queued_colors.pop_front() {
            Some(Some(rgb)) => {
                cc.rgb_result = rgb;
                true
            }
            Some(None) | None => false,
        }
    }

    pub fn choose_font(&mut self, cf: &mut ChooseFont16) -> bool {
        self.last_error = 0;
        match self.queued_fonts.pop_front() {
            Some(Some(chosen)) => {
                *cf = chosen;
                true
            }
            Some(None) | None => false,
        }
    }

    pub fn comm_dlg_extended_error(&self) -> u32 {
        self.last_error
    }
}

// ============================================================================
// ddeml.dll (Win16 Dynamic Data Exchange Management Library)
// ============================================================================

pub const DMLERR_NO_ERROR: u32 = 0x0000;
pub const DMLERR_INVALIDPARAMETER: u32 = 0x4006;
pub const DMLERR_NOTPROCESSED: u32 = 0x4009;
pub const DMLERR_NO_CONV_ESTABLISHED: u32 = 0x400A;

pub const DNS_REGISTER: u32 = 0x0001;
pub const DNS_UNREGISTER: u32 = 0x0002;

pub const XTYP_REQUEST: u32 = 0x20B0;
pub const XTYP_POKE: u32 = 0x4090;
pub const XTYP_EXECUTE: u32 = 0x4050;

#[derive(Debug, Clone)]
struct DdeInstance {
    _flags: u32,
    last_error: u32,
}

#[derive(Debug, Clone)]
struct DdeConversation {
    id_inst: u32,
    service: String,
    topic: String,
}

/// Win16 `ddeml.dll` implementation supporting `DdeInitialize`, `DdeNameService`,
/// `DdeConnect`, `DdeClientTransaction` (`XTYP_REQUEST`/`XTYP_POKE`/`XTYP_EXECUTE`).
#[derive(Debug, Clone)]
pub struct Ddeml16Dll {
    next_inst: u32,
    next_hconv: u32,
    instances: BTreeMap<u32, DdeInstance>,
    registered_services: BTreeMap<String, u32>,
    conversations: BTreeMap<u32, DdeConversation>,
    items: BTreeMap<(String, String, String), Vec<u8>>,
    executed_commands: Vec<(String, String, String)>,
}

impl Default for Ddeml16Dll {
    fn default() -> Self {
        Self::new()
    }
}

impl Ddeml16Dll {
    pub fn new() -> Self {
        Self {
            next_inst: 1,
            next_hconv: 1,
            instances: BTreeMap::new(),
            registered_services: BTreeMap::new(),
            conversations: BTreeMap::new(),
            items: BTreeMap::new(),
            executed_commands: Vec::new(),
        }
    }

    pub fn dde_initialize(&mut self, flags: u32) -> Result<u32, u32> {
        let id = self.next_inst;
        self.next_inst = self.next_inst.wrapping_add(1).max(1);
        self.instances.insert(
            id,
            DdeInstance {
                _flags: flags,
                last_error: DMLERR_NO_ERROR,
            },
        );
        Ok(id)
    }

    pub fn dde_uninitialize(&mut self, id_inst: u32) -> bool {
        if self.instances.remove(&id_inst).is_none() {
            return false;
        }
        self.registered_services.retain(|_, owner| *owner != id_inst);
        self.conversations.retain(|_, conv| conv.id_inst != id_inst);
        true
    }

    pub fn dde_name_service(&mut self, id_inst: u32, service: &str, cmd: u32) -> u32 {
        if !self.instances.contains_key(&id_inst) {
            return DMLERR_INVALIDPARAMETER;
        }
        let key = service.to_ascii_uppercase();
        if (cmd & DNS_REGISTER) != 0 {
            self.registered_services.insert(key, id_inst);
            DMLERR_NO_ERROR
        } else if (cmd & DNS_UNREGISTER) != 0 {
            self.registered_services.remove(&key);
            DMLERR_NO_ERROR
        } else {
            DMLERR_INVALIDPARAMETER
        }
    }

    pub fn dde_register_topic_item(
        &mut self,
        service: &str,
        topic: &str,
        item: &str,
        data: Vec<u8>,
    ) {
        self.items.insert(
            (
                service.to_ascii_uppercase(),
                topic.to_ascii_uppercase(),
                item.to_ascii_uppercase(),
            ),
            data,
        );
    }

    pub fn dde_connect(&mut self, id_inst: u32, service: &str, topic: &str) -> Result<u32, u32> {
        if !self.instances.contains_key(&id_inst) {
            return Err(DMLERR_INVALIDPARAMETER);
        }
        let svc_key = service.to_ascii_uppercase();
        if !self.registered_services.contains_key(&svc_key) {
            if let Some(inst) = self.instances.get_mut(&id_inst) {
                inst.last_error = DMLERR_NO_CONV_ESTABLISHED;
            }
            return Err(DMLERR_NO_CONV_ESTABLISHED);
        }
        let hconv = self.next_hconv;
        self.next_hconv = self.next_hconv.wrapping_add(1).max(1);
        self.conversations.insert(
            hconv,
            DdeConversation {
                id_inst,
                service: svc_key,
                topic: topic.to_ascii_uppercase(),
            },
        );
        Ok(hconv)
    }

    pub fn dde_disconnect(&mut self, hconv: u32) -> bool {
        self.conversations.remove(&hconv).is_some()
    }

    pub fn dde_client_transaction(
        &mut self,
        id_inst: u32,
        hconv: u32,
        tx_type: u32,
        item: &str,
        data: &[u8],
    ) -> Result<Vec<u8>, u32> {
        let Some(conv) = self.conversations.get(&hconv).cloned() else {
            if let Some(inst) = self.instances.get_mut(&id_inst) {
                inst.last_error = DMLERR_INVALIDPARAMETER;
            }
            return Err(DMLERR_INVALIDPARAMETER);
        };
        if conv.id_inst != id_inst {
            return Err(DMLERR_INVALIDPARAMETER);
        }

        let item_key = item.to_ascii_uppercase();
        match tx_type {
            XTYP_REQUEST => {
                if let Some(val) = self.items.get(&(conv.service, conv.topic, item_key)) {
                    Ok(val.clone())
                } else {
                    if let Some(inst) = self.instances.get_mut(&id_inst) {
                        inst.last_error = DMLERR_NOTPROCESSED;
                    }
                    Err(DMLERR_NOTPROCESSED)
                }
            }
            XTYP_POKE => {
                self.items
                    .insert((conv.service, conv.topic, item_key), data.to_vec());
                Ok(Vec::new())
            }
            XTYP_EXECUTE => {
                let cmd = String::from_utf8_lossy(data).into_owned();
                self.executed_commands.push((conv.service, conv.topic, cmd));
                Ok(Vec::new())
            }
            _ => {
                if let Some(inst) = self.instances.get_mut(&id_inst) {
                    inst.last_error = DMLERR_INVALIDPARAMETER;
                }
                Err(DMLERR_INVALIDPARAMETER)
            }
        }
    }

    pub fn dde_get_last_error(&self, id_inst: u32) -> u32 {
        self.instances
            .get(&id_inst)
            .map_or(DMLERR_INVALIDPARAMETER, |i| i.last_error)
    }

    pub fn executed_commands(&self) -> &[(String, String, String)] {
        &self.executed_commands
    }
}

// ============================================================================
// lzexpand.dll (SZDD LZSS Decompressor & Expander)
// ============================================================================

pub const SZDD_MAGIC: [u8; 8] = [0x53, 0x5A, 0x44, 0x44, 0x88, 0xF0, 0x27, 0x33];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LzError {
    TruncatedHeader,
    UnsupportedAlgorithm(u8),
    TruncatedStream,
}

/// Expands an `SZDD`-compressed buffer (Windows `compress.exe` / `lzexpand.dll`).
/// If the input does not begin with `SZDD_MAGIC`, returns the input unchanged like `LZCopy`.
pub fn lz_expand(input: &[u8]) -> Result<Vec<u8>, LzError> {
    if input.len() < 8 || input[..8] != SZDD_MAGIC {
        return Ok(input.to_vec());
    }
    if input.len() < 14 {
        return Err(LzError::TruncatedHeader);
    }
    let algo = input[8];
    if algo != b'A' {
        return Err(LzError::UnsupportedAlgorithm(algo));
    }
    let _missing_char = input[9];
    let expected_len = u32::from_le_bytes([input[10], input[11], input[12], input[13]]) as usize;

    let mut ring = [b' '; 4096];
    let mut ring_pos: usize = 4096 - 16;
    let mut out = Vec::with_capacity(expected_len.min(1024 * 1024));
    let mut idx = 14usize;

    while idx < input.len() && out.len() < expected_len {
        let flags = input[idx];
        idx += 1;
        for bit in 0..8 {
            if out.len() >= expected_len || idx >= input.len() {
                break;
            }
            if (flags & (1 << bit)) != 0 {
                // Literal byte
                let b = input[idx];
                idx += 1;
                out.push(b);
                ring[ring_pos] = b;
                ring_pos = (ring_pos + 1) & 4095;
            } else {
                // 2-byte back-reference: low 8 bits of offset, then high 4 bits of offset + 4 bits length-3
                if idx + 1 >= input.len() {
                    return Err(LzError::TruncatedStream);
                }
                let lo = input[idx] as usize;
                let hi = input[idx + 1] as usize;
                idx += 2;
                let mut match_pos = lo | ((hi & 0xF0) << 4);
                let match_len = (hi & 0x0F) + 3;
                for _ in 0..match_len {
                    if out.len() >= expected_len {
                        break;
                    }
                    let b = ring[match_pos & 4095];
                    out.push(b);
                    ring[ring_pos] = b;
                    ring_pos = (ring_pos + 1) & 4095;
                    match_pos = (match_pos + 1) & 4095;
                }
            }
        }
    }
    Ok(out)
}

/// Compresses `input` into a valid `SZDD` stream readable by `lz_expand` and Windows `expand.exe`.
pub fn lz_compress_szdd(input: &[u8], missing_char: u8) -> Vec<u8> {
    let mut out = Vec::with_capacity(14 + input.len() + input.len() / 8 + 2);
    out.extend_from_slice(&SZDD_MAGIC);
    out.push(b'A');
    out.push(missing_char);
    out.extend_from_slice(&(input.len() as u32).to_le_bytes());

    let mut ring = [b' '; 4096];
    let mut ring_pos: usize = 4096 - 16;
    let mut pos = 0usize;

    while pos < input.len() {
        let flag_idx = out.len();
        out.push(0);
        let mut flags = 0u8;

        for bit in 0..8 {
            if pos >= input.len() {
                break;
            }
            // Look for a 3..=18 byte match in the ring buffer window.
            let max_match = (input.len() - pos).min(18);
            let mut best_len = 0usize;
            let mut best_off = 0usize;
            if max_match >= 3 {
                let search_span = pos.min(4095);
                for dist in 1..=search_span {
                    let cand = (ring_pos + 4096 - dist) & 4095;
                    let mut mlen = 0usize;
                    while mlen < max_match && ring[(cand + mlen) & 4095] == input[pos + mlen] {
                        mlen += 1;
                    }
                    if mlen > best_len {
                        best_len = mlen;
                        best_off = cand;
                        if best_len == max_match {
                            break;
                        }
                    }
                }
            }

            if best_len >= 3 {
                let lo = (best_off & 0xFF) as u8;
                let hi = (((best_off >> 4) & 0xF0) | ((best_len - 3) & 0x0F)) as u8;
                out.push(lo);
                out.push(hi);
                for i in 0..best_len {
                    ring[ring_pos] = input[pos + i];
                    ring_pos = (ring_pos + 1) & 4095;
                }
                pos += best_len;
            } else {
                flags |= 1 << bit;
                let b = input[pos];
                out.push(b);
                ring[ring_pos] = b;
                ring_pos = (ring_pos + 1) & 4095;
                pos += 1;
            }
        }
        out[flag_idx] = flags;
    }

    out
}

/// Win16 `GetExpandedName`: replaces a trailing `_` with `missing_char` when non-zero.
pub fn get_expanded_name(filename: &str, missing_char: u8) -> String {
    if missing_char != 0 && filename.ends_with('_') {
        let mut s = filename[..filename.len() - 1].to_string();
        s.push(missing_char as char);
        s
    } else {
        filename.to_string()
    }
}

// ============================================================================
// ver.dll (Win16 Version Information API)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FixedFileInfo16 {
    pub file_version_ms: u32,
    pub file_version_ls: u32,
    pub product_version_ms: u32,
    pub product_version_ls: u32,
    pub file_flags: u32,
    pub file_os: u32,
    pub file_type: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VersionResource {
    pub fixed: FixedFileInfo16,
    pub strings: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VerQueryResult<'a> {
    Fixed(FixedFileInfo16),
    Text(&'a str),
}

#[derive(Debug, Clone, Default)]
pub struct VerDll {
    registry: BTreeMap<String, VersionResource>,
}

impl VerDll {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register_file_version(&mut self, path: &str, info: VersionResource) {
        self.registry.insert(path.to_ascii_uppercase(), info);
    }

    pub fn get_file_version_info_size(&self, path: &str) -> usize {
        let Some(res) = self.registry.get(&path.to_ascii_uppercase()) else {
            return 0;
        };
        let str_bytes: usize = res
            .strings
            .iter()
            .map(|(k, v)| k.len() + v.len() + 8)
            .sum();
        52 + str_bytes
    }

    pub fn get_file_version_info(&self, path: &str) -> Option<&VersionResource> {
        self.registry.get(&path.to_ascii_uppercase())
    }

    pub fn ver_query_value<'a>(
        &self,
        info: &'a VersionResource,
        sub_block: &str,
    ) -> Option<VerQueryResult<'a>> {
        if sub_block == "\\" {
            return Some(VerQueryResult::Fixed(info.fixed));
        }
        let leaf = sub_block.rsplit('\\').next()?;
        info.strings
            .get(leaf)
            .map(|s| VerQueryResult::Text(s.as_str()))
    }
}

// ============================================================================
// Unified Win16DeviceDrivers Container
// ============================================================================

/// Combined Win16 device drivers & system DLLs (`keyboard.drv`, `mouse.drv`,
/// `display.drv`/`vga.drv`, `sound.drv`/`mmsystem.dll`, `fonts.dll`, `shell.dll`,
/// `commdlg.dll`, `ddeml.dll`, `lzexpand.dll`, `ver.dll`).
#[derive(Debug, Clone, Default)]
pub struct Win16DeviceDrivers {
    pub keyboard: KeyboardDrv,
    pub mouse: MouseDrv,
    pub display: DisplayDrv,
    pub sound: SoundDrv,
    pub shell: Shell16Dll,
    pub commdlg: CommDlg16Dll,
    pub ddeml: Ddeml16Dll,
    pub ver: VerDll,
    pub loaded_fonts: Vec<ParsedFntFont>,
}

impl Win16DeviceDrivers {
    pub fn new() -> Self {
        Self {
            keyboard: KeyboardDrv,
            mouse: MouseDrv::new(),
            display: DisplayDrv::vga_640x480_16color(),
            sound: SoundDrv::new(),
            shell: Shell16Dll::new(),
            commdlg: CommDlg16Dll::new(),
            ddeml: Ddeml16Dll::new(),
            ver: VerDll::new(),
            loaded_fonts: Vec::new(),
        }
    }

    pub fn load_fnt_font(&mut self, bytes: &[u8]) -> Result<usize, FntParseError> {
        let parsed = parse_fnt(bytes)?;
        self.loaded_fonts.push(parsed);
        Ok(self.loaded_fonts.len() - 1)
    }

    pub fn expand_lz(&self, input: &[u8]) -> Result<Vec<u8>, LzError> {
        lz_expand(input)
    }
}
