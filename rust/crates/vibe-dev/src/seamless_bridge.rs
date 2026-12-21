//! Guest-readable Host Window and Desktop Shortcut Bridge.
//!
//! Exposes a lightweight I/O port protocol for seamless host-guest window
//! integration across all guest OS editions:
//! - `SEAMLESS_PORT_DATA` (`0x051D`): byte/dword stream for reading Host -> Guest
//!   snapshots and writing Guest -> Host command frames.
//! - `SEAMLESS_PORT_CTRL` (`0x051E`): control/status register.
//!
//! Host -> Guest snapshots use magic `b"VSWM"` (version 1) with little-endian
//! fields and `u16` length-prefixed UTF-8 strings.

use std::collections::VecDeque;

/// I/O port for streaming snapshot reads and command frame writes.
pub const SEAMLESS_PORT_DATA: u16 = 0x051D;
/// I/O port for control commands and bridge status reads.
pub const SEAMLESS_PORT_CTRL: u16 = 0x051E;

/// Snapshot magic bytes (`VSWM`).
pub const SEAMLESS_MAGIC: &[u8; 4] = b"VSWM";
/// Snapshot wire format version.
pub const SEAMLESS_VERSION: u16 = 1;

// Window flags for `HostWindowEntry::flags`.
pub const FLAG_VISIBLE: u32 = 1 << 0;
pub const FLAG_MINIMIZED: u32 = 1 << 1;
pub const FLAG_MAXIMIZED: u32 = 1 << 2;
pub const FLAG_FOCUSED: u32 = 1 << 3;
pub const FLAG_LINUX_HOST: u32 = 1 << 4;

// Snapshot header flag bits.
pub const SNAP_FLAG_ENABLED: u16 = 1 << 0;

// Control register write commands (`SEAMLESS_PORT_CTRL`).
pub const CMD_RESET_READ: u8 = 0x01;
pub const CMD_COMMIT_CMD: u8 = 0x02;
pub const CMD_CLEAR_CMD: u8 = 0x03;
pub const CMD_ENABLE: u8 = 0x04;
pub const CMD_DISABLE: u8 = 0x05;

// Control register read status bits (`SEAMLESS_PORT_CTRL`).
pub const STATUS_ENABLED: u8 = 1 << 0;
pub const STATUS_DATA_AVAIL: u8 = 1 << 1;
pub const STATUS_CMD_PENDING: u8 = 1 << 2;
pub const STATUS_CMD_OVERFLOW: u8 = 1 << 3;

// Guest -> Host command opcodes inside framed `0x051D` payloads.
pub const GUEST_OP_FOCUS: u8 = 1;
pub const GUEST_OP_MINIMIZE: u8 = 2;
pub const GUEST_OP_MAXIMIZE: u8 = 3;
pub const GUEST_OP_RESTORE: u8 = 4;
pub const GUEST_OP_MOVE_RESIZE: u8 = 5;
pub const GUEST_OP_CLOSE: u8 = 6;
pub const GUEST_OP_LAUNCH_SHORTCUT: u8 = 7;
pub const GUEST_OP_TOGGLE_SEAMLESS: u8 = 8;

const SNAPSHOT_HEADER_LEN: usize = 24;
const MAX_CMD_BUFFER: usize = 64 * 1024;
const MAX_STR_LEN: usize = 4096;
const MAX_WINDOWS: usize = 1024;
const MAX_SHORTCUTS: usize = 1024;

/// A host window mirrored to the guest desktop/taskbar.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HostWindowEntry {
    pub host_wid: u64,
    pub title: String,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub flags: u32,
}

impl HostWindowEntry {
    pub fn is_visible(&self) -> bool {
        (self.flags & FLAG_VISIBLE) != 0
    }

    pub fn is_minimized(&self) -> bool {
        (self.flags & FLAG_MINIMIZED) != 0
    }

    pub fn is_maximized(&self) -> bool {
        (self.flags & FLAG_MAXIMIZED) != 0
    }

    pub fn is_focused(&self) -> bool {
        (self.flags & FLAG_FOCUSED) != 0
    }

    pub fn is_linux_host(&self) -> bool {
        (self.flags & FLAG_LINUX_HOST) != 0
    }
}

/// A host desktop shortcut mirrored to the guest shell.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HostShortcutEntry {
    pub id: String,
    pub name: String,
    pub exec: String,
    pub icon: String,
}

