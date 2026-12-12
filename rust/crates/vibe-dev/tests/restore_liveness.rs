//! Live restore liveness tests across real OS snapshots (MS-DOS, Windows 3.1,
//! Windows 95, Windows NT 4.0, Windows XP) plus targeted regression tests for
//! halted timers, stuck BDA modifiers, stale LAPIC ISR, and pending IDE IRQs.

use std::io::Read;
use std::path::PathBuf;
use std::time::Duration;

use vibe_dev::clock::Instant;
use vibe_dev::display::Display;
use vibe_dev::machine::{Machine, MachineConfig};
use vibe_dev::snapshot;

fn repo() -> PathBuf {
	PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn load_vds(name: &str) -> Option<Vec<u8>> {
	let path = repo().join("public/vibedos-states").join(name);
	if !path.exists() {
		eprintln!("skipping {}: missing {}", name, path.display());
		return None;
	}
	let raw = std::fs::read(&path).unwrap();
	let mut vds = Vec::new();
	brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut vds).unwrap();
	Some(vds)
}

fn count_non_black_pixels(rgba: &[u32]) -> usize {
	rgba.iter().filter(|&&px| (px & 0x00FF_FFFF) != 0).count()
}

fn assert_snapshot_live(name: &str) {
	let Some(vds) = load_vds(name) else {
		return;
	};
	let mut m = Machine::restore(&vds, MachineConfig::default())
		.unwrap_or_else(|e| panic!("{name}: restore failed: {e}"));

	// 1. Display tile presentation must immediately publish dirty tiles after restore.
	let mut display = Display::new();
	let initial_tiles = display.present(&mut m);
	assert!(initial_tiles > 0, "{name}: Display::present returned 0 tiles after restore");

	// 2. Immediate RGBA render must produce a non-blank frame.
	let mut fb = Vec::new();
	let (w0, h0) = m.render(&mut fb);
	assert!(w0 >= 320 && h0 >= 200, "{name}: unexpected initial dimensions {w0}x{h0}");
	assert_eq!(fb.len(), (w0 * h0) as usize);
	let lit0 = count_non_black_pixels(&fb);
	assert!(lit0 > 100, "{name}: initial restored frame is blank ({lit0} non-black pixels in {w0}x{h0})");

	// 3. Run real-time frames and send keyboard + mouse events; guest must advance instructions
	//    and stay un-wedged (not powered off, not reset-looping).
	let mut total_frame_insns = 0u64;
	let mut rendered_non_blank_during_run = false;
	for round in 0..8 {
		if round == 2 {
			// Small relative mouse nudge with no buttons held
			m.mouse_move_rel(4.0, 3.0, 0);
		}
		if round == 4 {
			// Tap Shift make + break (harmless across DOS, Win3.1, Win95, NT4, XP)
			m.key(0x2A);
			m.key(0xAA);
		}
		let deadline = Instant::now() + Duration::from_millis(12);
		let st = m.run_frame(40_000, deadline);
		total_frame_insns += st.instructions;
		if round == 1 {
			let (wr, hr) = m.render(&mut fb);
			if wr >= 320 && hr >= 200 && count_non_black_pixels(&fb) > 100 {
				rendered_non_blank_during_run = true;
			}
		}
		std::thread::sleep(Duration::from_millis(4));
	}

	// Also run a virtual-time slice so halted real-mode guests with 55 ms PIT periods
	// always execute timer/input handlers even on fast hosts.
	let vt = m.run_instructions(100_000);
	let total = total_frame_insns + vt.instructions;
	assert!(total >= 10_000, "{name}: guest stalled after restore (only {total} instructions)");
	assert!(!m.board.hw.powered_off, "{name}: guest unexpectedly powered off after restore");
	assert!(!m.board.hw.reset_requested, "{name}: guest unexpectedly requested reset after restore");

	// 4. Post-execution RGBA frame must be valid and non-blank (or non-empty text screen
	//    if a diskless guest switched to a text-mode exception screen mid-test).
	let (w1, h1) = m.render(&mut fb);
	assert!(w1 >= 320 && h1 >= 200, "{name}: unexpected post-run dimensions {w1}x{h1}");
	let lit1 = count_non_black_pixels(&fb);
	let has_text = !m.board.hw.svga.is_enabled() && m.text_screen().trim().len() > 20;
	assert!(
		lit1 > 100 || (rendered_non_blank_during_run && has_text),
		"{name}: post-run frame went blank ({lit1} non-black pixels in {w1}x{h1})"
	);
}

