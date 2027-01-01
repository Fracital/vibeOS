//! Stress tests for mouse pipeline reliability across PS/2 AUX, USB HID Tablet,
//! COM1 Serial Mouse, and the Windows 3.1 snapshot.

use std::io::Read;
use std::path::PathBuf;

use vibe_dev::apic::IoApic;
use vibe_dev::device::{DevCtx, IrqSink, PhysMem};
use vibe_dev::machine::{Machine, MachineConfig};
use vibe_dev::memory::Chipset;
use vibe_dev::mouse::MouseTransport;
use vibe_dev::serial_mouse::SerialMouse;
use vibe_dev::usb_tablet::UsbTablet;

fn repo() -> PathBuf {
	PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn read_i16_le(ram: &[u8], off: usize) -> i16 {
	i16::from_le_bytes([ram[off], ram[off + 1]])
}

#[test]
fn ps2_aux_5000_moves_overflow_preserves_3byte_and_4byte_framing() {
	for device_id in [0u8, 3u8] {
		let pkt_len = if device_id == 3 { 4 } else { 3 };
		let mut chip = Chipset::new(16 << 20);
		chip.set_aux_state(true, true, Some(true));
		chip.set_aux_device_id(device_id);
		// Unmask IRQ1, IRQ2, IRQ12 on legacy 8259 PIC
		chip.out8(0x21, 0x00);
		chip.out8(0xA1, 0x00);

		// Enqueue initial packet and read 1 byte so an in-flight partial packet sits at the head.
		chip.push_mouse(10, -5, 1);
		let first_status = chip.in8(0x64);
		assert_eq!(first_status & 0x21, 0x21, "OBF + AUX set for initial packet");
		let b0 = chip.in8(0x60);
		assert_eq!(b0 & 0x08, 0x08, "sync bit 3 set on first byte");
		assert_eq!(b0 & 0x07, 1, "left button bit preserved");

		// Interleave keyboard scancodes and blast 5,000 rapid mouse moves + button edges.
		let mut kbd_sent = 0usize;
		for i in 0..5000i32 {
			if i % 500 == 0 {
				chip.push_scancode(0x1E); // 'A' make
				kbd_sent += 1;
			}
			let btn = ((i / 250) & 3) as u8;
			chip.push_mouse((i % 7) - 3, ((i + 2) % 7) - 3, btn);
			if device_id == 3 && i % 100 == 0 {
				assert!(chip.push_mouse_wheel(1, btn));
			}
		}
		// Final distinct click so we verify latest state reaches the guest.
		chip.push_mouse(4, -4, 0x05);

		// Drain the entire 8042 queue while checking keyboard bytes and packet alignment.
		let mut aux_bytes = Vec::new();
		let mut kbd_bytes = Vec::new();
		while chip.kbd_queue_len().0 > 0 {
			let st = chip.in8(0x64);
			assert_ne!(st & 0x01, 0, "OBF must be set while queue non-empty");
			let is_aux = (st & 0x20) != 0;
			let val = chip.in8(0x60);
			if is_aux {
				aux_bytes.push(val);
			} else {
				kbd_bytes.push(val);
			}
		}

		assert_eq!(kbd_bytes.len(), kbd_sent, "all interleaved keyboard scancodes preserved");
		assert!(kbd_bytes.iter().all(|&b| b == 0x1E));

		// First (pkt_len - 1) aux bytes complete the in-flight packet we already started reading.
		let rem = pkt_len - 1;
		assert!(aux_bytes.len() > rem, "queue must contain remaining bytes plus complete packets");
		assert_eq!(
			(aux_bytes.len() - rem) % pkt_len,
			0,
			"device_id={device_id}: remaining aux bytes must be exact multiple of {pkt_len}"
		);
		let full_packets = &aux_bytes[rem..];
		for (idx, chunk) in full_packets.chunks_exact(pkt_len).enumerate() {
			assert_eq!(
				chunk[0] & 0x08,
				0x08,
				"device_id={device_id} packet #{idx} lost PS/2 sync bit 3 (byte0=0x{:02X})",
				chunk[0]
			);
		}
		let last_pkt = &full_packets[full_packets.len() - pkt_len..];
		assert_eq!(last_pkt[0] & 0x07, 0x05, "final button state preserved after 5000+ moves");
	}
}

#[test]
fn ps2_aux_apic_mode_never_deadlocks_on_latched_pic_irr() {
	let mut chip = Chipset::new(16 << 20);
	chip.set_aux_state(true, true, Some(true));
	// APIC mode: legacy 8259 PICs are completely masked (0xFF/0xFF), so pic[1].irr is never acked.
	chip.out8(0x21, 0xFF);
	chip.out8(0xA1, 0xFF);

	chip.push_mouse(2, 2, 0);
	assert_ne!(chip.irq_out.raise & (1 << 12), 0, "initial IRQ12 raised");
	assert_ne!(chip.pic[1].irr & 0x10, 0, "legacy slave PIC IRR bit 4 stays latched in APIC mode");

	// Clear irq_out as if IOAPIC missed the first edge (e.g. masked during spinlock).
	chip.irq_out.raise = 0;

	// Subsequent mouse move MUST still raise IRQ12 even though pic[1].irr & 0x10 != 0.
	chip.push_mouse(3, -1, 1);
	assert_ne!(
		chip.irq_out.raise & (1 << 12),
		0,
		"APIC mode must re-raise IRQ12 on new packets even when legacy PIC IRR is latched"
	);

	// Watchdog tick_8042 must also re-arm IRQ12 if unread aux byte sits at head.
	chip.irq_out.raise = 0;
	chip.tick_8042();
	assert_ne!(
		chip.irq_out.raise & (1 << 12),
		0,
		"tick_8042 must re-arm IRQ12 in APIC mode while unread aux bytes remain"
	);
}

#[test]
fn usb_tablet_5000_moves_and_level_ioapic_remote_irr_never_wedge() {
	let mut ram = vec![0u8; 64 * 1024];
	let mut irq = IrqSink::default();
	let mut tablet = UsbTablet::default();
	let mut ioapic = IoApic::new(0);

	// Program IOAPIC GSI 10 as unmasked, LEVEL-triggered (bit 15 = 1), vector 0x5A.
	ioapic.write32(0x00, 0x10 + 10 * 2);
	ioapic.write32(0x10, (1 << 15) | 0x5A);

	// Set up UHCI frame list at 0x1000 pointing to a single QH at 0x2000 with an interrupt IN TD at 0x3000.
	let fr_base = 0x1000u32;
	let qh_addr = 0x2000u32;
	let td_addr = 0x3000u32;
	let buf_addr = 0x4000u32;
	for i in 0..1024u32 {
		let off = (fr_base + i * 4) as usize;
		ram[off..off + 4].copy_from_slice(&(qh_addr | 2).to_le_bytes()); // QH pointer
	}

	let arm_td = |ram: &mut [u8]| {
		// QH: horiz terminate (1), elem = td_addr
		ram[qh_addr as usize..qh_addr as usize + 4].copy_from_slice(&1u32.to_le_bytes());
		ram[qh_addr as usize + 4..qh_addr as usize + 8].copy_from_slice(&td_addr.to_le_bytes());
		// TD: link=1 (T), ctrl=ACTIVE|IOC, token=PID_IN|dev=1|ep=1|max_len=7 (6 bytes), buf=buf_addr
		let ctrl = 0x0080_0000u32 | 0x0100_0000u32;
		let token = 0x69u32 | (1u32 << 8) | (1u32 << 15) | (7u32 << 21);
		ram[td_addr as usize..td_addr as usize + 4].copy_from_slice(&1u32.to_le_bytes());
		ram[td_addr as usize + 4..td_addr as usize + 8].copy_from_slice(&ctrl.to_le_bytes());
		ram[td_addr as usize + 8..td_addr as usize + 12].copy_from_slice(&token.to_le_bytes());
		ram[td_addr as usize + 12..td_addr as usize + 16].copy_from_slice(&buf_addr.to_le_bytes());
	};

	tablet.import(&serde_json::json!({
		"usbCmd": 1,
		"usbSts": 0,
		"usbIntr": 4, // INTR_IOC
		"frBaseAdd": fr_base,
		"portSc1": 0x0085,
		"configuration": 1,
		"devAddress": 1,
	}));

	// Simulate the exact level-triggered IOAPIC deadlock scenario:
	// 1. Move #1 completes TD, raises IRQ10 -> IOAPIC delivers and sets remote_irr (bit 10).
	arm_td(&mut ram);
	{
		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
		tablet.set_absolute_position(&mut ctx, 100.0, 100.0, 800.0, 600.0, 0, 0.0);
	}
	assert!(!irq.events.is_empty());
	irq.events.clear();
	ioapic.raise_irq(10);
	ioapic.lower_irq(10);
	assert_eq!(ioapic.delivered.len(), 1);
	ioapic.delivered.clear();
	assert_ne!(ioapic.remote_irr & (1 << 10), 0, "remote_irr set while guest ISR runs");

	// 2. Guest clears USBSTS and re-arms TD, BEFORE writing LAPIC EOI.
	tablet.out16(&mut irq, tablet.io_base() + 0x02, 0x0001);
	irq.events.clear();
	arm_td(&mut ram);

	// 3. Move #2 arrives while remote_irr is STILL 1: TD completes, IOAPIC pulse is ignored, line lowers.
	{
		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
		tablet.set_absolute_position(&mut ctx, 200.0, 150.0, 800.0, 600.0, 1, 0.0);
	}
	ioapic.raise_irq(10);
	ioapic.lower_irq(10);
	assert!(ioapic.delivered.is_empty(), "blocked by remote_irr before EOI");
	irq.events.clear();

	// 4. Guest finishes ISR and writes LAPIC EOI (clears remote_irr).
	ioapic.handle_eoi(0x5A);
	assert_eq!(ioapic.remote_irr & (1 << 10), 0);

	// 5. Next 1ms process_frame MUST re-raise IRQ10 because USBSTS is still pending!
	{
		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
		tablet.process_frame(&mut ctx);
	}
	assert!(
		irq.events.iter().any(|e| matches!(
			e,
			vibe_dev::device::IrqEvent::Raise(10) | vibe_dev::device::IrqEvent::RaiseFrom(_, 10)
		)),
		"process_frame must re-assert IRQ10 while USBSTS is pending so level IOAPIC never deadlocks"
	);
	ioapic.raise_irq(10);
	ioapic.lower_irq(10);
	assert_eq!(ioapic.delivered.len(), 1, "IRQ10 delivered cleanly after EOI!");

	// 6. Blast 5,000 rapid moves + wheel + clicks and verify FIFO preserves the unconsumed
	// wheel notch at the head and the latest button/position at the tail.
	tablet.out16(&mut irq, tablet.io_base() + 0x02, 0x0001);
	{
		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
		tablet.set_absolute_position(&mut ctx, 300.0, 300.0, 800.0, 600.0, 0, -2.0);
		for i in 0..5000u32 {
			let x = (i % 800) as f64;
			let y = ((i * 3) % 600) as f64;
			let btn = (i % 4) as u8;
			tablet.set_absolute_position(&mut ctx, x, y, 800.0, 600.0, btn, 0.0);
		}
		tablet.set_absolute_position(&mut ctx, 777.0, 555.0, 800.0, 600.0, 1, 0.0);
	}
	let r = tablet.report_bytes();
	assert_eq!(r[5] as i8, -2, "unconsumed wheel notch preserved across rapid moves");
	arm_td(&mut ram);
	{
		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
		tablet.process_frame(&mut ctx);
	}
	assert_eq!(ram[buf_addr as usize + 5] as i8, -2);
	let mut last_delivered = [0u8; 6];
	last_delivered.copy_from_slice(&ram[buf_addr as usize..buf_addr as usize + 6]);
	for _ in 0..40 {
		if !tablet.is_report_pending() {
			break;
		}
		tablet.out16(&mut irq, tablet.io_base() + 0x02, 0x0001);
		arm_td(&mut ram);
		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
		tablet.process_frame(&mut ctx);
		last_delivered.copy_from_slice(&ram[buf_addr as usize..buf_addr as usize + 6]);
	}
	assert!(!tablet.is_report_pending(), "tablet report queue should drain completely");
	assert_eq!(last_delivered[0], 1, "latest button preserved at FIFO tail");
	assert_eq!(
		u16::from_le_bytes([last_delivered[1], last_delivered[2]]),
		vibe_dev::usb_tablet::scale_to_tablet_coord(777.0, 800.0) as u16
	);
	assert_eq!(
		u16::from_le_bytes([last_delivered[3], last_delivered[4]]),
		vibe_dev::usb_tablet::scale_to_tablet_coord(555.0, 600.0) as u16
	);
}

#[test]
fn serial_mouse_5000_moves_overflow_preserves_3byte_framing() {
	let mut ram = vec![0u8; 4096];
	let mut irq = IrqSink::default();
	let mut serial = SerialMouse::default();

	{
		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
		serial.out8(&mut ctx, 0x3F8 + 4, 0x0B); // DTR + RTS + OUT2
		serial.out8(&mut ctx, 0x3F8 + 1, 0x01); // IER RDA
		assert_eq!(serial.in8(&mut ctx, 0x3F8), 0x4D); // 'M'

		// Push one packet and read ONLY byte 0 so 2 bytes of the in-flight packet remain at front.
		serial.on_pointer_move(&mut ctx, 2.0, 1.0, 1, 2.0);
		let b0 = serial.in8(&mut ctx, 0x3F8);
		assert_ne!(b0 & 0x40, 0, "first byte has sync bit 6");

		// Blast 5,000 rapid moves + clicks overflowing MAX_RX_QUEUE (4095).
		for i in 0..5000i32 {
			serial.on_pointer_move(&mut ctx, ((i % 5) - 2) as f64, ((i % 3) - 1) as f64, (i & 3) as u8, 2.0);
		}
		serial.on_pointer_move(&mut ctx, 1.0, 1.0, 0x03, 2.0);

		// Drain all bytes: first 2 bytes complete the in-flight packet (bit 6 clear),
		// then every subsequent 3-byte chunk has bit 6 set on byte 0 and clear on bytes 1..2.
		let mut drained = Vec::new();
		while serial.has_pending_packet() {
			drained.push(serial.in8(&mut ctx, 0x3F8));
		}
		assert!(drained.len() > 2);
		assert_eq!(drained[0] & 0x40, 0, "in-flight byte 1 intact");
		assert_eq!(drained[1] & 0x40, 0, "in-flight byte 2 intact");
		let rest = &drained[2..];
		assert_eq!(rest.len() % 3, 0, "remaining serial RX bytes must be exact multiple of 3");
		for (idx, pkt) in rest.chunks_exact(3).enumerate() {
			assert_ne!(pkt[0] & 0x40, 0, "serial packet #{idx} byte0 missing sync bit 6");
			assert_eq!(pkt[1] & 0x40, 0, "serial packet #{idx} byte1 has unexpected bit 6");
			assert_eq!(pkt[2] & 0x40, 0, "serial packet #{idx} byte2 has unexpected bit 6");
		}
		let last = &rest[rest.len() - 3..];
		assert_eq!(last[0] & 0x30, 0x30, "final left+right buttons preserved");
	}
}

#[test]
fn win31_snapshot_mouse_routing_and_stress() {
	let snap = repo().join("public/vibedos-states/win31.vds.br");
	if !snap.exists() {
		eprintln!("skipping: {} missing", snap.display());
		return;
	}
	let raw = std::fs::read(&snap).unwrap();
	let mut vds = Vec::new();
	brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut vds).unwrap();
	let mut m = Machine::restore(&vds, MachineConfig::default()).unwrap();

	assert_eq!(
		m.mouse_transport(),
		MouseTransport::Ps2Aux,
		"win31.vds.br uses PS/2 AUX mouse driver"
	);

	// Known Win16 USER.EXE ptCursor offset in win31.vds.br (1024x768).
	const WIN31_PT_CURSOR: usize = 0x0004_5737;
	let start_x = read_i16_le(&m.board.hw.ram, WIN31_PT_CURSOR);
	let start_y = read_i16_le(&m.board.hw.ram, WIN31_PT_CURSOR + 2);
	assert!((0..=1024).contains(&start_x) && (0..=768).contains(&start_y));

	// Send relative moves and clicks and let Windows 3.1 process IRQ12.
	for step in 0..40 {
		let tr = m.mouse_move_rel(4.0, 2.0, if step == 20 { 1 } else { 0 });
		assert_eq!(tr, MouseTransport::Ps2Aux);
		m.run_instructions(200_000);
	}
	let moved_x = read_i16_le(&m.board.hw.ram, WIN31_PT_CURSOR);
	let moved_y = read_i16_le(&m.board.hw.ram, WIN31_PT_CURSOR + 2);
	assert!(
		moved_x != start_x || moved_y != start_y,
		"Windows 3.1 ptCursor did not move (stayed at {start_x}, {start_y})"
	);
	assert_eq!(
		m.board.hw.chip.kbd_queue_len().1,
		0,
		"Windows 3.1 must drain the PS/2 AUX queue cleanly with zero wedged bytes"
	);
}