/// Decoded snapshot payload returned by `decode_snapshot`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SeamlessSnapshot {
    pub enabled: bool,
    pub seq: u64,
    pub windows: Vec<HostWindowEntry>,
    pub shortcuts: Vec<HostShortcutEntry>,
}

/// Command sent from the guest to the host over ports `0x051D` / `0x051E`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SeamlessGuestCmd {
    Focus(u64),
    Minimize(u64),
    Maximize(u64),
    Restore(u64),
    MoveResize {
        wid: u64,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
    },
    Close(u64),
    LaunchShortcut(String),
    ToggleSeamless(bool),
}

/// Host-guest seamless window and shortcut bridge state.
#[derive(Debug, Clone)]
pub struct SeamlessBridge {
    enabled: bool,
    seq: u64,
    windows: Vec<HostWindowEntry>,
    shortcuts: Vec<HostShortcutEntry>,
    snapshot: Vec<u8>,
    read_pos: usize,
    snapshot_dirty: bool,
    cmd_buf: Vec<u8>,
    cmd_overflow: bool,
    pending_cmds: VecDeque<SeamlessGuestCmd>,
    invalid_cmd_count: u64,
}

impl Default for SeamlessBridge {
    fn default() -> Self {
        Self::new()
    }
}

impl SeamlessBridge {
    pub fn new() -> Self {
        Self {
            enabled: false,
            seq: 0,
            windows: Vec::new(),
            shortcuts: Vec::new(),
            snapshot: Vec::new(),
            read_pos: 0,
            snapshot_dirty: true,
            cmd_buf: Vec::new(),
            cmd_overflow: false,
            pending_cmds: VecDeque::new(),
            invalid_cmd_count: 0,
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled
    }

    pub fn set_enabled(&mut self, enabled: bool) {
        if self.enabled != enabled {
            self.enabled = enabled;
            self.bump_seq();
        }
    }

    pub fn seq(&self) -> u64 {
        self.seq
    }

    pub fn windows(&self) -> &[HostWindowEntry] {
        &self.windows
    }

    pub fn shortcuts(&self) -> &[HostShortcutEntry] {
        &self.shortcuts
    }

    pub fn invalid_cmd_count(&self) -> u64 {
        self.invalid_cmd_count
    }

    pub fn set_windows(&mut self, mut windows: Vec<HostWindowEntry>) {
        windows.truncate(MAX_WINDOWS);
        self.windows = windows;
        self.bump_seq();
    }

    pub fn upsert_window(&mut self, entry: HostWindowEntry) {
        if let Some(existing) = self.windows.iter_mut().find(|w| w.host_wid == entry.host_wid) {
            *existing = entry;
            self.bump_seq();
        } else if self.windows.len() < MAX_WINDOWS {
            self.windows.push(entry);
            self.bump_seq();
        }
    }

    pub fn remove_window(&mut self, host_wid: u64) -> bool {
        let before = self.windows.len();
        self.windows.retain(|w| w.host_wid != host_wid);
        if self.windows.len() != before {
            self.bump_seq();
            true
        } else {
            false
        }
    }

    pub fn set_shortcuts(&mut self, mut shortcuts: Vec<HostShortcutEntry>) {
        shortcuts.truncate(MAX_SHORTCUTS);
        self.shortcuts = shortcuts;
        self.bump_seq();
    }

    pub fn add_shortcut(&mut self, shortcut: HostShortcutEntry) {
        if let Some(existing) = self.shortcuts.iter_mut().find(|s| s.id == shortcut.id) {
            *existing = shortcut;
            self.bump_seq();
        } else if self.shortcuts.len() < MAX_SHORTCUTS {
            self.shortcuts.push(shortcut);
            self.bump_seq();
        }
    }

    pub fn remove_shortcut(&mut self, id: &str) -> bool {
        let before = self.shortcuts.len();
        self.shortcuts.retain(|s| s.id != id);
        if self.shortcuts.len() != before {
            self.bump_seq();
            true
        } else {
            false
        }
    }

    /// Cycles focus among visible, non-minimized host windows (Alt+Tab style).
    /// Updates `FLAG_FOCUSED` across all entries and returns the newly focused `host_wid`.
    pub fn focus_next_window(&mut self, reverse: bool) -> Option<u64> {
        let eligible: Vec<usize> = self
            .windows
            .iter()
            .enumerate()
            .filter(|(_, w)| w.is_visible() && !w.is_minimized())
            .map(|(i, _)| i)
            .collect();

        if eligible.is_empty() {
            return None;
        }

        let current_pos = eligible.iter().position(|&idx| self.windows[idx].is_focused());
        let next_pos = match current_pos {
            Some(pos) if reverse => (pos + eligible.len() - 1) % eligible.len(),
            Some(pos) => (pos + 1) % eligible.len(),
            None if reverse => eligible.len() - 1,
            None => 0,
        };
        let target_idx = eligible[next_pos];

        for (i, win) in self.windows.iter_mut().enumerate() {
            if i == target_idx {
                win.flags |= FLAG_FOCUSED;
            } else {
                win.flags &= !FLAG_FOCUSED;
            }
        }

        let target_wid = self.windows[target_idx].host_wid;
        self.bump_seq();
        Some(target_wid)
    }

    /// Serializes the current bridge state into the `VSWM` binary snapshot format.
    pub fn serialize_snapshot(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(SNAPSHOT_HEADER_LEN + self.windows.len() * 48 + self.shortcuts.len() * 64);
        let snap_flags = if self.enabled { SNAP_FLAG_ENABLED } else { 0 };
        let win_count = self.windows.len().min(MAX_WINDOWS) as u32;
        let sc_count = self.shortcuts.len().min(MAX_SHORTCUTS) as u32;

        out.extend_from_slice(SEAMLESS_MAGIC);
        out.extend_from_slice(&SEAMLESS_VERSION.to_le_bytes());
        out.extend_from_slice(&snap_flags.to_le_bytes());
        out.extend_from_slice(&self.seq.to_le_bytes());
        out.extend_from_slice(&win_count.to_le_bytes());
        out.extend_from_slice(&sc_count.to_le_bytes());

        for win in self.windows.iter().take(MAX_WINDOWS) {
            out.extend_from_slice(&win.host_wid.to_le_bytes());
            out.extend_from_slice(&win.x.to_le_bytes());
            out.extend_from_slice(&win.y.to_le_bytes());
            out.extend_from_slice(&win.w.to_le_bytes());
            out.extend_from_slice(&win.h.to_le_bytes());
            out.extend_from_slice(&win.flags.to_le_bytes());
            write_str(&mut out, &win.title);
        }

        for sc in self.shortcuts.iter().take(MAX_SHORTCUTS) {
            write_str(&mut out, &sc.id);
            write_str(&mut out, &sc.name);
            write_str(&mut out, &sc.exec);
            write_str(&mut out, &sc.icon);
        }

        out
    }

    /// Decodes a `VSWM` binary snapshot. Returns `None` on malformed or truncated input.
    pub fn decode_snapshot(bytes: &[u8]) -> Option<SeamlessSnapshot> {
        if bytes.len() < SNAPSHOT_HEADER_LEN {
            return None;
        }
        if &bytes[0..4] != SEAMLESS_MAGIC {
            return None;
        }
        let version = read_u16_le(bytes, 4)?;
        if version != SEAMLESS_VERSION {
            return None;
        }
        let snap_flags = read_u16_le(bytes, 6)?;
        let seq = read_u64_le(bytes, 8)?;
        let win_count = read_u32_le(bytes, 16)? as usize;
        let sc_count = read_u32_le(bytes, 20)? as usize;

        if win_count > MAX_WINDOWS || sc_count > MAX_SHORTCUTS {
            return None;
        }

        let mut cur = SNAPSHOT_HEADER_LEN;
        let mut windows = Vec::with_capacity(win_count);
        for _ in 0..win_count {
            let host_wid = read_u64_le(bytes, cur)?;
            cur += 8;
            let x = read_i32_le(bytes, cur)?;
            cur += 4;
            let y = read_i32_le(bytes, cur)?;
            cur += 4;
            let w = read_i32_le(bytes, cur)?;
            cur += 4;
            let h = read_i32_le(bytes, cur)?;
            cur += 4;
            let flags = read_u32_le(bytes, cur)?;
            cur += 4;
            let title = read_str(bytes, &mut cur)?;
            windows.push(HostWindowEntry {
                host_wid,
                title,
                x,
                y,
                w,
                h,
                flags,
            });
        }

        let mut shortcuts = Vec::with_capacity(sc_count);
        for _ in 0..sc_count {
            let id = read_str(bytes, &mut cur)?;
            let name = read_str(bytes, &mut cur)?;
            let exec = read_str(bytes, &mut cur)?;
            let icon = read_str(bytes, &mut cur)?;
            shortcuts.push(HostShortcutEntry {
                id,
                name,
                exec,
                icon,
            });
        }

        if cur != bytes.len() {
            return None;
        }

        Some(SeamlessSnapshot {
            enabled: (snap_flags & SNAP_FLAG_ENABLED) != 0,
            seq,
            windows,
            shortcuts,
        })
    }

    /// Returns the cached snapshot bytes, rebuilding if state changed.
    pub fn snapshot_bytes(&mut self) -> &[u8] {
        self.ensure_snapshot();
        &self.snapshot
    }

    /// Reads the next byte from the Host -> Guest snapshot stream on port `0x051D`.
    pub fn read_data(&mut self) -> u8 {
        self.ensure_snapshot();
        if self.read_pos < self.snapshot.len() {
            let b = self.snapshot[self.read_pos];
            self.read_pos += 1;
            b
        } else {
            0
        }
    }

    /// Reads up to 4 bytes (little-endian) from the Host -> Guest snapshot stream.
    pub fn read_data_dword(&mut self) -> u32 {
        let b0 = self.read_data() as u32;
        let b1 = self.read_data() as u32;
        let b2 = self.read_data() as u32;
        let b3 = self.read_data() as u32;
        b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)
    }

