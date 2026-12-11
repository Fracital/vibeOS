//! Times Machine::restore against Machine::restore_with_ram on a decoded snapshot and its
//! flat RAM image (as written by vibebox's snapshot cache):
//! `cargo run --release -p vibe-dev --example restore_timing -- <file.vds> <file.ram>`

use std::time::Instant;

use vibe_dev::machine::{Machine, MachineConfig};
use vibe_dev::ram::RamBacking;

fn main() {
	let a: Vec<String> = std::env::args().skip(1).collect();
	let vds = std::fs::read(&a[0]).expect("read .vds");
	for _ in 0..3 {
		let t = Instant::now();
		let mut m = Machine::restore(&vds, MachineConfig::default()).expect("restore");
		let t1 = t.elapsed();
		let mut px = Vec::new();
		m.render(&mut px);
		let t = Instant::now();
		let mut m2 = Machine::restore_with_ram(&vds, RamBacking::MapPrivate(a[1].clone().into()), MachineConfig::default()).expect("restore_with_ram");
		let t2 = t.elapsed();
		m2.render(&mut px);
		println!("restore {:.1} ms, restore_with_ram {:.1} ms", t1.as_secs_f64() * 1e3, t2.as_secs_f64() * 1e3);
	}
}