#[test]
fn restore_liveness_msdos() {
	assert_snapshot_live("msdos.vds.br");
}

#[test]
fn restore_liveness_win31() {
	assert_snapshot_live("win31.vds.br");
}

#[test]
fn restore_liveness_win95() {
	assert_snapshot_live("win95.vds.br");
}

#[test]
fn restore_liveness_winnt4() {
	assert_snapshot_live("winnt4.vds.br");
}

#[test]
fn restore_liveness_winxp() {
	assert_snapshot_live("winxp.vds.br");
}

#[test]
fn restore_repairs_stuck_bda_modifiers_ring_lapic_isr_and_ide_irq() {
	let ram_size = 0x20_0000usize;
	let mut ram = vec![0u8; ram_size];
	// BDA keyboard ring: start=0x1E, end=0x3E, corrupted head=0x00, tail=0x99
	ram[0x0480..0x0482].copy_from_slice(&0x001Eu16.to_le_bytes());
	ram[0x0482..0x0484].copy_from_slice(&0x003Eu16.to_le_bytes());
	ram[0x041A..0x041C].copy_from_slice(&0x0000u16.to_le_bytes());
	ram[0x041C..0x041E].copy_from_slice(&0x0099u16.to_le_bytes());
	// Stuck Ctrl+Alt+Shift in 0x0417 (with Caps Lock 0x40 preserved) and 0x0418
	ram[0x0417] = 0x4F;
	ram[0x0418] = 0x07;

	let vram = vec![0u8; 16 << 20];
	let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
	let meta = serde_json::json!({
		"version": 1,
		"machine": { "cpuCount": 1, "guestTimeNs": 123_456_789u64 },
		"cpu": {
			"regs": [0, 0, 0, 0, 0x7C00u32, 0, 0, 0],
			"eip": 0x7C00u32,
			"eflags": 0x202u32,
			"mmu": { "cr0": 0x10, "cr2": 0, "cr3": 0, "cr4": 0 },
			"gdtr": { "base": 0, "limit": 0xFFFF },
			"idtr": { "base": 0, "limit": 0x3FF },
			"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
			"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
			"sregs": [0, 0, 0, 0, 0, 0],
			"segCache": [
				{ "base": 0, "limit": 0xFFFF, "access": 0x93, "is32": false, "granularity": 0 },
				{ "base": 0, "limit": 0xFFFF, "access": 0x9B, "is32": false, "granularity": 0 },
				{ "base": 0, "limit": 0xFFFF, "access": 0x93, "is32": false, "granularity": 0 },
				{ "base": 0, "limit": 0xFFFF, "access": 0x93, "is32": false, "granularity": 0 },
				{ "base": 0, "limit": 0xFFFF, "access": 0x93, "is32": false, "granularity": 0 },
				{ "base": 0, "limit": 0xFFFF, "access": 0x93, "is32": false, "granularity": 0 },
			],
			"dr": [0, 0, 0, 0, 0, 0, 0, 0],
			"msrs": [],
			"halted": true,
			"irqInhibit": false,
			"apicId": 0,
			"cpuCount": 1,
			"cycles": 1000,
			"cpl": 0,
		},
		"memory": { "ramSize": ram_size, "a20Enabled": true },
		"vga": {},
		"svga": { "lfbBase": 0xE000_0000u32, "mmioBase": 0xFEBF_1000u32 },
		"pci": { "configAddress": 0, "devices": [] },
		"bios": {},
		"ide": { "irqPending": true, "statusReg": 0x50, "transferDir": "none", "drives": [null, null] },
		"apic": { "svr": 0x1FF, "isr": [0, 0x0001_0000u32, 0, 0, 0, 0, 0, 0] },
	});
	let vds = snapshot::serialize(&meta, &ram, &vram, &planes).unwrap();
	let m = Machine::restore(&vds, MachineConfig::default()).unwrap();

	// Stuck modifiers cleared, Caps Lock preserved
	assert_eq!(m.board.hw.ram[0x0417], 0x40);
	assert_eq!(m.board.hw.ram[0x0418], 0x00);
	// Corrupted BDA keyboard ring reset to start
	assert_eq!(m.board.hw.r16(0x041A), 0x001E);
	assert_eq!(m.board.hw.r16(0x041C), 0x001E);
	// Stale LAPIC ISR cleared on idle BSP
	assert_eq!(m.board.hw.lapic.isr, [0; 8]);
	// Pending IDE IRQ 14 re-raised on slave PIC (bit 6 = 0x40)
	assert_ne!(m.board.hw.chip.pic[1].irr & 0x40, 0);
	// guestTimeNs preserved
	assert_eq!(m.board.hw.now_ns, 123_456_789);
}