    /// Appends one byte to the Guest -> Host command buffer on port `0x051D`.
    pub fn write_data(&mut self, byte: u8) {
        if self.cmd_overflow {
            return;
        }
        if self.cmd_buf.len() >= MAX_CMD_BUFFER {
            self.cmd_overflow = true;
            return;
        }
        self.cmd_buf.push(byte);
    }

    /// Appends a little-endian 32-bit value to the Guest -> Host command buffer.
    pub fn write_data_dword(&mut self, val: u32) {
        for b in val.to_le_bytes() {
            self.write_data(b);
        }
    }

    /// Reads the bridge status register on port `0x051E`.
    pub fn read_ctrl(&mut self) -> u8 {
        self.ensure_snapshot();
        let mut status = 0u8;
        if self.enabled {
            status |= STATUS_ENABLED;
        }
        if self.read_pos < self.snapshot.len() {
            status |= STATUS_DATA_AVAIL;
        }
        if !self.pending_cmds.is_empty() {
            status |= STATUS_CMD_PENDING;
        }
        if self.cmd_overflow {
            status |= STATUS_CMD_OVERFLOW;
        }
        status
    }

    /// Handles a control command write to port `0x051E`.
    pub fn write_ctrl(&mut self, cmd: u8) {
        match cmd {
            CMD_RESET_READ => {
                self.snapshot_dirty = true;
                self.read_pos = 0;
                self.ensure_snapshot();
            }
            CMD_COMMIT_CMD => {
                if self.cmd_overflow {
                    self.cmd_buf.clear();
                    self.cmd_overflow = false;
                    self.invalid_cmd_count += 1;
                    return;
                }
                let raw = std::mem::take(&mut self.cmd_buf);
                if let Some(decoded) = Self::decode_guest_cmd(&raw) {
                    if let SeamlessGuestCmd::ToggleSeamless(enabled) = decoded {
                        self.set_enabled(enabled);
                    }
                    self.pending_cmds.push_back(decoded);
                } else {
                    self.invalid_cmd_count += 1;
                }
            }
            CMD_CLEAR_CMD => {
                self.cmd_buf.clear();
                self.cmd_overflow = false;
            }
            CMD_ENABLE => {
                self.set_enabled(true);
                self.pending_cmds.push_back(SeamlessGuestCmd::ToggleSeamless(true));
            }
            CMD_DISABLE => {
                self.set_enabled(false);
                self.pending_cmds.push_back(SeamlessGuestCmd::ToggleSeamless(false));
            }
            _ => {
                self.invalid_cmd_count += 1;
            }
        }
    }

