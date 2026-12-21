//! Lock-free 4 KiB SPSC shared-memory input ringbuffer for paravirt mouse and keyboard events.
//!
//! Memory layout of the 4 KiB page at guest physical address `gpa`:
//! - Bytes `0..64`: header (`magic`, `version`, `capacity`, `head`, `tail`, `dropped`, `irq_armed`)
//! - Bytes `64..4096`: array of `capacity` (252) fixed-size 16-byte `ParavirtInputEvent` slots
//!
//! The host is the single producer (updates event slots, then `head`, and `dropped` on overflow).
//! The guest is the single consumer (reads event slots up to `head`, then updates `tail`).
//! One slot is left empty to distinguish full from empty (`capacity - 1 = 251` usable events).

use std::sync::atomic::{Ordering, fence};

pub const PARAVIRT_INPUT_MAGIC: u32 = 0x5650_494E; // "VPIN" in big-endian, b"NIPV" on wire LE
pub const PARAVIRT_INPUT_VERSION: u32 = 1;
pub const PARAVIRT_INPUT_PAGE_SIZE: usize = 4096;

pub const PARAVIRT_INPUT_HEADER_SIZE: usize = 64;
pub const PARAVIRT_INPUT_EVENT_SIZE: usize = 16;
pub const PARAVIRT_INPUT_CAPACITY: u32 =
    ((PARAVIRT_INPUT_PAGE_SIZE - PARAVIRT_INPUT_HEADER_SIZE) / PARAVIRT_INPUT_EVENT_SIZE) as u32;

const OFF_MAGIC: usize = 0;
const OFF_VERSION: usize = 4;
const OFF_CAPACITY: usize = 8;
const OFF_HEAD: usize = 12;
const OFF_TAIL: usize = 16;
const OFF_DROPPED: usize = 20;
const OFF_IRQ_ARMED: usize = 24;

pub const EVENT_FLAG_PRESSED: u8 = 1 << 0;
pub const EVENT_FLAG_EXTENDED: u8 = 1 << 1;

/// Event discriminator stored in `ParavirtInputEvent::kind`.
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputEventKind {
    MouseAbs = 1,
    Key = 2,
}

impl InputEventKind {
    pub fn from_u8(v: u8) -> Option<Self> {
        match v {
            1 => Some(Self::MouseAbs),
            2 => Some(Self::Key),
            _ => None,
        }
    }
}

/// Fixed-size 16-byte paravirt input event slot (little-endian fields on guest RAM).
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ParavirtInputEvent {
    pub kind: u8,
    pub flags: u8,
    pub buttons: u8,
    pub wheel: i8,
    pub x: u16,
    pub y: u16,
    pub scancode: u8,
    pub reserved: [u8; 7],
}

const _: () = assert!(core::mem::size_of::<ParavirtInputEvent>() == PARAVIRT_INPUT_EVENT_SIZE);

impl ParavirtInputEvent {
    pub fn mouse_abs(x: u16, y: u16, buttons: u8, wheel: i8) -> Self {
        Self {
            kind: InputEventKind::MouseAbs as u8,
            flags: 0,
            buttons,
            wheel,
            x,
            y,
            scancode: 0,
            reserved: [0; 7],
        }
    }

    pub fn key(scancode: u8, pressed: bool, extended: bool) -> Self {
        let mut flags = 0u8;
        if pressed {
            flags |= EVENT_FLAG_PRESSED;
        }
        if extended {
            flags |= EVENT_FLAG_EXTENDED;
        }
        Self {
            kind: InputEventKind::Key as u8,
            flags,
            buttons: 0,
            wheel: 0,
            x: 0,
            y: 0,
            scancode,
            reserved: [0; 7],
        }
    }

    pub fn event_kind(&self) -> Option<InputEventKind> {
        InputEventKind::from_u8(self.kind)
    }

    pub fn to_le_bytes(self) -> [u8; PARAVIRT_INPUT_EVENT_SIZE] {
        let mut out = [0u8; PARAVIRT_INPUT_EVENT_SIZE];
        out[0] = self.kind;
        out[1] = self.flags;
        out[2] = self.buttons;
        out[3] = self.wheel as u8;
        out[4..6].copy_from_slice(&self.x.to_le_bytes());
        out[6..8].copy_from_slice(&self.y.to_le_bytes());
        out[8] = self.scancode;
        out[9..16].copy_from_slice(&self.reserved);
        out
    }

