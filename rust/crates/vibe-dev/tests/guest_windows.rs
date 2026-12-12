//! Reads the window list out of the shipped Windows snapshots with vibe_dev::guest_windows and
//! checks it against what each desktop shows (src/dos/guestWindowSync.test.mjs checks the same
//! lists from the TypeScript side).

use std::io::Read;
use std::path::PathBuf;

use vibe_dev::guest_windows::{self, Era, Options, WindowInfo};

fn repo() -> PathBuf {
	PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn flat_ram(name: &str) -> Option<Vec<u8>> {
	let snap = repo().join(format!("public/vibedos-states/{name}.vds.br"));
	if !snap.exists() {
		eprintln!("skipping: {} missing", snap.display());
		return None;
	}
	let raw = std::fs::read(&snap).unwrap();
	let mut vds = Vec::new();
	brotli_decompressor::Decompressor::new(&raw[..], 1 << 16)
		.read_to_end(&mut vds)
		.unwrap();
	let parsed = vibe_dev::snapshot::parse(&vds).unwrap();
	let size = vibe_dev::snapshot::num(&parsed.meta["memory"], "ramSize") as usize;
	let mut flat = vec![0u8; size];
	for (idx, data) in &parsed.ram {
		let o = *idx as usize * vibe_dev::snapshot::PAGE;
		flat[o..o + data.len()].copy_from_slice(data);
	}
	Some(flat)
}

fn rect(w: &WindowInfo) -> [i32; 4] {
	[w.x, w.y, w.width, w.height]
}

#[test]
fn winxp_desktop() {
	let Some(mut ram) = flat_ram("winxp") else {
		return;
	};
	let known = guest_windows::detect(&ram, 800, 600, false).expect("known offsets");
	let cold = guest_windows::detect(&ram, 800, 600, true).expect("cold scan");
	assert_eq!(known, cold);
	assert_eq!(known.era, Era::Nt51);
	let top = guest_windows::enumerate(&ram, &known, Options::default()).unwrap();
	let vis: Vec<&str> = top.iter().filter(|w| w.visible && w.class_name != "tooltips_class32").map(|w| w.class_name.as_str()).collect();
	assert_eq!(vis, ["Shell_TrayWnd", "Progman"]);
	let progman = top.last().unwrap();
	assert_eq!(
		(progman.title.as_str(), rect(progman), progman.active),
		("Program Manager", [0, 0, 800, 600], true)
	);
	let tray = top.iter().find(|w| w.class_name == "Shell_TrayWnd").unwrap();
	assert_eq!(rect(tray), [-2, 572, 804, 30]);
	let all = guest_windows::enumerate(
		&ram,
		&known,
		Options {
			children: true,
			visible_only: false,
		},
	)
	.unwrap();
	let start = all.iter().find(|w| w.class_name == "Button" && w.title == "Start").unwrap();
	assert_eq!((rect(start), start.parent), ([2, 576, 52, 22], tray.hwnd));
	let pi = all.iter().position(|w| w.class_name == "Progman").unwrap();
	assert_eq!(all[pi + 1].class_name, "SHELLDLL_DefView");
	assert_eq!(
		(all[pi + 2].class_name.as_str(), all[pi + 2].title.as_str()),
		("SysListView32", "FolderView")
	);
	let queues = guest_windows::hide_cursor(&mut ram, &known).unwrap();
	assert!(queues >= 2, "queues {queues}");
}

#[test]
fn winnt4_logon() {
	let Some(ram) = flat_ram("winnt4") else {
		return;
	};
	let root = guest_windows::detect(&ram, 1024, 768, true).unwrap();
	assert_eq!(root.era, Era::Nt4);
	let top = guest_windows::enumerate(&ram, &root, Options::default()).unwrap();
	let logon = top.iter().find(|w| w.title == "Logon Information").unwrap();
	assert_eq!((logon.class_name.as_str(), rect(logon)), ("#32770", [319, 183, 386, 217]));
}

#[test]
fn win31_program_manager() {
	let Some(ram) = flat_ram("win31") else { return };
	for skip in [false, true] {
		let root = guest_windows::detect(&ram, 1024, 768, skip).unwrap();
		assert_eq!(root.era, Era::Win16);
		let all = guest_windows::enumerate(
			&ram,
			&root,
			Options {
				children: true,
				visible_only: false,
			},
		)
		.unwrap();
		let pm = all.iter().find(|w| w.class_name == "Progman").unwrap();
		assert_eq!((pm.title.as_str(), rect(pm)), ("Program Manager", [68, 48, 512, 336]));
		let groups: Vec<&str> = all.iter().filter(|w| w.class_name == "PMGroup").map(|w| w.title.as_str()).collect();
		assert_eq!(groups, ["Main", "Applications", "StartUp", "Games", "Accessories"]);
	}
}

#[test]
fn win9x_taskbar() {
	for (name, w, h) in [("win95", 1024, 768), ("win98", 640, 480), ("winme", 640, 480)] {
		let Some(ram) = flat_ram(name) else { continue };
		for skip in [false, true] {
			let root = guest_windows::detect(&ram, w, h, skip).unwrap_or_else(|| panic!("{name} skip={skip}"));
			assert_eq!(root.era, Era::Win9x);
			let top = guest_windows::enumerate(
				&ram,
				&root,
				Options {
					children: false,
					visible_only: true,
				},
			)
			.unwrap();
			let pm = top.last().unwrap();
			assert_eq!(
				(pm.class_name.as_str(), pm.title.as_str(), rect(pm)),
				("Progman", "Program Manager", [0, 0, w, h]),
				"{name}"
			);
			let tray = top.iter().find(|x| x.class_name == "Shell_TrayWnd").unwrap();
			assert_eq!(rect(tray), [-2, h - 28, w + 4, 30], "{name}");
			let all = guest_windows::enumerate(
				&ram,
				&root,
				Options {
					children: true,
					visible_only: false,
				},
			)
			.unwrap();
			let clock = all.iter().find(|x| x.class_name == "TrayClockWClass").unwrap();
			assert!(
				clock.title.ends_with(" PM") || clock.title.ends_with(" AM"),
				"{name} {}",
				clock.title
			);
		}
	}
}