    /// Drains all queued Guest -> Host commands in FIFO order.
    pub fn take_cmds(&mut self) -> Vec<SeamlessGuestCmd> {
        self.pending_cmds.drain(..).collect()
    }

    /// Encodes a `SeamlessGuestCmd` into the wire frame written to port `0x051D`.
    pub fn encode_guest_cmd(cmd: &SeamlessGuestCmd) -> Vec<u8> {
        let mut out = Vec::new();
        match cmd {
            SeamlessGuestCmd::Focus(wid) => {
                out.push(GUEST_OP_FOCUS);
                out.extend_from_slice(&wid.to_le_bytes());
            }
            SeamlessGuestCmd::Minimize(wid) => {
                out.push(GUEST_OP_MINIMIZE);
                out.extend_from_slice(&wid.to_le_bytes());
            }
            SeamlessGuestCmd::Maximize(wid) => {
                out.push(GUEST_OP_MAXIMIZE);
                out.extend_from_slice(&wid.to_le_bytes());
            }
            SeamlessGuestCmd::Restore(wid) => {
                out.push(GUEST_OP_RESTORE);
                out.extend_from_slice(&wid.to_le_bytes());
            }
            SeamlessGuestCmd::MoveResize { wid, x, y, w, h } => {
                out.push(GUEST_OP_MOVE_RESIZE);
                out.extend_from_slice(&wid.to_le_bytes());
                out.extend_from_slice(&x.to_le_bytes());
                out.extend_from_slice(&y.to_le_bytes());
                out.extend_from_slice(&w.to_le_bytes());
                out.extend_from_slice(&h.to_le_bytes());
            }
            SeamlessGuestCmd::Close(wid) => {
                out.push(GUEST_OP_CLOSE);
                out.extend_from_slice(&wid.to_le_bytes());
            }
            SeamlessGuestCmd::LaunchShortcut(id) => {
                out.push(GUEST_OP_LAUNCH_SHORTCUT);
                write_str(&mut out, id);
            }
            SeamlessGuestCmd::ToggleSeamless(enabled) => {
                out.push(GUEST_OP_TOGGLE_SEAMLESS);
                out.push(u8::from(*enabled));
            }
        }
        out
    }