    pub fn from_le_bytes(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < PARAVIRT_INPUT_EVENT_SIZE {
            return None;
        }
        let mut reserved = [0u8; 7];
        reserved.copy_from_slice(&bytes[9..16]);
        Some(Self {
            kind: bytes[0],
            flags: bytes[1],
            buttons: bytes[2],
            wheel: bytes[3] as i8,
            x: u16::from_le_bytes([bytes[4], bytes[5]]),
            y: u16::from_le_bytes([bytes[6], bytes[7]]),
            scancode: bytes[8],
            reserved,
        })
    }
}

/// Host-side controller for a 4 KiB SPSC paravirt input ringbuffer in guest RAM.
#[derive(Debug, Clone)]
pub struct ParavirtInputRing {
    capacity: u32,
    irq_armed_default: bool,
    dropped_local: u32,
}

impl Default for ParavirtInputRing {
    fn default() -> Self {
        Self::new()
    }
}

impl ParavirtInputRing {
    pub fn new() -> Self {
        Self {
            capacity: PARAVIRT_INPUT_CAPACITY,
            irq_armed_default: true,
            dropped_local: 0,
        }
    }

    pub fn capacity(&self) -> u32 {
        self.capacity
    }

    pub fn dropped_local(&self) -> u32 {
        self.dropped_local
    }

    /// Initialize the 4 KiB ring page header in guest RAM and zero all event slots.
    pub fn write_header_to_ram(&self, ram: &mut [u8], gpa: u64) -> Result<(), &'static str> {
        let base = page_base(ram.len(), gpa).ok_or("paravirt input ring page out of RAM bounds")?;
        let page = &mut ram[base..base + PARAVIRT_INPUT_PAGE_SIZE];
        page.fill(0);
        write_u32_le(page, OFF_MAGIC, PARAVIRT_INPUT_MAGIC);
        write_u32_le(page, OFF_VERSION, PARAVIRT_INPUT_VERSION);
        write_u32_le(page, OFF_CAPACITY, self.capacity);
        write_u32_le(page, OFF_HEAD, 0);
        write_u32_le(page, OFF_TAIL, 0);
        write_u32_le(page, OFF_DROPPED, 0);
        write_u32_le(page, OFF_IRQ_ARMED, u32::from(self.irq_armed_default));
        fence(Ordering::Release);
        Ok(())
    }

    /// Push an absolute mouse event into the ring. Returns `false` if the ring is full or invalid.
    pub fn push_mouse_event(
        &mut self,
        ram: &mut [u8],
        gpa: u64,
        x: u16,
        y: u16,
        buttons: u8,
        wheel: i8,
    ) -> bool {
        self.push_event(ram, gpa, ParavirtInputEvent::mouse_abs(x, y, buttons, wheel))
    }

    /// Push a keyboard scancode event into the ring. Returns `false` if the ring is full or invalid.
    pub fn push_key_event(
        &mut self,
        ram: &mut [u8],
        gpa: u64,
        scancode: u8,
        pressed: bool,
        extended: bool,
    ) -> bool {
        self.push_event(ram, gpa, ParavirtInputEvent::key(scancode, pressed, extended))
    }

    /// Read the next unconsumed event at `tail` without mutating guest RAM.
    pub fn consume_for_test(&self, ram: &[u8], gpa: u64) -> Option<ParavirtInputEvent> {
        let base = page_base(ram.len(), gpa)?;
        let page = &ram[base..base + PARAVIRT_INPUT_PAGE_SIZE];
        let (capacity, head, tail) = read_valid_cursors(page)?;
        if head == tail {
            return None;
        }
        let slot_off = slot_offset(tail, capacity)?;
        ParavirtInputEvent::from_le_bytes(&page[slot_off..slot_off + PARAVIRT_INPUT_EVENT_SIZE])
    }

    /// Return the number of pending events waiting for the guest consumer.
    pub fn pending_count(&self, ram: &[u8], gpa: u64) -> u32 {
        let Some(base) = page_base(ram.len(), gpa) else {
            return 0;
        };
        let page = &ram[base..base + PARAVIRT_INPUT_PAGE_SIZE];
        let Some((capacity, head, tail)) = read_valid_cursors(page) else {
            return 0;
        };
        if head >= tail {
            head - tail
        } else {
            capacity - (tail - head)
        }
    }

    /// Return true when the guest has armed IRQ delivery and at least one event is pending.
    pub fn needs_irq(&self, ram: &[u8], gpa: u64) -> bool {
        let Some(base) = page_base(ram.len(), gpa) else {
            return false;
        };
        let page = &ram[base..base + PARAVIRT_INPUT_PAGE_SIZE];
        let Some((capacity, head, tail)) = read_valid_cursors(page) else {
            return false;
        };
        let _ = capacity;
        let irq_armed = read_u32_le(page, OFF_IRQ_ARMED) != 0;
        irq_armed && head != tail
    }

    /// Set the `irq_armed` field in the ring header.
    pub fn set_irq_armed(&self, ram: &mut [u8], gpa: u64, armed: bool) -> Result<(), &'static str> {
        let base = page_base(ram.len(), gpa).ok_or("paravirt input ring page out of RAM bounds")?;
        let page = &mut ram[base..base + PARAVIRT_INPUT_PAGE_SIZE];
        if read_valid_cursors(page).is_none() {
            return Err("invalid paravirt input ring header");
        }
        write_u32_le(page, OFF_IRQ_ARMED, u32::from(armed));
        fence(Ordering::Release);
        Ok(())
    }

    fn push_event(&mut self, ram: &mut [u8], gpa: u64, event: ParavirtInputEvent) -> bool {
        let Some(base) = page_base(ram.len(), gpa) else {
            self.dropped_local = self.dropped_local.saturating_add(1);
            return false;
        };
        let page = &mut ram[base..base + PARAVIRT_INPUT_PAGE_SIZE];
        let Some((capacity, head, tail)) = read_valid_cursors(page) else {
            self.dropped_local = self.dropped_local.saturating_add(1);
            return false;
        };
        let next_head = (head + 1) % capacity;
        if next_head == tail {
            let dropped = read_u32_le(page, OFF_DROPPED).saturating_add(1);
            write_u32_le(page, OFF_DROPPED, dropped);
            self.dropped_local = self.dropped_local.saturating_add(1);
            return false;
        }
        let Some(slot_off) = slot_offset(head, capacity) else {
            self.dropped_local = self.dropped_local.saturating_add(1);
            return false;
        };
        let bytes = event.to_le_bytes();
        page[slot_off..slot_off + PARAVIRT_INPUT_EVENT_SIZE].copy_from_slice(&bytes);
        // Ensure event payload is visible before advancing the producer head cursor.
        fence(Ordering::Release);
        write_u32_le(page, OFF_HEAD, next_head);
        true
    }
}

