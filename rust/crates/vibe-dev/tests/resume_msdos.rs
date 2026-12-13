//! Resumes public/vibedos-states/msdos.vds.br with the MS-DOS 4.01 boot floppy, types
//! `dir` and checks the listing reaches the text screen: CPU (real mode, HLE traps,
//! interrupts), PIC, 8042, INT 09h/10h/13h/16h and VGA text memory working together.

use std::io::Read;
use std::path::PathBuf;

use vibe_dev::disk::{Disk, MemSource};
use vibe_dev::machine::{Machine, MachineConfig};

fn repo() -> PathBuf {
	PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

#[test]
fn msdos_dir() {
	let snap = repo().join("public/vibedos-states/msdos.vds.br");
	let img = repo().join("scripts/v86/images/msdos4.img");
	if !snap.exists() || !img.exists() {
		eprintln!("skipping: {} or {} missing", snap.display(), img.display());
		return;
	}
	let raw = std::fs::read(&snap).unwrap();
	let mut vds = Vec::new();
	brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut vds).unwrap();
	let disk = Disk::new(Box::new(MemSource(std::fs::read(&img).unwrap())), 0, false);
	let mut m = Machine::restore(&vds, MachineConfig { disks: vec![(0, disk)], ..Default::default() }).unwrap();
	m.run_instructions(1_000_000);
	for sc in [0x20u8, 0x17, 0x13, 0x1C] {
		m.key(sc);
		m.run_instructions(20_000);
		m.key(sc | 0x80);
		m.run_instructions(20_000);
	}
	m.run_instructions(30_000_000);
	let screen = m.text_screen();
	assert!(screen.contains("File(s)"), "no dir listing on screen:\n{}", screen);
	assert!(screen.contains("XCOPY    EXE"), "listing incomplete:\n{}", screen);
	assert!(m.unimplemented.is_empty(), "unimplemented: {:?}", m.unimplemented);
}

/// restore_with_ram over a flat image (the layout vibebox's snapshot cache writes) must give
/// the same machine as restore from the sparse pages, run for run.
#[test]
fn msdos_flat_ram_matches() {
	let snap = repo().join("public/vibedos-states/msdos.vds.br");
	if !snap.exists() {
		return;
	}
	let raw = std::fs::read(&snap).unwrap();
	let mut vds = Vec::new();
	brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut vds).unwrap();
	let parsed = vibe_dev::snapshot::parse(&vds).unwrap();
	let size = (vibe_dev::snapshot::num(&parsed.meta["memory"], "ramSize") as usize).max(0x11_0000);
	let mut flat = vec![0u8; size];
	for (idx, data) in &parsed.ram {
		let o = *idx as usize * vibe_dev::snapshot::PAGE;
		flat[o..o + data.len()].copy_from_slice(data);
	}
	let path = std::env::temp_dir().join(format!("vibe-dev-flat-{}.ram", std::process::id()));
	std::fs::write(&path, &flat).unwrap();
	let mut a = Machine::restore(&vds, MachineConfig::default()).unwrap();
	let mut b = Machine::restore_with_ram(&vds, vibe_dev::ram::RamBacking::MapPrivate(path.clone()), MachineConfig::default()).unwrap();
	a.run_instructions(2_000_000);
	b.run_instructions(2_000_000);
	assert_eq!(a.cpu.rip, b.cpu.rip);
	assert_eq!(a.cpu.gpr, b.cpu.gpr);
	assert!(a.board.hw.ram[..] == b.board.hw.ram[..], "guest RAM diverged");
	// guest writes stay in the private mapping
	assert_eq!(std::fs::read(&path).unwrap(), flat);
	std::fs::remove_file(&path).ok();
}