    /// Decodes a single Guest -> Host command frame.
    /// Rejects truncated payloads, trailing bytes, invalid UTF-8, and unknown opcodes.
    pub fn decode_guest_cmd(bytes: &[u8]) -> Option<SeamlessGuestCmd> {
        let &op = bytes.first()?;
        let payload = &bytes[1..];
        match op {
            GUEST_OP_FOCUS => {
                if payload.len() != 8 {
                    return None;
                }
                Some(SeamlessGuestCmd::Focus(read_u64_le(payload, 0)?))
            }
            GUEST_OP_MINIMIZE => {
                if payload.len() != 8 {
                    return None;
                }
                Some(SeamlessGuestCmd::Minimize(read_u64_le(payload, 0)?))
            }
            GUEST_OP_MAXIMIZE => {
                if payload.len() != 8 {
                    return None;
                }
                Some(SeamlessGuestCmd::Maximize(read_u64_le(payload, 0)?))
            }
            GUEST_OP_RESTORE => {
                if payload.len() != 8 {
                    return None;
                }
                Some(SeamlessGuestCmd::Restore(read_u64_le(payload, 0)?))
            }
            GUEST_OP_MOVE_RESIZE => {
                if payload.len() != 24 {
                    return None;
                }
                Some(SeamlessGuestCmd::MoveResize {
                    wid: read_u64_le(payload, 0)?,
                    x: read_i32_le(payload, 8)?,
                    y: read_i32_le(payload, 12)?,
                    w: read_i32_le(payload, 16)?,
                    h: read_i32_le(payload, 20)?,
                })
            }
            GUEST_OP_CLOSE => {
                if payload.len() != 8 {
                    return None;
                }
                Some(SeamlessGuestCmd::Close(read_u64_le(payload, 0)?))
            }
            GUEST_OP_LAUNCH_SHORTCUT => {
                let mut cur = 0usize;
                let id = read_str(payload, &mut cur)?;
                if cur != payload.len() || id.is_empty() {
                    return None;
                }
                Some(SeamlessGuestCmd::LaunchShortcut(id))
            }
            GUEST_OP_TOGGLE_SEAMLESS => {
                if payload.len() != 1 {
                    return None;
                }
                match payload[0] {
                    0 => Some(SeamlessGuestCmd::ToggleSeamless(false)),
                    1 => Some(SeamlessGuestCmd::ToggleSeamless(true)),
                    _ => None,
                }
            }
            _ => None,
        }
    }