fn page_base(ram_len: usize, gpa: u64) -> Option<usize> {
    let base = usize::try_from(gpa).ok()?;
    let end = base.checked_add(PARAVIRT_INPUT_PAGE_SIZE)?;
    if end > ram_len {
        return None;
    }
    Some(base)
}

fn read_valid_cursors(page: &[u8]) -> Option<(u32, u32, u32)> {
    if read_u32_le(page, OFF_MAGIC) != PARAVIRT_INPUT_MAGIC {
        return None;
    }
    if read_u32_le(page, OFF_VERSION) != PARAVIRT_INPUT_VERSION {
        return None;
    }
    let capacity = read_u32_le(page, OFF_CAPACITY);
    if capacity < 2 || capacity > PARAVIRT_INPUT_CAPACITY {
        return None;
    }
    let head = read_u32_le(page, OFF_HEAD);
    let tail = read_u32_le(page, OFF_TAIL);
    if head >= capacity || tail >= capacity {
        return None;
    }
    Some((capacity, head, tail))
}

fn slot_offset(index: u32, capacity: u32) -> Option<usize> {
    if index >= capacity {
        return None;
    }
    let off = PARAVIRT_INPUT_HEADER_SIZE.checked_add((index as usize).checked_mul(PARAVIRT_INPUT_EVENT_SIZE)?)?;
    if off + PARAVIRT_INPUT_EVENT_SIZE > PARAVIRT_INPUT_PAGE_SIZE {
        return None;
    }
    Some(off)
}

fn read_u32_le(buf: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
}