#[test]
fn run_frame_advances_lapic_timer_beyond_10ms_while_halted() {
	let ram_size = 0x20_0000usize;
	let mut ram = vec![0u8; ram_size];
	// Real-mode loop at 0000:7C00: STI; HLT; JMP 7C00
	ram[0x7C00] = 0xFB;
	ram[0x7C01] = 0xF4;
	ram[0x7C02] = 0xEB;
	ram[0x7C03] = 0xFC;
	// IVT vector 0x40 -> 0000:7C10 (INC WORD [0x7C20]; IRET)
	ram[0x40 * 4..0x40 * 4 + 2].copy_from_slice(&0x7C10u16.to_le_bytes());
	ram[0x40 * 4 + 2..0x40 * 4 + 4].copy_from_slice(&0x0000u16.to_le_bytes());
	ram[0x7C10..0x7C15].copy_from_slice(&[0xFF, 0x06, 0x20, 0x7C, 0xCF]);

	let vram = vec![0u8; 16 << 20];
	let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
	// PIC completely masked; only LAPIC timer (deadline = 15 ms > 10 ms warp cap) can wake CPU.
	let meta = serde_json::json!({
		"version": 1,
		"cpu": {
			"regs": [0, 0, 0, 0, 0x7000u32, 0, 0, 0],
			"eip": 0x7C01u32,
			"eflags": 0x202u32,
			"mmu": { "cr0": 0x10, "cr2": 0, "cr3": 0, "cr4": 0 },
			"gdtr": { "base": 0, "limit": 0xFFFF },
			"idtr": { "base": 0, "limit": 0x3FF },
			"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
			"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
			"sregs": [0, 0, 0, 0, 0, 0],
			"segCache": [
				{ "base": 0, "limit": 0xFFFF, "access": 0x93, "is32": false, "granularity": 0 },
				{ "base": 0, "limit": 0xFFFF, "access": 0x9B, "is32": false, "granularity": 0 },
				{ "base": 0, "limit": 0xFFFF, "access": 0x93, "is32": false, "granularity": 0 },
				{ "base": 0, "limit": 0xFFFF, "access": 0x93, "is32": false, "granularity": 0 },
				{ "base": 0, "limit": 0xFFFF, "access": 0x93, "is32": false, "granularity": 0 },
				{ "base": 0, "limit": 0xFFFF, "access": 0x93, "is32": false, "granularity": 0 },
			],
			"dr": [0, 0, 0, 0, 0, 0, 0, 0],
			"msrs": [],
			"halted": true,
			"irqInhibit": false,
			"apicId": 0,
			"cpuCount": 1,
			"cycles": 1000,
			"cpl": 0,
		},
		"memory": {
			"ramSize": ram_size,
			"a20Enabled": true,
			"picMaster": { "imr": 0xFF, "irr": 0, "isr": 0 },
			"picSlave": { "imr": 0xFF, "irr": 0, "isr": 0 },
		},
		"vga": {},
		"svga": { "lfbBase": 0xE000_0000u32, "mmioBase": 0xFEBF_1000u32 },
		"pci": { "configAddress": 0, "devices": [] },
		"bios": {},
		"apic": {
			"svr": 0x1FF,
			"lvtTimer": 0x0002_0040u32,
			"timerDivideConfig": 0x0B,
			"timerInitialCount": 1_500_000u32,
			"timerCurrentCount": 1_500_000u32,
		},
	});
	let vds = snapshot::serialize(&meta, &ram, &vram, &planes).unwrap();
	let mut m = Machine::restore(&vds, MachineConfig::default()).unwrap();

	// Advance real time across 25 ms in browser-like frames; LAPIC timer (15 ms) must fire!
	for _ in 0..5 {
		std::thread::sleep(Duration::from_millis(6));
		let deadline = Instant::now() + Duration::from_millis(8);
		m.run_frame(50_000, deadline);
		if m.board.hw.r16(0x7C20) > 0 {
			break;
		}
	}
	assert!(
		m.board.hw.r16(0x7C20) > 0,
		"LAPIC timer (>10 ms) failed to wake halted CPU in run_frame: cur={} irr={:?} isr={:?} rip={:X} halted={}",
		m.board.hw.lapic.timer_current_count,
		m.board.hw.lapic.irr,
		m.board.hw.lapic.isr,
		m.cpu.rip,
		m.cpu.sys.halted
	);
}