    fn bump_seq(&mut self) {
        self.seq = self.seq.wrapping_add(1);
        self.snapshot_dirty = true;
    }

    fn ensure_snapshot(&mut self) {
        if self.snapshot_dirty {
            self.snapshot = self.serialize_snapshot();
            self.snapshot_dirty = false;
        }
    }
}

fn truncate_utf8(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn write_str(out: &mut Vec<u8>, s: &str) {
    let clamped = truncate_utf8(s, MAX_STR_LEN);
    let len = clamped.len() as u16;
    out.extend_from_slice(&len.to_le_bytes());
    out.extend_from_slice(clamped.as_bytes());
}

fn read_str(bytes: &[u8], cur: &mut usize) -> Option<String> {
    let len = read_u16_le(bytes, *cur)? as usize;
    if len > MAX_STR_LEN {
        return None;
    }
    let start = cur.checked_add(2)?;
    let end = start.checked_add(len)?;
    if end > bytes.len() {
        return None;
    }
    let s = std::str::from_utf8(&bytes[start..end]).ok()?.to_owned();
    *cur = end;
    Some(s)
}

fn read_u16_le(bytes: &[u8], off: usize) -> Option<u16> {
    let slice = bytes.get(off..off.checked_add(2)?)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(bytes: &[u8], off: usize) -> Option<u32> {
    let slice = bytes.get(off..off.checked_add(4)?)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_i32_le(bytes: &[u8], off: usize) -> Option<i32> {
    read_u32_le(bytes, off).map(|v| v as i32)
}

fn read_u64_le(bytes: &[u8], off: usize) -> Option<u64> {
    let slice = bytes.get(off..off.checked_add(8)?)?;
    Some(u64::from_le_bytes([
        slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_window(wid: u64, title: &str, flags: u32) -> HostWindowEntry {
        HostWindowEntry {
            host_wid: wid,
            title: title.to_owned(),
            x: 100,
            y: 50,
            w: 800,
            h: 600,
            flags,
        }
    }

    fn send_guest_cmd(bridge: &mut SeamlessBridge, cmd: &SeamlessGuestCmd) {
        let frame = SeamlessBridge::encode_guest_cmd(cmd);
        for b in frame {
            bridge.write_data(b);
        }
        bridge.write_ctrl(CMD_COMMIT_CMD);
    }

    #[test]
    fn snapshot_protocol_roundtrip_byte_and_dword() {
        let mut bridge = SeamlessBridge::new();
        bridge.set_enabled(true);
        bridge.set_windows(vec![
            sample_window(0x101, "Terminal", FLAG_VISIBLE | FLAG_FOCUSED | FLAG_LINUX_HOST),
            sample_window(0x202, "Browser - vibeOS", FLAG_VISIBLE | FLAG_MAXIMIZED),
        ]);
        bridge.set_shortcuts(vec![HostShortcutEntry {
            id: "firefox".to_owned(),
            name: "Firefox".to_owned(),
            exec: "/usr/bin/firefox".to_owned(),
            icon: "web-browser".to_owned(),
        }]);

        // Byte-by-byte stream read after CMD_RESET_READ.
        bridge.write_ctrl(CMD_RESET_READ);
        assert_ne!(bridge.read_ctrl() & STATUS_ENABLED, 0);
        assert_ne!(bridge.read_ctrl() & STATUS_DATA_AVAIL, 0);

        let expected_len = bridge.snapshot_bytes().len();
        let mut streamed = Vec::with_capacity(expected_len);
        for _ in 0..expected_len {
            streamed.push(bridge.read_data());
        }
        assert_eq!(bridge.read_ctrl() & STATUS_DATA_AVAIL, 0);
        assert_eq!(bridge.read_data(), 0);

        let decoded = SeamlessBridge::decode_snapshot(&streamed).expect("valid snapshot");
        assert!(decoded.enabled);
        assert_eq!(decoded.seq, bridge.seq());
        assert_eq!(decoded.windows, bridge.windows());
        assert_eq!(decoded.shortcuts, bridge.shortcuts());

        // Dword stream read after CMD_RESET_READ.
        bridge.write_ctrl(CMD_RESET_READ);
        let mut dword_stream = Vec::new();
        let dword_count = (expected_len + 3) / 4;
        for _ in 0..dword_count {
            dword_stream.extend_from_slice(&bridge.read_data_dword().to_le_bytes());
        }
        dword_stream.truncate(expected_len);
        assert_eq!(dword_stream, streamed);
    }

    #[test]
    fn multi_window_updates_and_removals() {
        let mut bridge = SeamlessBridge::new();
        let seq0 = bridge.seq();

        bridge.upsert_window(sample_window(1, "Alpha", FLAG_VISIBLE));
        bridge.upsert_window(sample_window(2, "Beta", FLAG_VISIBLE | FLAG_MINIMIZED));
        bridge.upsert_window(sample_window(3, "Gamma", FLAG_VISIBLE | FLAG_MAXIMIZED));
        assert_eq!(bridge.windows().len(), 3);
        assert!(bridge.seq() > seq0);

        // Update existing window in place.
        let mut updated = sample_window(2, "Beta (Active)", FLAG_VISIBLE | FLAG_FOCUSED);
        updated.x = 320;
        updated.w = 1024;
        bridge.upsert_window(updated.clone());
        assert_eq!(bridge.windows().len(), 3);
        assert_eq!(bridge.windows()[1], updated);

        // Remove window.
        assert!(bridge.remove_window(1));
        assert!(!bridge.remove_window(999));
        assert_eq!(bridge.windows().len(), 2);

        bridge.write_ctrl(CMD_RESET_READ);
        let snap = SeamlessBridge::decode_snapshot(bridge.snapshot_bytes()).unwrap();
        assert_eq!(snap.windows.len(), 2);
        assert_eq!(snap.windows[0].title, "Beta (Active)");
        assert_eq!(snap.windows[1].host_wid, 3);
    }

    #[test]
    fn alt_tab_focus_cycling_skips_hidden_and_minimized() {
        let mut bridge = SeamlessBridge::new();
        assert_eq!(bridge.focus_next_window(false), None);

        bridge.set_windows(vec![
            sample_window(10, "Visible 1", FLAG_VISIBLE | FLAG_FOCUSED),
            sample_window(20, "Hidden", 0),
            sample_window(30, "Minimized", FLAG_VISIBLE | FLAG_MINIMIZED),
            sample_window(40, "Visible 2", FLAG_VISIBLE),
            sample_window(50, "Visible 3", FLAG_VISIBLE),
        ]);

        assert_eq!(bridge.focus_next_window(false), Some(40));
        assert!(bridge.windows()[3].is_focused());
        assert!(!bridge.windows()[0].is_focused());

        assert_eq!(bridge.focus_next_window(false), Some(50));
        assert_eq!(bridge.focus_next_window(false), Some(10));
        // Reverse cycling (Alt+Shift+Tab).
        assert_eq!(bridge.focus_next_window(true), Some(50));
        assert_eq!(bridge.focus_next_window(true), Some(40));

        // No initially focused window picks first (forward) or last (reverse).
        bridge.set_windows(vec![
            sample_window(1, "A", FLAG_VISIBLE),
            sample_window(2, "B", FLAG_VISIBLE),
        ]);
        assert_eq!(bridge.focus_next_window(false), Some(1));
        bridge.set_windows(vec![
            sample_window(1, "A", FLAG_VISIBLE),
            sample_window(2, "B", FLAG_VISIBLE),
        ]);
        assert_eq!(bridge.focus_next_window(true), Some(2));
    }

    #[test]
    fn guest_commands_and_shortcut_launch_roundtrip() {
        let mut bridge = SeamlessBridge::new();
        let expected = vec![
            SeamlessGuestCmd::Focus(42),
            SeamlessGuestCmd::Minimize(42),
            SeamlessGuestCmd::Maximize(42),
            SeamlessGuestCmd::Restore(42),
            SeamlessGuestCmd::MoveResize {
                wid: 42,
                x: -20,
                y: 64,
                w: 1280,
                h: 720,
            },
            SeamlessGuestCmd::Close(42),
            SeamlessGuestCmd::LaunchShortcut("org.gnome.Terminal".to_owned()),
            SeamlessGuestCmd::ToggleSeamless(true),
            SeamlessGuestCmd::ToggleSeamless(false),
        ];

        for cmd in &expected {
            send_guest_cmd(&mut bridge, cmd);
        }

        assert_ne!(bridge.read_ctrl() & STATUS_CMD_PENDING, 0);
        assert_eq!(bridge.take_cmds(), expected);
        assert_eq!(bridge.read_ctrl() & STATUS_CMD_PENDING, 0);
        assert_eq!(bridge.invalid_cmd_count(), 0);
    }

    #[test]
    fn invalid_and_truncated_packets_fail_safely() {
        // Snapshot decoding rejects bad magic, wrong version, truncated header, trailing bytes.
        assert!(SeamlessBridge::decode_snapshot(&[]).is_none());
        assert!(SeamlessBridge::decode_snapshot(b"NOPE01234567890123456789").is_none());

        let mut bridge = SeamlessBridge::new();
        bridge.upsert_window(sample_window(7, "Test", FLAG_VISIBLE));
        let valid = bridge.serialize_snapshot();
        assert!(SeamlessBridge::decode_snapshot(&valid[..valid.len() - 1]).is_none());

        let mut bad_version = valid.clone();
        bad_version[4] = 99;
        assert!(SeamlessBridge::decode_snapshot(&bad_version).is_none());

        let mut trailing = valid;
        trailing.push(0xAA);
        assert!(SeamlessBridge::decode_snapshot(&trailing).is_none());

        // Guest command decoding rejects empty, truncated, unknown opcode, bad bool, invalid UTF-8.
        let invalid_frames: Vec<&[u8]> = vec![
            &[],
            &[GUEST_OP_FOCUS, 1, 2, 3],
            &[GUEST_OP_MOVE_RESIZE, 1, 2, 3, 4],
            &[GUEST_OP_LAUNCH_SHORTCUT, 0, 0], // empty id
            &[GUEST_OP_LAUNCH_SHORTCUT, 4, 0, b'a', b'b'], // truncated string
            &[GUEST_OP_LAUNCH_SHORTCUT, 2, 0, 0xFF, 0xFE], // invalid UTF-8
            &[GUEST_OP_TOGGLE_SEAMLESS, 2], // invalid bool
            &[GUEST_OP_CLOSE, 1, 2, 3, 4, 5, 6, 7, 8, 9], // trailing byte
            &[0xFE, 0x00], // unknown opcode
        ];

        for frame in invalid_frames {
            for &b in frame {
                bridge.write_data(b);
            }
            bridge.write_ctrl(CMD_COMMIT_CMD);
        }

        // Unknown control command also increments invalid count.
        bridge.write_ctrl(0xEE);

        assert_eq!(bridge.take_cmds(), Vec::new());
        assert_eq!(bridge.invalid_cmd_count(), 10);

        // Oversized command buffer sets overflow flag and drops cleanly on commit.
        for _ in 0..(MAX_CMD_BUFFER + 16) {
            bridge.write_data(0x01);
        }
        assert_ne!(bridge.read_ctrl() & STATUS_CMD_OVERFLOW, 0);
        bridge.write_ctrl(CMD_COMMIT_CMD);
        assert_eq!(bridge.read_ctrl() & STATUS_CMD_OVERFLOW, 0);
        assert_eq!(bridge.invalid_cmd_count(), 11);
    }

    #[test]
    fn seamless_toggle_via_ctrl_and_cmd() {
        let mut bridge = SeamlessBridge::new();
        assert!(!bridge.is_enabled());

        bridge.write_ctrl(CMD_ENABLE);
        assert!(bridge.is_enabled());
        assert_ne!(bridge.read_ctrl() & STATUS_ENABLED, 0);

        bridge.write_ctrl(CMD_DISABLE);
        assert!(!bridge.is_enabled());
        assert_eq!(bridge.read_ctrl() & STATUS_ENABLED, 0);

        assert_eq!(
            bridge.take_cmds(),
            vec![
                SeamlessGuestCmd::ToggleSeamless(true),
                SeamlessGuestCmd::ToggleSeamless(false),
            ]
        );

        // Toggle via framed guest command updates `enabled` immediately.
        send_guest_cmd(&mut bridge, &SeamlessGuestCmd::ToggleSeamless(true));
        assert!(bridge.is_enabled());
        let snap = SeamlessBridge::decode_snapshot(bridge.snapshot_bytes()).unwrap();
        assert!(snap.enabled);
    }
}