fn write_u32_le(buf: &mut [u8], off: usize, val: u32) {
    buf[off..off + 4].copy_from_slice(&val.to_le_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEST_GPA: u64 = 0x2000;

    fn make_ram() -> Vec<u8> {
        vec![0u8; 0x8000]
    }

    fn guest_consume(ram: &mut [u8], gpa: u64) -> Option<ParavirtInputEvent> {
        let base = page_base(ram.len(), gpa)?;
        let page = &mut ram[base..base + PARAVIRT_INPUT_PAGE_SIZE];
        let (capacity, head, tail) = read_valid_cursors(page)?;
        if head == tail {
            return None;
        }
        let off = slot_offset(tail, capacity)?;
        let ev = ParavirtInputEvent::from_le_bytes(&page[off..off + PARAVIRT_INPUT_EVENT_SIZE])?;
        fence(Ordering::Acquire);
        write_u32_le(page, OFF_TAIL, (tail + 1) % capacity);
        Some(ev)
    }

    fn read_dropped(ram: &[u8], gpa: u64) -> u32 {
        let base = page_base(ram.len(), gpa).expect("valid gpa");
        read_u32_le(&ram[base..base + PARAVIRT_INPUT_PAGE_SIZE], OFF_DROPPED)
    }

    #[test]
    fn header_serialization_and_bounds() {
        let mut ram = make_ram();
        let ring = ParavirtInputRing::new();
        ring.write_header_to_ram(&mut ram, TEST_GPA).unwrap();

        let base = TEST_GPA as usize;
        let page = &ram[base..base + PARAVIRT_INPUT_PAGE_SIZE];
        assert_eq!(read_u32_le(page, OFF_MAGIC), PARAVIRT_INPUT_MAGIC);
        assert_eq!(read_u32_le(page, OFF_VERSION), PARAVIRT_INPUT_VERSION);
        assert_eq!(read_u32_le(page, OFF_CAPACITY), PARAVIRT_INPUT_CAPACITY);
        assert_eq!(read_u32_le(page, OFF_HEAD), 0);
        assert_eq!(read_u32_le(page, OFF_TAIL), 0);
        assert_eq!(read_u32_le(page, OFF_DROPPED), 0);
        assert_eq!(read_u32_le(page, OFF_IRQ_ARMED), 1);
        assert_eq!(ring.pending_count(&ram, TEST_GPA), 0);
        assert!(!ring.needs_irq(&ram, TEST_GPA));
        assert!(ring.consume_for_test(&ram, TEST_GPA).is_none());

        let oob_gpa = (ram.len() - 1024) as u64;
        assert!(ring.write_header_to_ram(&mut ram, oob_gpa).is_err());
    }

    #[test]
    fn push_and_consume_mouse_and_key_events() {
        let mut ram = make_ram();
        let mut ring = ParavirtInputRing::new();
        ring.write_header_to_ram(&mut ram, TEST_GPA).unwrap();

        assert!(ring.push_mouse_event(&mut ram, TEST_GPA, 320, 240, 0x05, -2));
        assert!(ring.push_key_event(&mut ram, TEST_GPA, 0x48, true, true));
        assert_eq!(ring.pending_count(&ram, TEST_GPA), 2);
        assert!(ring.needs_irq(&ram, TEST_GPA));

        let peek = ring.consume_for_test(&ram, TEST_GPA).unwrap();
        assert_eq!(peek.event_kind(), Some(InputEventKind::MouseAbs));
        assert_eq!(peek.x, 320);
        assert_eq!(peek.y, 240);
        assert_eq!(peek.buttons, 0x05);
        assert_eq!(peek.wheel, -2);

        let ev1 = guest_consume(&mut ram, TEST_GPA).unwrap();
        assert_eq!(ev1, peek);
        let ev2 = guest_consume(&mut ram, TEST_GPA).unwrap();
        assert_eq!(ev2.event_kind(), Some(InputEventKind::Key));
        assert_eq!(ev2.scancode, 0x48);
        assert_eq!(ev2.flags, EVENT_FLAG_PRESSED | EVENT_FLAG_EXTENDED);

        assert_eq!(ring.pending_count(&ram, TEST_GPA), 0);
        assert!(!ring.needs_irq(&ram, TEST_GPA));
        assert!(guest_consume(&mut ram, TEST_GPA).is_none());
    }

    #[test]
    fn full_ring_drop_accounting() {
        let mut ram = make_ram();
        let mut ring = ParavirtInputRing::new();
        ring.write_header_to_ram(&mut ram, TEST_GPA).unwrap();

        let usable = ring.capacity() - 1;
        for i in 0..usable {
            assert!(ring.push_mouse_event(&mut ram, TEST_GPA, i as u16, i as u16, 0, 0));
        }
        assert_eq!(ring.pending_count(&ram, TEST_GPA), usable);
        assert_eq!(read_dropped(&ram, TEST_GPA), 0);

        for extra in 0..17u16 {
            assert!(!ring.push_mouse_event(&mut ram, TEST_GPA, extra, extra, 1, 0));
        }
        assert_eq!(ring.pending_count(&ram, TEST_GPA), usable);
        assert_eq!(read_dropped(&ram, TEST_GPA), 17);
        assert_eq!(ring.dropped_local(), 17);

        let first = guest_consume(&mut ram, TEST_GPA).unwrap();
        assert_eq!(first.x, 0);
        assert_eq!(first.y, 0);
        assert!(ring.push_mouse_event(&mut ram, TEST_GPA, 999, 888, 2, 1));
        assert_eq!(ring.pending_count(&ram, TEST_GPA), usable);
    }

    #[test]
    fn wrap_around_preserves_order() {
        let mut ram = make_ram();
        let mut ring = ParavirtInputRing::new();
        ring.write_header_to_ram(&mut ram, TEST_GPA).unwrap();

        let total = ring.capacity() * 3 + 19;
        for seq in 0..total {
            assert!(ring.push_mouse_event(&mut ram, TEST_GPA, seq as u16, (seq * 2) as u16, (seq & 7) as u8, 0));
            let ev = guest_consume(&mut ram, TEST_GPA).unwrap();
            assert_eq!(ev.x, seq as u16);
            assert_eq!(ev.y, (seq * 2) as u16);
            assert_eq!(ev.buttons, (seq & 7) as u8);
        }
        assert_eq!(ring.pending_count(&ram, TEST_GPA), 0);
        assert_eq!(read_dropped(&ram, TEST_GPA), 0);
    }

    #[test]
    fn irq_arming_gates_needs_irq() {
        let mut ram = make_ram();
        let mut ring = ParavirtInputRing::new();
        ring.write_header_to_ram(&mut ram, TEST_GPA).unwrap();

        assert!(!ring.needs_irq(&ram, TEST_GPA));
        assert!(ring.push_key_event(&mut ram, TEST_GPA, 0x1E, true, false));
        assert!(ring.needs_irq(&ram, TEST_GPA));

        ring.set_irq_armed(&mut ram, TEST_GPA, false).unwrap();
        assert!(!ring.needs_irq(&ram, TEST_GPA));

        ring.set_irq_armed(&mut ram, TEST_GPA, true).unwrap();
        assert!(ring.needs_irq(&ram, TEST_GPA));

        let _ = guest_consume(&mut ram, TEST_GPA).unwrap();
        assert!(!ring.needs_irq(&ram, TEST_GPA));
    }

    #[test]
    fn burst_1000_events_1000hz_simulation() {
        let mut ram = make_ram();
        let mut ring = ParavirtInputRing::new();
        ring.write_header_to_ram(&mut ram, TEST_GPA).unwrap();

        let mut consumed = 0u32;
        for tick in 0..1000u32 {
            assert!(ring.push_mouse_event(
                &mut ram,
                TEST_GPA,
                (tick % 1920) as u16,
                (tick % 1080) as u16,
                (tick & 3) as u8,
                if tick % 100 == 0 { 1 } else { 0 },
            ));

            // Simulate guest draining in 10-event batches to stress queuing and wrap-around.
            if ring.pending_count(&ram, TEST_GPA) >= 10 || tick == 999 {
                while let Some(ev) = guest_consume(&mut ram, TEST_GPA) {
                    assert_eq!(ev.event_kind(), Some(InputEventKind::MouseAbs));
                    assert_eq!(ev.x, (consumed % 1920) as u16);
                    assert_eq!(ev.y, (consumed % 1080) as u16);
                    consumed += 1;
                }
            }
        }

        assert_eq!(consumed, 1000);
        assert_eq!(ring.pending_count(&ram, TEST_GPA), 0);
        assert_eq!(read_dropped(&ram, TEST_GPA), 0);
        assert_eq!(ring.dropped_local(), 0);
    }
}
