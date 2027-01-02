//! vibebox: runs vibeDOS machines on two engines in one binary.
//!
//! ```text
//! vibebox list
//! vibebox run msdos --run 2000000 --type 'dir\r' --run 20000000 --png out.png
//! vibebox run --engine=legacy msdos --run 2000000 --type 'dir\r' --run 20000000 --png legacy.png
//! vibebox run --window winxp
//! vibebox run --diff msdos --frames 120
//! ```
//!
//! `--engine=rust` (the default) is vibe-dev on vibe-cpu. `--engine=legacy` is the TypeScript
//! engine of vibeBox (Legacy), src/dos, running in an embedded V8 isolate (legacy.rs).
//! `--engine=node` runs the same steps through node (legacy/run.mjs) for comparison.
//!
//! `run` takes a preset name from `list` or a snapshot path. Steps run in order: `--run N`
//! executes N instructions, `--ms N` runs N milliseconds of real time, `--frames N` runs N
//! frames of 1/60 s guest time and renders each, `--type TEXT` types keys (\r is Enter),
//! `--png PATH` writes the screen. Options are listed in USAGE.

mod chunkdisk;
mod completions;
mod daemon;
#[allow(dead_code)]
mod desktop_parity_suite;
mod devtools;
mod engine;
#[allow(unused_imports)]
use vibe_jit::fastmem;
mod hot_rust;
mod ipc;
mod knwp2_transport;
mod kvm_backend;
mod kvm_engine;
mod legacy;
mod mcp;
mod native;
mod native_win_engine;
#[allow(dead_code)]
mod native_win_fx;
#[allow(dead_code)]
mod net_backend;
#[allow(dead_code)]
mod parity_crawler;
mod pe_ncomp;
mod pe_rsrc_loader;
mod profile;
mod resnap;
mod seamless_host;
mod service;
mod snapcache;
#[allow(dead_code)]
mod system_dialogs_render;
mod theme;
#[allow(dead_code)]
mod tray_flyouts_render;
mod ui;
mod ui_capture;
mod update;
mod vbui;
mod vext;
mod win_cursors;
mod win_exact_metrics;
mod window;

use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::time::{Duration, Instant};

use engine::{Engine, RustEngine};
use vibe_dev::disk::{Disk, MemSource, SectorSource};
use vibe_dev::machine::{Machine, MachineConfig};

pub(crate) struct Preset {
	pub(crate) name: &'static str,
	pub(crate) label: &'static str,
	pub(crate) state: &'static str,
	/// BIOS drives and images the state was saved with, when the images are in the repository
	pub(crate) disks: &'static [(u8, &'static str)],
	/// streamed hard disk (edgeExtentUrl in src/dom/vibebox/model.ts), attached as drive 0x80
	pub(crate) vext: Option<&'static str>,
	pub(crate) cpus: u32,
	pub(crate) memory_mb: u32,
}

// the states shipped in public/vibedos-states or hosted on pages.eli.gift/vibedos/states;
// cpus follow src/dom/vibebox/model.ts and tinyPresets.ts
pub(crate) const PRESETS: &[Preset] = &[
	Preset { name: "msdos", label: "MS-DOS 4.0", state: "public/vibedos-states/msdos.vds.br", disks: &[(0, "scripts/v86/images/msdos4.img")], vext: None, cpus: 1, memory_mb: 16 },
	Preset { name: "msdos622", label: "MS-DOS 6.22", state: "public/vibedos-states/msdos622.vds.br", disks: &[], vext: Some("msdos"), cpus: 1, memory_mb: 16 },
	Preset { name: "freedos", label: "FreeDOS", state: "public/vibedos-states/freedos.vds.br", disks: &[(0, "scripts/v86/images/freedos722.img")], vext: None, cpus: 1, memory_mb: 16 },
	Preset { name: "freegem", label: "FreeGEM", state: "public/vibedos-states/freegem.vds.br", disks: &[], vext: Some("freegem"), cpus: 1, memory_mb: 32 },
	Preset { name: "drdos", label: "DR-DOS", state: "public/vibedos-states/drdos.vds.br", disks: &[], vext: Some("drdos9"), cpus: 1, memory_mb: 32 },
	Preset { name: "psychdos", label: "PsychDOS", state: "public/vibedos-states/psychdos.vds.br", disks: &[], vext: Some("psychdos"), cpus: 1, memory_mb: 128 },
	Preset { name: "cpm386", label: "CP/M-386", state: "public/vibedos-states/cpm386.vds.br", disks: &[], vext: Some("cpm386"), cpus: 1, memory_mb: 64 },
	Preset { name: "win101", label: "Windows 1.01", state: "public/vibedos-states/win101.vds.br", disks: &[(0, "scripts/v86/images/windows101.img"), (0x80, "public/vibedos-disks/win101-extras.img")], vext: None, cpus: 1, memory_mb: 16 },
	Preset { name: "win203", label: "Windows 2.03", state: "public/vibedos-states/win203.vds.br", disks: &[(0, "blank:1440"), (1, "blank:1440")], vext: Some("win2"), cpus: 1, memory_mb: 16 },
	Preset { name: "win30", label: "Windows 3.0", state: "public/vibedos-states/win30.vds.br", disks: &[(0, "blank:1440"), (1, "blank:1440")], vext: Some("win30"), cpus: 1, memory_mb: 32 },
	Preset { name: "win31", label: "Windows 3.1", state: "public/vibedos-states/win31.vds.br", disks: &[(0, "blank:1440"), (1, "blank:1440")], vext: Some("win31"), cpus: 1, memory_mb: 64 },
	// Windows 9x is strictly uniprocessor; route to 1 vCPU so KVM auto-select engages.
	Preset { name: "win95", label: "Windows 95", state: "public/vibedos-states/win95.vds.br", disks: &[], vext: Some("win95"), cpus: 1, memory_mb: 128 },
	Preset { name: "win98", label: "Windows 98", state: "public/vibedos-states/win98.vds.br", disks: &[], vext: Some("win98"), cpus: 1, memory_mb: 256 },
	Preset { name: "winme", label: "Windows Me", state: "public/vibedos-states/winme.vds.br", disks: &[], vext: Some("winme"), cpus: 1, memory_mb: 256 },
	Preset { name: "winnt31", label: "Windows NT 3.1", state: "public/vibedos-states/winnt31.vds.br", disks: &[], vext: Some("winnt31"), cpus: 1, memory_mb: 256 },
	// Single-CPU snapshot (UP HAL.DLL, AP[0] halted at reset vector, LAPIC SVR=0xFF); route to 1 vCPU for KVM auto-select.
	Preset { name: "winnt35", label: "Windows NT 3.51", state: "public/vibedos-states/winnt35.vds.br", disks: &[], vext: Some("winnt351"), cpus: 1, memory_mb: 256 },
	Preset { name: "winnt4", label: "Windows NT 4.0", state: "public/vibedos-states/winnt4.vds.br", disks: &[], vext: Some("winnt4"), cpus: 1, memory_mb: 256 },
	// Single-CPU snapshot (win2k-smp is the 4-vCPU preset); route to 1 vCPU for KVM auto-select.
	Preset { name: "win2k", label: "Windows 2000", state: "", disks: &[], vext: Some("win2k"), cpus: 1, memory_mb: 256 },
	Preset { name: "win2k-smp", label: "Windows 2000 SMP", state: "https://pages.eli.gift/vibedos/states/win2k-smp.vds.br", disks: &[], vext: Some("win2k-smp"), cpus: 4, memory_mb: 2048 },
	Preset { name: "winxp", label: "Windows XP", state: "public/vibedos-states/winxp.vds.br", disks: &[], vext: Some("winxp"), cpus: 2, memory_mb: 512 },
	Preset { name: "winxp-x64", label: "Windows XP x64", state: "https://pages.eli.gift/vibedos/states/winxp-x64.vds.br", disks: &[], vext: Some("winxp-x64"), cpus: 1, memory_mb: 1024 },
	Preset { name: "reactos", label: "ReactOS", state: "public/vibedos-states/reactos.vds.br", disks: &[], vext: Some("reactos"), cpus: 1, memory_mb: 512 },
	Preset { name: "tinyvista", label: "Windows Vista (TinyVista Rev02)", state: "https://pages.eli.gift/vibedos/states/tinyvista.vds.br", disks: &[], vext: Some("vista"), cpus: 1, memory_mb: 1024 },
	Preset { name: "tiny7", label: "Windows 7 (Tiny 7)", state: "https://pages.eli.gift/vibedos/states/tiny7.vds.br", disks: &[], vext: Some("https://pages.eli.gift/vibedos/catalogs/extents/win7.vext.br?v=20270101"), cpus: 1, memory_mb: 2047 },
	// tiny81.vds.br is not yet staged (HTTP 404); cold boot hangs after win81-base-022 on cpus=1
	// (74 packs, 97.3 insns/run spin) and passes into session init on cpus=2 (118 packs, 0 failed).
	// tiny10.vds.br is not yet staged (HTTP 404); cold boot hangs at loaded_packs=104 on cpus=1
	// (119.9B insns / 360s, identical frame) and passes into win32k/ring-3 on cpus=4 (238 packs, 0 failed).
	// tiny11 targets 4-CPU logical destination (0x0f) and hangs on 1-vCPU KVM, so keep cpus=4.
	Preset { name: "tiny81", label: "Windows 8.1 (Tiny 8.1)", state: "https://pages.eli.gift/vibedos/states/tiny81.vds.br", disks: &[], vext: Some("https://pages.eli.gift/vibedos/catalogs/extents/win81.vext.br?v=20270101"), cpus: 2, memory_mb: 2047 },
	Preset { name: "tiny10", label: "Windows 10 (Tiny 10)", state: "https://pages.eli.gift/vibedos/states/tiny10.vds.br", disks: &[], vext: Some("https://pages.eli.gift/vibedos/catalogs/extents/win10.vext.br?v=20270101"), cpus: 4, memory_mb: 2047 },
	Preset { name: "tiny11", label: "Windows 11 (Tiny 11)", state: "https://pages.eli.gift/vibedos/states/tiny11.vds.br", disks: &[], vext: Some("https://pages.eli.gift/vibedos/catalogs/extents/win11.vext.br?v=20270101"), cpus: 4, memory_mb: 2047 },
	Preset { name: "dos330", label: "MS-DOS 3.30", state: "", disks: &[], vext: None, cpus: 1, memory_mb: 16 },
	Preset { name: "dos60", label: "MS-DOS 6.00", state: "", disks: &[], vext: None, cpus: 1, memory_mb: 32 },
	Preset { name: "wince100", label: "Windows CE 1.0", state: "", disks: &[], vext: None, cpus: 1, memory_mb: 64 },
	Preset { name: "wince200", label: "Windows CE 2.0", state: "public/vibedos-states/wince200.vds.br", disks: &[], vext: None, cpus: 1, memory_mb: 64 },
	Preset { name: "wince211", label: "Windows CE 2.11", state: "public/vibedos-states/wince211.vds.br", disks: &[], vext: None, cpus: 1, memory_mb: 128 },
	Preset { name: "wince3", label: "Windows CE 3.0", state: "public/vibedos-states/wince3.vds.br", disks: &[], vext: None, cpus: 1, memory_mb: 64 },
	Preset { name: "wince420", label: "Windows CE 4.20", state: "public/vibedos-states/wince420.vds.br", disks: &[], vext: None, cpus: 1, memory_mb: 64 },
	Preset { name: "wince500", label: "Windows CE 5.00", state: "public/vibedos-states/wince500.vds.br", disks: &[], vext: None, cpus: 1, memory_mb: 128 },
	Preset { name: "wince600", label: "Windows CE 6.00", state: "public/vibedos-states/wince600.vds.br", disks: &[], vext: None, cpus: 1, memory_mb: 128 },
	Preset { name: "wince700", label: "Windows Embedded Compact 7", state: "public/vibedos-states/wince700.vds.br", disks: &[], vext: None, cpus: 1, memory_mb: 256 },
	Preset { name: "wince800", label: "Windows Embedded Compact 2013", state: "public/vibedos-states/wince800.vds.br", disks: &[], vext: None, cpus: 1, memory_mb: 256 },
	Preset { name: "elks", label: "ELKS", state: "public/vibedos-states/elks.vds.br", disks: &[], vext: Some("elks-hd32-fat"), cpus: 1, memory_mb: 32 },
	Preset { name: "openbsd", label: "OpenBSD", state: "public/vibedos-states/openbsd.vds.br", disks: &[], vext: Some("openbsd"), cpus: 1, memory_mb: 512 },
	Preset { name: "basiclinux", label: "BasicLinux 3.5", state: "public/vibedos-states/basiclinux.vds.br", disks: &[], vext: Some("bl3-5"), cpus: 1, memory_mb: 128 },
	Preset { name: "tinycore", label: "Tiny Core Linux", state: "public/vibedos-states/tinycore.vds.br", disks: &[], vext: None, cpus: 1, memory_mb: 512 },
	Preset { name: "netbsd", label: "NetBSD", state: "public/vibedos-states/netbsd.vds.br", disks: &[], vext: Some("netbsd"), cpus: 1, memory_mb: 512 },
	Preset { name: "kolibri", label: "KolibriOS", state: "public/vibedos-states/kolibri.vds.br", disks: &[(0, "scripts/v86/images/kolibri.img")], vext: None, cpus: 1, memory_mb: 256 },
];

const VEXT_CATALOG_BASE: &str = "https://vibedos-catalog.pages.dev/vibedos/catalogs/extents";
const VEXT_EDGE_BASE: &str = "https://pages.eli.gift/vibedos/catalogs/extents";
const VEXT_CACHE_VERSION: &str = "20261229";
const VEXT_EDGE_CACHE_VERSION: &str = "20270101";

// Mirrors PAGES_ELI_GIFT_EXTENTS in src/dom/vibebox/model.ts.
fn is_edge_vext_spec(spec: &str) -> bool {
	matches!(
		spec,
		"win2"
			| "win30"
			| "win31"
			| "win95"
			| "win98"
			| "winme"
			| "winnt31"
			| "winnt351"
			| "winnt4"
			| "winxp"
			| "winxp-x64"
			| "vista"
			| "win2k"
			| "win2k-smp"
			| "win7"
			| "win81"
			| "win10"
			| "win11"
			| "reactos"
			| "msdos"
			| "drdos9"
			| "pc86dos"
			| "cpm386"
			| "bl3-5"
			| "elks-hd32-fat"
			| "openbsd"
			| "freebsd"
			| "netbsd"
	)
}

fn expand_vext_spec(spec: &str) -> String {
	if spec == "none"
		|| spec.starts_with("http://")
		|| spec.starts_with("https://")
		|| spec.contains('/')
		|| spec.contains('\\')
		|| spec.ends_with(".vext")
		|| spec.ends_with(".vext.br")
	{
		spec.to_string()
	} else if is_edge_vext_spec(spec) {
		format!("{VEXT_EDGE_BASE}/{spec}.vext.br?v={VEXT_EDGE_CACHE_VERSION}")
	} else {
		format!("{VEXT_CATALOG_BASE}/{spec}.vext.br?v={VEXT_CACHE_VERSION}")
	}
}

fn strip_url_query(s: &str) -> &str {
	s.split_once('?').map_or(s, |(base, _)| base)
}

fn snapshot_slug(snapshot: &str) -> &str {
	let base = strip_url_query(snapshot);
	let file = base.rsplit(['/', '\\']).next().unwrap_or(base);
	let stem = file.strip_suffix(".br").unwrap_or(file);
	let stem = stem.strip_suffix(".zst").unwrap_or(stem);
	let stem = stem.strip_suffix(".gz").unwrap_or(stem);
	stem.strip_suffix(".vds").unwrap_or(stem)
}

fn aot_guest_key_for_opts(o: &RunOpts) -> String {
	let matched_preset = PRESETS.iter().find(|p| {
		if p.state.is_empty() {
			p.label == o.title
		} else {
			o.snapshot == p.state
				|| o.snapshot.ends_with(&format!("/{}", p.state))
				|| (o.title == p.label && o.snapshot.ends_with(p.state))
		}
	}).or_else(|| {
		// When resuming a local checkpoint `.vds`, match by unique preset `vext` so the
		// guest reuses its existing AOT cache instead of creating duplicate `snap:*` dirs.
		if !o.disks.is_empty() {
			return None;
		}
		let vext = strip_url_query(o.vext.as_deref()?);
		let mut hits = PRESETS.iter().filter(|p| {
			// Expand short preset vext names (such as "win2k") before matching expanded RunOpts.vext.
			p.vext.is_some_and(|pv| strip_url_query(&expand_vext_spec(pv)) == vext)
		});
		let first = hits.next()?;
		hits.next().is_none().then_some(first)
	});
	let mut parts: Vec<String> = Vec::with_capacity(3 + o.disks.len());
	let slug = if let Some(p) = matched_preset {
		parts.push(format!("preset:{}", p.name));
		p.name.to_string()
	} else if !o.snapshot.is_empty() {
		let snap = strip_url_query(&o.snapshot);
		parts.push(format!("snap:{snap}"));
		snapshot_slug(snap).to_string()
	} else {
		parts.push(format!("cold:{}", o.title));
		if let Some((_, first_disk)) = o.disks.first() {
			snapshot_slug(first_disk).to_string()
		} else {
			o.title.clone()
		}
	};
	if let Some(vext) = o.vext.as_deref() {
		parts.push(format!("vext:{}", strip_url_query(vext)));
	}
	let mut disks: Vec<(u8, String)> = o
		.disks
		.iter()
		.map(|(d, p)| (*d, strip_url_query(p).to_string()))
		.collect();
	disks.sort();
	for (d, p) in disks {
		parts.push(format!("disk:{d}={p}"));
	}
	let part_refs: Vec<&str> = parts.iter().map(String::as_str).collect();
	vibe_jit::aot::guest_key(&slug, &part_refs)
}

fn aot_dir_for_opts(o: &RunOpts, base: Option<PathBuf>) -> Option<PathBuf> {
	let base = base?;
	Some(vibe_jit::aot::guest_subdir(&base, &aot_guest_key_for_opts(o)))
}

fn is_low_vram_preset(title: &str, snapshot: &str) -> bool {
	let t = title.to_ascii_lowercase();
	let s = snapshot.to_ascii_lowercase();
	let keys = [
		"ms-dos", "msdos", "freedos", "dr-dos", "drdos", "cp/m", "cpm386",
		"freegem", "psychdos", "dos330", "dos60",
		"windows 1.01", "win101", "windows 2.03", "win203", "windows 3.0", "win30",
		"windows ce", "wince", "embedded compact",
		"elks", "basiclinux", "kolibri",
	];
	keys.iter().any(|k| t.contains(k) || s.contains(k))
}

const USAGE: &str = "usage:
  vibebox [gui [PRESET]]   open vibeBox: the browser vibeBox's manager, VM windows, settings and
                           wizard on the vibeNative runtime (PRESET: select and start it)
  vibebox desktop [opts]   open the full native vibeOS desktop (windowed by default; pass
                           --size WxH, --ms N, --png PATH, --click X,Y, --headless)
  vibebox list
  vibebox run [options] <preset|snapshot.vds[.br]> [steps]
  vibebox hmr <preset> [--window] [--engine=rust|legacy] [--wasm]
                           shorthand for `vibebox run --hot` plus optional live WASM watcher
  vibebox test [target]    run repo test suites (all, rust, win, kernel, jit, dev, hot, ts, ui, replays)
  vibebox replay [verify|list|generate]
                           verify, list, or regenerate Windows edition boot/interactive replays
  vibebox watch [--wasm]   watch rust/crates/ and rebuild vibe-hot.wasm / vibe-core.wasm on save
  vibebox capture-ui <preset> [--out DIR]
                           capture real Windows UI draw calls and interactive state patches
  vibebox resnap <preset|all> [--ms N] [--dismiss-balloons] [--out-dir DIR] [--dry-run] [--verify]
                           warm, settle, and re-take updated .vds.br snapshots on the Rust engine
  vibebox daemon [--socket PATH]
                           run the headless multi-VM daemon over local IPC
  vibebox mcp [--socket PATH]
                           run the MCP JSON-RPC 2.0 stdio server backed by vibebox daemon
  vibebox service <install|uninstall|status|start|stop>
                           manage userspace autostart for vibebox daemon
  vibebox update [--check] [--force] [--no-service] [--no-desktop] [--clear-cache]
                           update vibebox, vibedos, vibeos, icons, and desktop shortcuts
  vibebox completions <bash|zsh|fish|--install>
                           print or install shell tab completions for vibebox, vibedos, vibeos
  vibebox aot-compile [options] <preset|snapshot> [steps]   compile every block the steps
                           touch into the AOT cache (default steps: --run 20000000)

the rust engine runs guest code compiled by vibe-jit (background compile threads, AOT cache
in $VIBEBOX_CACHE/aot or ~/.cache/vibebox/aot); the interpreter runs what vibe-jit does not compile

engines:
  --engine=rust            vibe-dev on vibe-cpu (default)
  --engine=kvm             Linux /dev/kvm hardware-accelerated silicon backend (reuses vibe-dev devices)
  --engine=native          100% Rust zero-emulation Windows engine (vibe-win + vibe-kernel, 0% MS EXE)
  --engine=legacy          the TypeScript vibeDOS engine (src/dos) in embedded V8 (--legacy is short)
  --engine=node            the TypeScript engine through node, for comparison

options:
  --window                 open a GTK4 window: framebuffer, keyboard and mouse, perf overlay (F12)
  --profile-view           with --window: open with the VirtualBox-styled Profile Viewer visible
  --html-ui                with --window: draw the VM window chrome (menus, LED status bar) with
                           vibe-html from the browser vibeBox's CSS (tooling/vibebox-ui-capture.mjs)
  --seconds N              close the window after N seconds (with --window-screenshot PATH: save it first)
  --cpus auto|host|N       CPU count (auto/host = host OS CPU pool, or 1..64; presets set default)
  --ram MB                 guest RAM in MB (up to 65536 MB sparse on-demand; alias --memory)
  --vram MB                SVGA VRAM in MB (up to 8192 MB sparse on-demand)
  --unrestricted           ignore artificial CPU/RAM/VRAM caps (default on native)
  --usb-audio              bind UAC1 USB audio to UHCI port 2 (disables USB keyboard, uses PS/2 i8042)
  --disk N=img             attach an image as BIOS drive N (0 floppy, 0x80 hard disk);
                           N=chunks:OS[:BYTES] uses the chunk cache in /tmp/vibedos-cache/OS
  --sync-drive WxH         synthesize a VIBESYNC FAT12 floppy image (320..3840 x 200..2160) on drive 0
  --sync-exe PATH          optional VBSYNC.EXE path for --sync-drive (default: ephemeral vibe_desktop_sync.exe)
  --vext PATH|URL|none     streamed hard disk extent map for drive 0x80 (presets set it)
  --breakpoint 0xADDR      pause when ip reaches ADDR, print state, then continue/rewind/save
  --trace-dll NAME         log every guest kernel HRT call whose DLL or function matches NAME (legacy)
  --diff                   run the rust and legacy engines in lockstep, report CPU and frame divergence
  --screenshot-diff DIR    compare each --png against DIR/<same name> and print the diff percentage
  --hot                    hot reload: rebuild Rust crates and re-exec live (rust), or rebuild src/dos into V8 (legacy)
  --restore-hot PATH       resume from a temporary live VDS1 snapshot created by --hot and remove it
  --rewind                 checkpoint every 5 s (changed 4 KiB pages only); rewinds on a crash
  --perf                   print FPS, MIPS, frame time and RSS once a second
  --interp                 interpreter only, no vibe-jit (--no-jit), for differential runs

steps (run in order):
  --run N  --ms N  --frames N  --type TEXT  --key CHORD  --mouse DX,DY,B  --abs X,Y,B  --resize WxH  --png PATH  --save PATH";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum EngineKind {
	Rust,
	Kvm,
	Native,
	Legacy,
	Node,
}

/// Everything `run` parsed from the command line.
#[derive(Clone)]
pub struct RunOpts {
	pub title: String,
	pub window_screenshot: Option<String>,
	pub window_seconds: Option<f64>,
	pub html_ui: bool,
	pub engine: EngineKind,
	pub engine_explicit: bool,
	pub snapshot: String,
	pub cold: bool,
	pub memory_mb: u32,
	pub memory_explicit: bool,
	pub vram_mb: u32,
	pub vram_explicit: bool,
	pub cpus: u32,
	pub cpus_explicit: bool,
	pub unrestricted: bool,
	pub usb_audio: bool,
	pub disks: Vec<(u8, String)>,
	pub sync_drive: Option<(u32, u32)>,
	pub sync_exe: Option<PathBuf>,
	pub vext: Option<String>,
	pub window: bool,
	pub profile_view: bool,
	pub breakpoints: Vec<u64>,
	pub trace_dll: Vec<String>,
	pub diff: bool,
	pub screenshot_diff: Option<PathBuf>,
	pub hot: bool,
	pub restore_hot: Option<PathBuf>,
	pub raw_args: Vec<String>,
	pub rewind: bool,
	pub perf: bool,
	pub jit: bool,
	pub aot_compile: bool,
	pub steps: Vec<(String, String)>,
}

pub fn repo_root() -> PathBuf {
	if let Some(p) = std::env::var_os("VIBEOS_ROOT") {
		return PathBuf::from(p);
	}
	if let Ok(mut cur) = std::env::current_dir() {
		loop {
			if cur.join("public/vibedos-states").is_dir() {
				return cur;
			}
			if !cur.pop() {
				break;
			}
		}
	}
	Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

/// Set 1 make codes for the characters `--type` knows, and whether Shift is needed.
pub fn scancode(c: char) -> Option<(u8, bool)> {
	const ROW: &[(char, u8)] = &[
		('1', 0x02), ('2', 0x03), ('3', 0x04), ('4', 0x05), ('5', 0x06), ('6', 0x07), ('7', 0x08), ('8', 0x09), ('9', 0x0A), ('0', 0x0B),
		('-', 0x0C), ('=', 0x0D), ('q', 0x10), ('w', 0x11), ('e', 0x12), ('r', 0x13), ('t', 0x14), ('y', 0x15), ('u', 0x16), ('i', 0x17),
		('o', 0x18), ('p', 0x19), ('[', 0x1A), (']', 0x1B), ('a', 0x1E), ('s', 0x1F), ('d', 0x20), ('f', 0x21), ('g', 0x22), ('h', 0x23),
		('j', 0x24), ('k', 0x25), ('l', 0x26), (';', 0x27), ('\'', 0x28), ('`', 0x29), ('\\', 0x2B), ('z', 0x2C), ('x', 0x2D), ('c', 0x2E),
		('v', 0x2F), ('b', 0x30), ('n', 0x31), ('m', 0x32), (',', 0x33), ('.', 0x34), ('/', 0x35), (' ', 0x39), ('\r', 0x1C), ('\t', 0x0F),
	];
	const SHIFTED: &[(char, char)] = &[('!', '1'), ('@', '2'), ('#', '3'), ('$', '4'), ('%', '5'), ('^', '6'), ('&', '7'), ('*', '8'), ('(', '9'), (')', '0'), ('_', '-'), ('+', '='), (':', ';'), ('"', '\''), ('<', ','), ('>', '.'), ('?', '/'), ('|', '\\'), ('~', '`'), ('{', '['), ('}', ']')];
	if c.is_ascii_uppercase() {
		return scancode(c.to_ascii_lowercase()).map(|(s, _)| (s, true));
	}
	if let Some((_, base)) = SHIFTED.iter().find(|(s, _)| *s == c) {
		return scancode(*base).map(|(s, _)| (s, true));
	}
	ROW.iter().find(|(ch, _)| *ch == c).map(|(_, s)| (*s, false))
}

pub fn type_text(e: &mut dyn Engine, text: &str) {
	let pace_ms = std::env::var("VIBEBOX_TYPE_MS")
		.ok()
		.and_then(|v| v.parse::<u64>().ok())
		.map(|v| v.clamp(1, 200))
		.unwrap_or(20);
	let pace = |eng: &mut dyn Engine| {
		eng.run_until(Instant::now() + Duration::from_millis(pace_ms));
	};
	for c in text.chars() {
		let Some((sc, shift)) = scancode(c) else { continue };
		if shift {
			e.key(0x2A);
			pace(e);
		}
		e.key(sc);
		pace(e);
		e.key(sc | 0x80);
		pace(e);
		if shift {
			e.key(0xAA);
			pace(e);
		}
	}
}

fn named_key_scancode(name: &str) -> Option<(u8, bool)> {
	Some(match name.to_ascii_lowercase().as_str() {
		"esc" | "escape" => (0x01, false),
		"enter" | "return" => (0x1C, false),
		"tab" => (0x0F, false),
		"space" => (0x39, false),
		"backspace" | "bksp" => (0x0E, false),
		"ctrl" | "control" | "lctrl" => (0x1D, false),
		"shift" | "lshift" => (0x2A, false),
		"rshift" => (0x36, false),
		"alt" | "lalt" => (0x38, false),
		"win" | "lwin" | "super" | "meta" => (0x5B, true),
		"delete" | "del" => (0x53, true),
		"insert" | "ins" => (0x52, true),
		"home" => (0x47, true),
		"end" => (0x4F, true),
		"pgup" | "pageup" => (0x49, true),
		"pgdn" | "pagedown" => (0x51, true),
		"up" => (0x48, true),
		"down" => (0x50, true),
		"left" => (0x4B, true),
		"right" => (0x4D, true),
		"f1" => (0x3B, false),
		"f2" => (0x3C, false),
		"f3" => (0x3D, false),
		"f4" => (0x3E, false),
		"f5" => (0x3F, false),
		"f6" => (0x40, false),
		"f7" => (0x41, false),
		"f8" => (0x42, false),
		"f9" => (0x43, false),
		"f10" => (0x44, false),
		"f11" => (0x57, false),
		"f12" => (0x58, false),
		_ => return None,
	})
}

pub fn parse_key_chord(spec: &str) -> Result<(Vec<(u8, bool)>, (u8, bool, bool)), String> {
	let parts: Vec<&str> = spec.split('+').map(str::trim).filter(|s| !s.is_empty()).collect();
	if parts.is_empty() {
		return Err(format!("--key {spec}: empty key spec"));
	}
	let (mod_parts, key_part) = parts.split_at(parts.len() - 1);
	let mut mods = Vec::with_capacity(mod_parts.len());
	for &m in mod_parts {
		let sc = match m.to_ascii_lowercase().as_str() {
			"ctrl" | "control" | "lctrl" => (0x1D, false),
			"shift" | "lshift" => (0x2A, false),
			"alt" | "lalt" => (0x38, false),
			"win" | "lwin" | "super" | "meta" => (0x5B, true),
			_ => return Err(format!("--key {spec}: unknown modifier {m}")),
		};
		mods.push(sc);
	}
	let raw_key = key_part[0];
	let main = if let Some((sc, ext)) = named_key_scancode(raw_key) {
		(sc, ext, false)
	} else {
		let mut chars = raw_key.chars();
		let Some(ch) = chars.next() else {
			return Err(format!("--key {spec}: missing key"));
		};
		if chars.next().is_some() {
			return Err(format!("--key {spec}: unknown key {raw_key}"));
		}
		let normalized = if !mods.is_empty() && ch.is_ascii_alphabetic() { ch.to_ascii_lowercase() } else { ch };
		let Some((sc, shift)) = scancode(normalized) else {
			return Err(format!("--key {spec}: unsupported key {raw_key}"));
		};
		(sc, false, shift && !mods.iter().any(|&(m, _)| m == 0x2A || m == 0x36))
	};
	Ok((mods, main))
}

pub fn send_key_chord(e: &mut dyn Engine, spec: &str) -> Result<(), String> {
	let (mods, (sc, ext, implicit_shift)) = parse_key_chord(spec)?;
	let emit = |eng: &mut dyn Engine, code: u8, extended: bool, ms: u64| {
		if extended {
			eng.key(0xE0);
		}
		eng.key(code);
		eng.run_until(Instant::now() + Duration::from_millis(ms));
	};
	// Give Windows NT 6.x message queues time to latch modifier keys (e.g. Win+R) under load.
	for &(m_sc, m_ext) in &mods {
		emit(e, m_sc, m_ext, 80);
	}
	if implicit_shift {
		emit(e, 0x2A, false, 30);
	}
	emit(e, sc, ext, 120);
	emit(e, sc | 0x80, ext, 30);
	if implicit_shift {
		emit(e, 0xAA, false, 30);
	}
	for &(m_sc, m_ext) in mods.iter().rev() {
		emit(e, m_sc | 0x80, m_ext, 30);
	}
	Ok(())
}

pub fn write_png(path: &str, w: u32, h: u32, px: &[u32]) -> Result<(), String> {
	let f = std::fs::File::create(path).map_err(|e| format!("{path}: {e}"))?;
	let mut enc = png::Encoder::new(std::io::BufWriter::new(f), w, h);
	enc.set_color(png::ColorType::Rgba);
	enc.set_depth(png::BitDepth::Eight);
	enc.set_compression(png::Compression::Fast);
	enc.set_filter(png::FilterType::NoFilter);
	let mut wr = enc.write_header().map_err(|e| e.to_string())?;
	let mut bytes = vec![0u8; px.len() * 4];
	for (dst, &p) in bytes.chunks_exact_mut(4).zip(px.iter()) {
		dst.copy_from_slice(&(p | 0xFF00_0000).to_le_bytes());
	}
	wr.write_image_data(&bytes).map_err(|e| e.to_string())
}

fn parse_drive(d: &str) -> Result<u8, String> {
	match d.strip_prefix("0x") {
		Some(h) => u8::from_str_radix(h, 16),
		None => d.parse(),
	}
	.map_err(|_| format!("bad drive number {d}"))
}

fn parse_sync_drive(spec: &str) -> Result<(u32, u32), String> {
	let (ws, hs) = spec
		.split_once('x')
		.or_else(|| spec.split_once('X'))
		.ok_or_else(|| format!("--sync-drive needs WxH, got {spec}"))?;
	let w: u32 = ws.parse().map_err(|_| format!("--sync-drive bad width {ws}"))?;
	let h: u32 = hs.parse().map_err(|_| format!("--sync-drive bad height {hs}"))?;
	if !(320..=3840).contains(&w) || !(200..=2160).contains(&h) {
		return Err(format!(
			"--sync-drive {w}x{h} out of range (expected 320..=3840 x 200..=2160)"
		));
	}
	Ok((w, h))
}

const DEFAULT_SYNC_EXE_PATH: &str = "/home/dev/.cache/vibebox/ephemeral/vibe_desktop_sync.exe";
const SYNC_DRIVE_DIR: &str = "/home/dev/.cache/vibebox/ephemeral";

struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
	fn drop(&mut self) {
		let _ = std::fs::remove_file(&self.0);
	}
}

fn synthesize_sync_drive_image(
	width: u32,
	height: u32,
	exe_override: Option<&Path>,
	out_path: &Path,
) -> Result<(usize, bool), String> {
	let exe_bytes = match exe_override {
		Some(p) => Some(std::fs::read(p).map_err(|e| format!("--sync-exe {}: {e}", p.display()))?),
		None => {
			let p = Path::new(DEFAULT_SYNC_EXE_PATH);
			if p.is_file() {
				Some(std::fs::read(p).map_err(|e| format!("read {}: {e}", p.display()))?)
			} else {
				None
			}
		}
	};
	let cfg = vibe_dev::vibe_sync_drive::VibeSyncConfig {
		width,
		height,
		bpp: None,
		unix_utc_ms: vibe_dev::clock::unix_millis(),
		icons: Vec::new(),
	};
	let img = vibe_dev::vibe_sync_drive::build_vibe_sync_fat_image(&cfg, exe_bytes.as_deref())?;
	if let Some(parent) = out_path.parent() {
		std::fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
	}
	std::fs::write(out_path, &img).map_err(|e| format!("write {}: {e}", out_path.display()))?;
	Ok((img.len(), exe_bytes.is_some()))
}

fn parse_u64(s: &str) -> Result<u64, String> {
	match s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
		Some(h) => u64::from_str_radix(h, 16),
		None => s.parse(),
	}
	.map_err(|_| format!("bad number {s}"))
}

fn list() -> ExitCode {
	println!("{:<10} {:<22} {:>10}  disk", "preset", "system", "state");
	for p in PRESETS {
		let size = if p.state.is_empty() {
			"cold boot".into()
		} else {
			snapcache::find_local_snapshot(p.state)
				.and_then(|path| std::fs::metadata(path).ok())
				.map(|m| format!("{:.1} MB", m.len() as f64 / 1e6))
				.unwrap_or_else(|| "remote".into())
		};
		let disk = match (p.disks.is_empty(), p.vext) {
			(false, _) => p
				.disks
				.iter()
				.map(|(d, img)| if *d >= 0x80 { format!("{d:#x}={img}") } else { format!("{d}={img}") })
				.collect::<Vec<_>>()
				.join(", "),
			(true, Some(v)) => format!("0x80=streamed {v}.vext.br"),
			(true, None) => "(none)".into(),
		};
		println!("{:<10} {:<22} {:>10}  {}", p.name, p.label, size, disk);
	}
	ExitCode::SUCCESS
}

const STEP_FLAGS: &[&str] = &["--run", "--ms", "--frames", "--type", "--key", "--mouse", "--abs", "--settle", "--resize", "--reboot", "--png", "--save"];

fn set_disk_override(disks: &mut Vec<(u8, String)>, drive: u8, path: String) {
	if let Some(slot) = disks.iter_mut().find(|(d, _)| *d == drive) {
		slot.1 = path;
	} else {
		disks.push((drive, path));
	}
}

pub(crate) fn parse_run(args: &[String]) -> Result<RunOpts, String> {
	let mut o = RunOpts {
		title: String::new(),
		window_screenshot: None,
		window_seconds: None,
		html_ui: false,
		engine: EngineKind::Rust,
		engine_explicit: false,
		snapshot: String::new(),
		cold: false,
		memory_mb: 0,
		memory_explicit: false,
		vram_mb: 0,
		vram_explicit: false,
		cpus: 0,
		cpus_explicit: false,
		unrestricted: true,
		usb_audio: false,
		disks: Vec::new(),
		sync_drive: None,
		sync_exe: None,
		vext: None,
		window: false,
		profile_view: false,
		breakpoints: Vec::new(),
		trace_dll: Vec::new(),
		diff: false,
		screenshot_diff: None,
		hot: false,
		restore_hot: None,
		raw_args: Vec::new(),
		rewind: false,
		perf: false,
		jit: true,
		aot_compile: false,
		steps: Vec::new(),
	};
	let mut target = None;
	let mut i = 0;
	while i < args.len() {
		let a = args[i].as_str();
		let (flag, inline) = match a.split_once('=') {
			Some((f, v)) if f.starts_with("--") => (f, Some(v.to_string())),
			_ => (a, None),
		};
		let mut val = || -> Result<String, String> {
			if let Some(v) = inline.clone() {
				return Ok(v);
			}
			i += 1;
			args.get(i).cloned().ok_or_else(|| format!("{flag} needs a value"))
		};
		match flag {
			"--engine" => {
				o.engine_explicit = true;
				o.engine = match val()?.as_str() {
					"rust" => EngineKind::Rust,
					"kvm" => EngineKind::Kvm,
					"native" => EngineKind::Native,
					"legacy" | "v8" => EngineKind::Legacy,
					"node" => EngineKind::Node,
					e => return Err(format!("unknown engine {e}: rust, kvm, native, legacy or node")),
				}
			}
			"--legacy" => {
				o.engine_explicit = true;
				o.engine = EngineKind::Legacy;
			}
			"--window" => o.window = true,
			"--profile-view" => o.profile_view = true,
			"--window-screenshot" => o.window_screenshot = Some(val()?),
			"--html-ui" => o.html_ui = true,
			"--seconds" => o.window_seconds = Some(val()?.parse().map_err(|_| "--seconds needs a number")?),
			"--headless" => o.window = false,
			"--cold" => o.cold = true,
			"--memory" | "--ram" => {
				let mb: u32 = val()?.parse().map_err(|_| "--ram/--memory needs a number (MB)")?;
				o.memory_mb = mb.clamp(4, vibe_dev::ram::MAX_RAM_MIB as u32);
				o.memory_explicit = true;
			}
			"--vram" => {
				let mb: u32 = val()?.parse().map_err(|_| "--vram needs a number (MB)")?;
				o.vram_mb = mb.clamp(2, (vibe_dev::svga::MAX_VRAM_BYTES >> 20) as u32);
				o.vram_explicit = true;
			}
			"--cpus" => {
				let raw = val()?;
				o.cpus = match raw.as_str() {
					"auto" | "host" | "0" => vibe_dev::machine::host_cpu_count(),
					_ => {
						let n: u32 = raw.parse().map_err(|_| "--cpus needs auto, host, or 1..64")?;
						vibe_dev::machine::resolve_cpu_count(n)
					}
				};
				o.cpus_explicit = true;
			}
			"--unrestricted" => o.unrestricted = true,
			"--usb-audio" => o.usb_audio = true,
			"--disk" => {
				let spec = val()?;
				let (d, p) = spec.split_once('=').ok_or("--disk needs N=path")?;
				set_disk_override(&mut o.disks, parse_drive(d)?, p.to_string());
			}
			"--sync-drive" => o.sync_drive = Some(parse_sync_drive(&val()?)?),
			"--sync-exe" => o.sync_exe = Some(PathBuf::from(val()?)),
			"--vext" => o.vext = Some(val()?),
			"--breakpoint" | "--bp" => o.breakpoints.push(parse_u64(&val()?)?),
			"--trace-dll" => o.trace_dll.push(val()?),
			"--diff" => o.diff = true,
			"--screenshot-diff" => o.screenshot_diff = Some(PathBuf::from(val()?)),
			"--hot" => o.hot = true,
			"--restore-hot" => o.restore_hot = Some(PathBuf::from(val()?)),
			"--rewind" => o.rewind = true,
			"--perf" => o.perf = true,
			"--interp" | "--no-jit" => o.jit = false,
			f if STEP_FLAGS.contains(&f) => {
				let v = val()?;
				o.steps.push((f.to_string(), v));
			}
			f if f.starts_with("--") => return Err(format!("unknown option {f}\n{USAGE}")),
			_ => {
				if target.is_some() {
					return Err(format!("more than one snapshot: {a}"));
				}
				target = Some(a.to_string());
			}
		}
		i += 1;
	}
	let root = repo_root();
	match target {
		Some(target) => match PRESETS.iter().find(|p| p.name == target) {
			Some(p) => {
				o.title = p.label.to_string();
				o.snapshot = if p.state.is_empty() || p.state.starts_with("http://") || p.state.starts_with("https://") {
					p.state.to_string()
				} else {
					root.join(p.state).display().to_string()
				};
				if o.cpus == 0 {
					o.cpus = p.cpus;
				}
				if o.memory_mb == 0 {
					o.memory_mb = p.memory_mb;
				}
				for &(d, img) in p.disks {
					if !o.disks.iter().any(|(od, _)| *od == d) {
						let spec = if img.starts_with("blank:") {
							img.to_string()
						} else {
							root.join(img).display().to_string()
						};
						o.disks.push((d, spec));
					}
				}
				if o.vext.is_none() {
					o.vext = p.vext.map(expand_vext_spec);
				}
			}
			None => {
				o.title = Path::new(&target).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
				o.snapshot = target;
			}
		},
		None => {
			if o.cold && (!o.disks.is_empty() || o.vext.is_some()) {
				o.title = "cold".to_string();
				o.snapshot = String::new();
			} else {
				return Err(USAGE.to_string());
			}
		}
	}
	if o.cpus == 0 {
		o.cpus = 2;
	}
	if o.memory_mb == 0 {
		o.memory_mb = 256;
	}
	if o.vext.as_deref() == Some("none") {
		o.vext = None;
	} else if let Some(v) = o.vext.as_deref() {
		o.vext = Some(expand_vext_spec(v));
	}
	if !o.engine_explicit && !o.diff && o.jit && std::env::var_os("VIBEBOX_NO_KVM").is_none() && crate::kvm_backend::probe_kvm().available {
		// kvm_engine currently runs 1 vCPU without AP/SMP support, and Windows CE's PIT channel 0
		// (mode 2 in baked snapshots) / nested IRQ handling stalls under KVM's in-kernel PIT2 restore;
		// cold boots run on Rust Machine::boot_cold instead of falling into the legacy V8 engine.
		let title_lower = o.title.to_ascii_lowercase();
		let snap_lower = o.snapshot.to_ascii_lowercase();
		let is_wince = title_lower.contains("windows ce")
			|| title_lower.contains("wince")
			|| title_lower.contains("embedded compact")
			|| snap_lower.contains("wince");
		if o.cold {
			o.engine = EngineKind::Rust;
			println!("[vibebox] auto-selected Rust engine for cold boot");
		} else if o.cpus > 1 {
			o.engine = EngineKind::Rust;
			println!("[vibebox] auto-selected Rust engine for multi-CPU preset (cpus={}; kvm_engine runs 1 vCPU)", o.cpus);
		} else if is_wince {
			o.engine = EngineKind::Rust;
			println!("[vibebox] auto-selected Rust engine for Windows CE (PIT/nested IRQ compatibility)");
		} else {
			o.engine = EngineKind::Kvm;
			println!("[vibebox] auto-selected KVM silicon acceleration (/dev/kvm)");
		}
	}
	Ok(o)
}

/// Flat RAM image of the snapshot read_snapshot loaded, when the snapshot cache has one.
static RAM_IMAGE: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();

/// Raw VDS1 bytes: mapped from the decoded-snapshot cache after the first run (snapcache.rs).
pub fn read_snapshot(path: &str) -> Result<snapcache::SnapBytes, String> {
	let (bytes, origin, ram) = snapcache::load_with_ram(path)?;
	// the Rust engine maps this as copy-on-write guest RAM instead of copying the snapshot pages
	let _ = RAM_IMAGE.set(ram);
	if origin == snapcache::Origin::Decoded {
		println!("snapshot decoded and cached in {}", snapcache::cache_dir().join("states").display());
	}
	Ok(bytes)
}

/// `--disk N=chunks:OS[:BYTES]`: the node tools' chunk cache for OS as a hard disk. Without
/// BYTES the size is taken from the highest cached chunk, which can be short of the real image.
fn chunk_disk(spec: &str) -> Result<chunkdisk::ChunkDisk, String> {
	let mut parts = spec.splitn(2, ':');
	let os = parts.next().unwrap_or("");
	let dir = chunkdisk::default_root().join(os);
	let size = match parts.next() {
		Some(n) => n.parse::<u64>().map_err(|e| format!("chunks:{spec}: {e}"))?,
		None => {
			let top = std::fs::read_dir(&dir)
				.map_err(|e| format!("{}: {e}", dir.display()))?
				.flatten()
				.filter_map(|e| e.file_name().to_string_lossy().strip_prefix("chunk-")?.strip_suffix(".bin")?.parse::<u64>().ok())
				.max()
				.ok_or_else(|| format!("{}: no chunks", dir.display()))?;
			(top + 1) * chunkdisk::DEFAULT_CHUNK
		}
	};
	Ok(chunkdisk::ChunkDisk::new(&dir, None, size, chunkdisk::DEFAULT_CHUNK))
}

/// The extent map bytes for --vext: a local file, or a URL fetched through the pack cache.
fn read_vext(spec: &str) -> Result<Vec<u8>, String> {
	if spec.starts_with("http://") || spec.starts_with("https://") {
		// the map itself goes through load_pack, which decompresses .br; re-wrap is not needed
		// because both parsers accept raw VEXT bytes
		legacy::load_pack(spec).ok_or_else(|| format!("cannot load extent map {spec}"))
	} else {
		std::fs::read(spec).map_err(|e| format!("{spec}: {e}"))
	}
}

/// Uses `existing` when present; otherwise, for local uncompressed `.vds` files of large guests
/// (>= 128 MiB RAM), materializes a sparse `<stem>.ram` sidecar next to the `.vds` file so
/// subsequent KVM/Rust runs can use instant `MAP_PRIVATE` demand paging.
fn resolve_or_materialize_ram_sidecar(
	snapshot: &str,
	vds: &[u8],
	existing: Option<PathBuf>,
	memory_explicit: bool,
) -> Option<PathBuf> {
	if existing.is_some() || memory_explicit {
		return existing;
	}
	if snapshot.starts_with("http://") || snapshot.starts_with("https://") {
		return None;
	}
	let vds_path = Path::new(snapshot);
	if vds_path.extension().and_then(|e| e.to_str()) != Some("vds") {
		return None;
	}
	let vds_meta = std::fs::metadata(vds_path).ok()?;
	let sidecar = vds_path.with_extension("ram");
	let (raw_ram_size, ram_pages) = vibe_dev::snapshot::parse_ram_image(vds).ok()?;
	let size = raw_ram_size.max(0x11_0000);
	const MIN_SIDECAR_BYTES: u64 = 128 * 1024 * 1024;
	if size < MIN_SIDECAR_BYTES {
		return None;
	}
	if let Ok(sc_meta) = std::fs::metadata(&sidecar) {
		let up_to_date = match (sc_meta.modified(), vds_meta.modified()) {
			(Ok(sc_m), Ok(vds_m)) => sc_m >= vds_m,
			_ => true,
		};
		if sc_meta.len() == size && up_to_date {
			return Some(sidecar);
		}
	}
	#[cfg(unix)]
	{
		use std::os::unix::fs::FileExt;
		let tmp = sidecar.with_extension(format!("ram.{}.tmp", std::process::id()));
		let ok = (|| -> std::io::Result<()> {
			let f = std::fs::File::create(&tmp)?;
			f.set_len(size)?;
			let page = vibe_dev::snapshot::PAGE as u64;
			const BATCH: usize = 512 * 1024;
			let mut buf = Vec::with_capacity(BATCH);
			let mut run_start = 0u64;
			for &(idx, data) in &ram_pages {
				let off = idx as u64 * page;
				let Some(end) = off.checked_add(data.len() as u64) else { continue };
				if end > size || vibe_dev::snapshot::is_zero_slice(data) {
					continue;
				}
				if !buf.is_empty() && (off != run_start + buf.len() as u64 || buf.len() + data.len() > BATCH) {
					f.write_all_at(&buf, run_start)?;
					buf.clear();
				}
				if buf.is_empty() {
					run_start = off;
				}
				buf.extend_from_slice(data);
			}
			if !buf.is_empty() {
				f.write_all_at(&buf, run_start)?;
			}
			Ok(())
		})()
		.is_ok();
		if ok && std::fs::rename(&tmp, &sidecar).is_ok() {
			return Some(sidecar);
		}
		let _ = std::fs::remove_file(&tmp);
	}
	None
}

/// Builds and restores an engine of `kind` from the parsed options. Prints the restore timing.
pub fn open_engine(kind: EngineKind, o: &RunOpts, vds: &[u8]) -> Result<Box<dyn Engine>, String> {
	open_engine_with_ram(kind, o, vds, RAM_IMAGE.get().cloned().flatten())
}

/// `open_engine` with the flat RAM image of this snapshot (snapcache::load_with_ram), for a
/// process that runs several machines (vibebox with no arguments), where the one RAM_IMAGE of
/// read_snapshot belongs to the first.
pub fn open_engine_with_ram(kind: EngineKind, o: &RunOpts, vds: &[u8], ram: Option<PathBuf>) -> Result<Box<dyn Engine>, String> {
	let t0 = Instant::now();
	match kind {
		EngineKind::Rust => {
			let mut cfg = MachineConfig::default();
			cfg.unrestricted_resources = o.unrestricted;
			cfg.usb_audio_port2 = o.usb_audio;
			if o.cpus_explicit {
				cfg.cpu_count = Some(o.cpus);
			}
			if o.memory_explicit {
				cfg.ram_size = Some((o.memory_mb as u64) << 20);
			}
			if o.vram_explicit {
				cfg.vram_size = Some((o.vram_mb as u64) << 20);
			}
			for (drive, p) in &o.disks {
				cfg.disks.push((*drive, Disk::new(open_disk_source(p)?, *drive, false)));
			}
			if let Some(v) = &o.vext {
				let src = vext::VextSource::parse(&read_vext(v)?)?;
				cfg.disks.push((0x80, Disk::new(Box::new(src), 0x80, false)));
			}
			let ram_path = resolve_or_materialize_ram_sidecar(&o.snapshot, vds, ram, o.memory_explicit);
			let mut m = match &ram_path {
				Some(ram_path) => Machine::restore_with_ram(vds, vibe_dev::ram::RamBacking::MapPrivate(ram_path.clone()), cfg),
				None => Machine::restore(vds, cfg).map_err(|e| format!("{e:?}")),
			}
			.map_err(|e| format!("restore: {e}"))?;
			let mut aot_dir = None;
			if o.jit {
				let mut jc = vibe_jit::machine::Config::default();
				jc.aot = aot_dir_for_opts(o, jc.aot);
				aot_dir = jc.aot.clone();
				if o.aot_compile {
					// compile on first touch, on this thread, so every block reaches the cache
					jc.hot = 1;
					jc.workers = 0;
				}
				m.executor = Some(Box::new(vibe_jit::machine::JitExecutor::with_config(jc)));
			}
			let mut eng = RustEngine::new(m);
			eng.set_aot_dir(aot_dir);
			eng.set_legacy_root_scan_enabled(engine::supports_legacy_window_scan(
				&o.title,
				&o.snapshot,
				o.vext.as_deref(),
			));
			println!("[rust] restore {:.1} ms", t0.elapsed().as_secs_f64() * 1e3);
			Ok(Box::new(eng))
		}
		EngineKind::Kvm => {
			let mut cfg = MachineConfig::default();
			cfg.unrestricted_resources = o.unrestricted;
			cfg.usb_audio_port2 = o.usb_audio;
			if o.cpus_explicit {
				cfg.cpu_count = Some(o.cpus);
			}
			if o.memory_explicit {
				cfg.ram_size = Some((o.memory_mb as u64) << 20);
			}
			if o.vram_explicit {
				cfg.vram_size = Some((o.vram_mb as u64) << 20);
			}
			for (drive, p) in &o.disks {
				cfg.disks.push((*drive, Disk::new(open_disk_source(p)?, *drive, false)));
			}
			if let Some(v) = &o.vext {
				let src = vext::VextSource::parse(&read_vext(v)?)?;
				cfg.disks.push((0x80, Disk::new(Box::new(src), 0x80, false)));
			}
			let ram_path = resolve_or_materialize_ram_sidecar(&o.snapshot, vds, ram, o.memory_explicit);
			let m = match &ram_path {
				Some(ram_path) => Machine::restore_with_ram(vds, vibe_dev::ram::RamBacking::MapPrivate(ram_path.clone()), cfg),
				None => Machine::restore(vds, cfg).map_err(|e| format!("{e:?}")),
			}
			.map_err(|e| format!("restore: {e}"))?;
			let mut eng = match kvm_engine::KvmEngine::new(m) {
				Ok(eng) => eng,
				Err(err) if !o.engine_explicit => {
					eprintln!("[kvm] init failed ({err}); falling back to Rust JIT");
					let mut fallback = o.clone();
					fallback.engine = EngineKind::Rust;
					fallback.engine_explicit = true;
					return open_engine_with_ram(EngineKind::Rust, &fallback, vds, ram_path);
				}
				Err(err) => return Err(err),
			};
			eng.set_legacy_root_scan_enabled(engine::supports_legacy_window_scan(
				&o.title,
				&o.snapshot,
				o.vext.as_deref(),
			));
			println!("[kvm] restore + KVM init {:.1} ms", t0.elapsed().as_secs_f64() * 1e3);
			Ok(Box::new(eng))
		}
		EngineKind::Native => {
			let eng = engine::NativeWinEngine::from_preset(&o.title, &o.snapshot);
			println!(
				"[native] booted {} in {:.2} ms (0% MS EXE, {} native procs, {} native DLLs)",
				eng.edition().display_name(),
				eng.boot_elapsed().as_secs_f64() * 1e3,
				eng.native_launches(),
				eng.dll_count()
			);
			Ok(Box::new(eng))
		}
		EngineKind::Legacy => {
			let mut l = legacy::Legacy::new()?;
			let t_load = t0.elapsed();
			for (drive, p) in &o.disks {
				let img = read_or_synthesize_disk(p)?;
				l.attach_disk(*drive, &img)?;
			}
			if let Some(v) = &o.vext {
				l.attach_extent_hda(&read_vext(v)?)?;
			}
			if !o.trace_dll.is_empty() {
				l.set_trace(&o.trace_dll)?;
			}
			l.restore(vds, o.cpus)?;
			println!(
				"[legacy] bundle check {:.1} ms, V8 isolate + module load {:.1} ms, restore {:.1} ms",
				l.bundle_ms,
				l.load_ms,
				(t0.elapsed() - t_load).as_secs_f64() * 1e3
			);
			Ok(Box::new(l))
		}
		EngineKind::Node => Err("the node engine runs as a separate process; use run_node".into()),
	}
}

fn run_node(o: &RunOpts) -> ExitCode {
	let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("legacy/run.mjs");
	let mut cmd = Command::new("node");
	cmd.arg("--experimental-transform-types").arg("--no-warnings").arg(&script).arg(&o.snapshot).arg("--cpus").arg(o.cpus.to_string());
	for (d, p) in &o.disks {
		cmd.arg("--disk").arg(format!("{d}={p}"));
	}
	if let Some(v) = &o.vext {
		cmd.arg("--vext").arg(v);
	}
	for (f, v) in &o.steps {
		cmd.arg(f).arg(v);
	}
	match cmd.env("VIBEOS_ROOT", repo_root()).status() {
		Ok(s) if s.success() => ExitCode::SUCCESS,
		Ok(s) => {
			eprintln!("vibebox: node engine exited with {s}");
			ExitCode::FAILURE
		}
		Err(e) => {
			eprintln!("vibebox: cannot start node (22.6 or newer is needed): {e}");
			ExitCode::FAILURE
		}
	}
}

fn mips(st: &engine::RunStats) -> f64 {
	st.instructions as f64 / st.elapsed.as_secs_f64().max(1e-9) / 1e6
}

/// Runs the steps headless on one engine.
fn run_steps(e: &mut dyn Engine, o: &RunOpts, tools: &mut devtools::Tools) -> Result<(), String> {
	let tag = e.name();
	let mut px = Vec::new();
	for (flag, val) in &o.steps {
		match flag.as_str() {
			"--run" => {
				let n = parse_u64(val)?;
				let st = tools.run(e, n)?;
				println!("[{tag}] ran {} instructions in {:.1} ms ({:.1} MIPS), halted={}", st.instructions, st.elapsed.as_secs_f64() * 1e3, mips(&st), st.halted);
			}
			"--ms" => {
				let ms = parse_u64(val)?;
				let st = tools.run_until(e, Instant::now() + Duration::from_millis(ms))?;
				println!("[{tag}] ran {} instructions in {} ms real time ({:.1} MIPS)", st.instructions, ms, mips(&st));
			}
			"--frames" => {
				let n = parse_u64(val)?;
				tools.frames(e, n, &mut px)?;
			}
			"--type" => type_text(e, &val.replace("\\r", "\r")),
			"--key" => send_key_chord(e, val)?,
			"--resize" => {
				let (ws, hs) = val.split_once('x').or_else(|| val.split_once('X')).ok_or_else(|| format!("--resize needs WxH, got {val}"))?;
				let w: u32 = ws.parse().map_err(|_| format!("--resize bad width {ws}"))?;
				let h: u32 = hs.parse().map_err(|_| format!("--resize bad height {hs}"))?;
				let (aw, ah) = e.request_display_resize(w, h);
				println!("[{tag}] requested display resize {w}x{h} (aligned {aw}x{ah})");
			}
			"--reboot" => {
				e.reboot()?;
				println!("[{tag}] rebooted preserving disks");
			}
			"--mouse" => {
				// DX,DY,BUTTONS: one relative PS/2 move (right and down positive) with button bits
				let v: Vec<i32> = val.split(',').map(|p| p.trim().parse::<i32>().map_err(|_| format!("--mouse {val}: want DX,DY,BUTTONS"))).collect::<Result<_, _>>()?;
				let [dx, dy, b] = v[..] else { return Err(format!("--mouse {val}: want DX,DY,BUTTONS")) };
				e.mouse_rel(dx, dy, b as u8);
			}
			"--abs" => {
				// X,Y,BUTTONS: the pointer at a guest screen position (absolute devices, win32k)
				let v: Vec<i32> = val.split(',').map(|p| p.trim().parse::<i32>().map_err(|_| format!("--abs {val}: want X,Y,BUTTONS"))).collect::<Result<_, _>>()?;
				let [x, y, b] = v[..] else { return Err(format!("--abs {val}: want X,Y,BUTTONS")) };
				e.mouse_abs(x, y, b as u8);
			}
			"--settle" => {
				// runs until the guest idles (ten 100k slices in a row end halted, at most N
				// instructions) and prints the instructions of the busy slices
				let cap = parse_u64(val)?;
				let t = Instant::now();
				let (mut busy, mut used, mut idle) = (0u64, 0u64, 0);
				while used < cap && idle < 10 {
					let st = e.run(100_000);
					used += st.instructions.max(1);
					if st.halted {
						idle += 1;
					} else {
						idle = 0;
						busy += st.instructions;
					}
				}
				println!("[{tag}] settled: {busy} busy instructions in {:.1} ms", t.elapsed().as_secs_f64() * 1e3);
			}
			"--png" => {
				let t = Instant::now();
				let (w, h) = e.render(&mut px);
				let render_ms = t.elapsed().as_secs_f64() * 1e3;
				write_png(val, w, h, &px)?;
				println!("[{tag}] wrote {val} ({w}x{h}, render {render_ms:.2} ms)");
				if let Some(dir) = &o.screenshot_diff {
					devtools::screenshot_diff(val, dir)?;
				}
			}
			"--save" => {
				let bytes = e.save().ok_or_else(|| format!("the {tag} engine cannot save snapshots yet"))?;
				std::fs::write(val, &bytes).map_err(|err| format!("{val}: {err}"))?;
				println!("[{tag}] saved {val} ({:.1} MB)", bytes.len() as f64 / 1e6);
			}
			_ => unreachable!(),
		}
	}
	println!("[{tag}] {}", e.cpu_state());
	if o.jit && o.engine == EngineKind::Rust {
		e.flush_stats();
		println!("[jit] {}", vibe_jit::machine::summary());
	}
	let extra = e.extra_stats();
	if o.perf || !o.trace_dll.is_empty() || (!extra.is_empty() && std::env::var_os("VIBEBOX_WIN32K_HLE").is_some()) {
		println!("[{tag}] {}", extra.replace('\n', &format!("\n[{tag}] ")));
	}
	let text = e.text_screen();
	if !text.trim().is_empty() {
		print!("{text}");
	}
	Ok(())
}

/// Loads a raw disk image from disk, or synthesizes a FAT12/FAT16 disk in memory
/// when given `dir:<path>` or a directory path on disk.
fn blank_fat12_floppy_1440() -> Vec<u8> {
	let mut img = vec![0u8; 1_474_560];
	img[0..3].copy_from_slice(&[0xEB, 0x3C, 0x90]);
	img[3..11].copy_from_slice(b"MSDOS5.0");
	img[11..13].copy_from_slice(&512u16.to_le_bytes()); // bytes/sector
	img[13] = 1; // sectors/cluster
	img[14..16].copy_from_slice(&1u16.to_le_bytes()); // reserved sectors
	img[16] = 2; // FAT count
	img[17..19].copy_from_slice(&224u16.to_le_bytes()); // root dir entries
	img[19..21].copy_from_slice(&2880u16.to_le_bytes()); // total sectors
	img[21] = 0xF0; // 1.44M media descriptor
	img[22..24].copy_from_slice(&9u16.to_le_bytes()); // sectors/FAT
	img[24..26].copy_from_slice(&18u16.to_le_bytes()); // sectors/track
	img[26..28].copy_from_slice(&2u16.to_le_bytes()); // heads
	img[38] = 0x29; // extended boot signature
	img[39..43].copy_from_slice(&0x1234_5678u32.to_le_bytes());
	img[43..54].copy_from_slice(b"FLOPPY     ");
	img[54..62].copy_from_slice(b"FAT12   ");
	img[510] = 0x55;
	img[511] = 0xAA;
	for fat_off in [512usize, 512 + 9 * 512] {
		img[fat_off..fat_off + 3].copy_from_slice(&[0xF0, 0xFF, 0xFF]);
	}
	img
}

/// Read-only streaming disk image backed by an open `std::fs::File`.
/// Guest writes never touch the file: `vibe_dev::disk::Disk` maintains an in-memory
/// copy-on-write 512-byte sector overlay on top of any `SectorSource`.
struct FileDiskSource {
	file: std::fs::File,
	size: u64,
}

impl FileDiskSource {
	fn open(path: &Path) -> Result<Self, String> {
		let file = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
		let size = file.metadata().map_err(|e| format!("{}: {e}", path.display()))?.len();
		Ok(Self { file, size })
	}
}

impl SectorSource for FileDiskSource {
	fn size_bytes(&self) -> u64 {
		self.size
	}

	fn read_at(&mut self, off: u64, buf: &mut [u8]) {
		if off >= self.size {
			buf.fill(0);
			return;
		}
		let to_read = (self.size - off).min(buf.len() as u64) as usize;
		let mut done = 0usize;
		#[cfg(unix)]
		{
			use std::os::unix::fs::FileExt;
			while done < to_read {
				match self.file.read_at(&mut buf[done..to_read], off + done as u64) {
					Ok(0) => break,
					Ok(n) => done += n,
					Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
					Err(_) => break,
				}
			}
		}
		#[cfg(not(unix))]
		{
			use std::io::{Read, Seek, SeekFrom};
			if self.file.seek(SeekFrom::Start(off)).is_ok() {
				while done < to_read {
					match self.file.read(&mut buf[done..to_read]) {
						Ok(0) => break,
						Ok(n) => done += n,
						Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
						Err(_) => break,
					}
				}
			}
		}
		if done < buf.len() {
			buf[done..].fill(0);
		}
	}
}

fn open_disk_source(spec: &str) -> Result<Box<dyn SectorSource>, String> {
	if let Some(chunk_spec) = spec.strip_prefix("chunks:") {
		return Ok(Box::new(chunk_disk(chunk_spec)?));
	}
	if spec == "blank:1440" {
		return Ok(Box::new(MemSource(blank_fat12_floppy_1440())));
	}
	if let Some(dir_str) = spec.strip_prefix("dir:") {
		let img = vibe_dev::virtual_fat::synthesize_from_dir(
			std::path::Path::new(dir_str),
			&vibe_dev::virtual_fat::VirtualFatOptions::default(),
		)?;
		return Ok(Box::new(MemSource(img)));
	}
	let path = std::path::Path::new(spec);
	if path.is_dir() {
		let img = vibe_dev::virtual_fat::synthesize_from_dir(
			path,
			&vibe_dev::virtual_fat::VirtualFatOptions::default(),
		)?;
		return Ok(Box::new(MemSource(img)));
	}
	let resolved = if path.is_file() {
		path.to_path_buf()
	} else {
		snapcache::resolve_disk_asset(spec)?
	};
	Ok(Box::new(FileDiskSource::open(&resolved)?))
}

fn read_or_synthesize_disk(spec: &str) -> Result<Vec<u8>, String> {
	if spec == "blank:1440" {
		return Ok(blank_fat12_floppy_1440());
	}
	if let Some(dir_str) = spec.strip_prefix("dir:") {
		return vibe_dev::virtual_fat::synthesize_from_dir(
			std::path::Path::new(dir_str),
			&vibe_dev::virtual_fat::VirtualFatOptions::default(),
		);
	}
	let path = std::path::Path::new(spec);
	if path.is_dir() {
		return vibe_dev::virtual_fat::synthesize_from_dir(
			path,
			&vibe_dev::virtual_fat::VirtualFatOptions::default(),
		);
	}
	let resolved = if path.is_file() {
		path.to_path_buf()
	} else {
		snapcache::resolve_disk_asset(spec)?
	};
	std::fs::read(&resolved).map_err(|e| format!("{}: {e}", resolved.display()))
}

/// Cold-boots a machine from its attached disk images without a saved snapshot.
/// Uses the native Rust `Machine::boot_cold` engine for `Rust` and `Kvm` (avoiding a silent
/// fallthrough to the legacy TypeScript V8 bundle), and only uses embedded V8 when explicitly
/// requested with `--engine=legacy`.
pub fn open_cold_engine(o: &RunOpts) -> Result<Box<dyn Engine>, String> {
	let t0 = Instant::now();
	if matches!(o.engine, EngineKind::Rust | EngineKind::Kvm) {
		if o.engine == EngineKind::Kvm {
			println!("[vibebox] cold boot uses Rust engine instead of KVM");
		}
		let vram_mb = if o.vram_explicit {
			o.vram_mb.max(2)
		} else if is_low_vram_preset(&o.title, &o.snapshot) {
			o.vram_mb.max(4)
		} else {
			o.vram_mb.max(16)
		};
		let mut cfg = vibe_dev::machine::ColdBootConfig::default()
			.with_ram_size((o.memory_mb.max(16) as u64) << 20)
			.with_cpu_count(o.cpus.max(1))
			.with_vram_size((vram_mb as u64) << 20);
		cfg.unrestricted_resources = o.unrestricted;
		// Win2k Pro ships inbox ne2000.sys (zero e1000.sys) and no Guest Additions,
		// matching model.ts:804 netDeviceType: 'ne2k' without a VMMDev popup.
		if o.title == "Windows 2000"
			|| o.vext.as_deref().is_some_and(|v| v == "win2k" || v.contains("/win2k.vext"))
		{
			cfg.enable_e1000 = false;
			cfg.enable_vmmdev = false;
		}
		// Windows Vista+ VIDEOPRT.SYS / vga.sys expects a real VGABIOS Option ROM at 0xC0000
		// (55 AA signature and x86 INT 10h code) rather than zeros behind the HRT BIOS stub.
		// Windows XP x64 (NT 5.2 AMD64) also has no V86 mode and runs INT 10h through
		// hal!x86BiosCall, which aborts on the custom FE 38 10 HRT trap stub.
		let needs_vgabios = ["Windows XP x64", "Vista", "Windows 7", "Windows 8", "Windows 10", "Windows 11"]
			.iter()
			.any(|k| o.title.contains(k))
			|| o.vext.as_deref().is_some_and(|v| {
				matches!(v, "winxp-x64" | "vista" | "win7" | "win81" | "win10" | "win11")
					|| ["/winxp-x64.vext", "/vista.vext", "/win7.vext", "/win81.vext", "/win10.vext", "/win11.vext"]
						.iter()
						.any(|pat| v.contains(pat))
			})
			|| ["winxp-x64", "tinyvista", "tiny7", "tiny81", "tiny10", "tiny11"]
				.iter()
				.any(|k| o.snapshot.contains(k));
		if needs_vgabios {
			let root = repo_root();
			// Prefer pure 16-bit bochs-vgabios.bin over SeaVGABIOS for NT/Vista x86BiosExecuteInterrupt compatibility.
			if let Some(vgabios_path) = ["scripts/v86/bios/bochs-vgabios.bin", "scripts/v86/bios/vgabios.bin"]
				.into_iter()
				.map(|p| root.join(p))
				.find(|p| p.is_file())
			{
				if let Ok(bytes) = std::fs::read(&vgabios_path) {
					cfg = cfg.with_vga_bios_rom(bytes);
				}
			}
		}
		for (drive, p) in &o.disks {
			cfg.disks.push((*drive, Disk::new(open_disk_source(p)?, *drive, false)));
		}
		if let Some(v) = &o.vext {
			let src = vext::VextSource::parse(&read_vext(v)?)?;
			cfg.disks.push((0x80, Disk::new(Box::new(src), 0x80, false)));
		}
		let mut m = Machine::boot_cold(cfg).map_err(|e| format!("cold boot: {e}"))?;
		let mut aot_dir = None;
		if o.jit {
			let mut jc = vibe_jit::machine::Config::default();
			jc.aot = aot_dir_for_opts(o, jc.aot);
			aot_dir = jc.aot.clone();
			if o.aot_compile {
				jc.hot = 1;
				jc.workers = 0;
			}
			m.executor = Some(Box::new(vibe_jit::machine::JitExecutor::with_config(jc)));
		}
		println!(
			"[rust] cold boot ({} MB, {} CPU): {:.1} ms",
			o.memory_mb.max(16),
			o.cpus.max(1),
			t0.elapsed().as_secs_f64() * 1e3
		);
		let mut eng = RustEngine::new(m);
		eng.set_aot_dir(aot_dir);
		eng.set_legacy_root_scan_enabled(engine::supports_legacy_window_scan(
			&o.title,
			&o.snapshot,
			o.vext.as_deref(),
		));
		return Ok(Box::new(eng));
	}
	let mut l = legacy::Legacy::new()?;
	let t_load = t0.elapsed();
	for (drive, p) in &o.disks {
		let img = read_or_synthesize_disk(p)?;
		l.attach_disk(*drive, &img)?;
	}
	if let Some(v) = &o.vext {
		l.attach_extent_hda(&read_vext(v)?)?;
	}
	if !o.trace_dll.is_empty() {
		l.set_trace(&o.trace_dll)?;
	}
	l.boot_cold(o.memory_mb.max(16), o.cpus.max(1))?;
	println!(
		"[legacy] cold boot ({} MB, {} CPU): bundle {:.1} ms, V8 load {:.1} ms, boot {:.1} ms",
		o.memory_mb.max(16),
		o.cpus.max(1),
		l.bundle_ms,
		l.load_ms,
		(t0.elapsed() - t_load).as_secs_f64() * 1e3
	);
	Ok(Box::new(l))
}

pub(crate) fn run(mut o: RunOpts) -> Result<(), String> {
	let _sync_guard = if let Some((w, h)) = o.sync_drive {
		if o.disks.iter().any(|(d, _)| *d == 0) {
			eprintln!("[vibebox] --sync-drive {w}x{h}: drive 0 is already occupied; skipping VIBESYNC image");
			None
		} else {
			let out_path = Path::new(SYNC_DRIVE_DIR).join(format!("vibe-sync-{}.img", std::process::id()));
			let (size, has_exe) = synthesize_sync_drive_image(w, h, o.sync_exe.as_deref(), &out_path)?;
			let guard = TempFileGuard(out_path.clone());
			println!(
				"[vibebox] synthesized VIBESYNC FAT12 image ({size} bytes, {w}x{h}, vbsync={has_exe}) -> {} (drive 0)",
				out_path.display()
			);
			o.disks.push((0, out_path.display().to_string()));
			Some(guard)
		}
	} else {
		None
	};
	let t0 = Instant::now();
	let has_disk = !o.disks.is_empty() || o.vext.is_some();
	let restored_from_hot = o.restore_hot.is_some();
	let vds = if o.engine == EngineKind::Native {
		// 100% Rust native Windows engine needs no .vds snapshot or disk download.
		Some(snapcache::SnapBytes::Owned(Vec::new()))
	} else if let Some(hot_path) = o.restore_hot.take() {
		let bytes = std::fs::read(&hot_path).map_err(|e| format!("--restore-hot {}: {e}", hot_path.display()))?;
		let _ = std::fs::remove_file(&hot_path);
		println!("[hot-rust] restored live state from {} ({:.1} MB)", hot_path.display(), bytes.len() as f64 / 1e6);
		Some(snapcache::SnapBytes::Owned(bytes))
	} else if o.cold || o.snapshot.is_empty() {
		None
	} else {
		match read_snapshot(&o.snapshot) {
			Ok(bytes) => {
				println!("load {:.1} ms ({:.1} MB state)", t0.elapsed().as_secs_f64() * 1e3, bytes.len() as f64 / 1e6);
				Some(bytes)
			}
			Err(e) if has_disk => {
				eprintln!("vibebox: {e}; falling back to cold boot from disk");
				o.cold = true;
				None
			}
			Err(e) => return Err(e),
		}
	};
	if o.diff {
		let vds = vds.ok_or("--diff requires a saved snapshot")?;
		return devtools::diff(&o, &vds);
	}
	if o.window {
		return window::run(&o, vds, t0);
	}
	let mut e = match vds {
		Some(bytes) => open_engine(o.engine, &o, &bytes)?,
		None => open_cold_engine(&o)?,
	};
	let mut tools = devtools::Tools::new(&o);
	if o.hot && o.engine == EngineKind::Legacy {
		run_steps(e.as_mut(), &o, &mut tools)?;
		return devtools::hot_loop(e, &o, &mut tools);
	}
	if o.hot && o.engine == EngineKind::Rust {
		if !restored_from_hot {
			run_steps(e.as_mut(), &o, &mut tools)?;
		}
		return hot_rust::hot_loop(e, &o, &mut tools);
	}
	run_steps(e.as_mut(), &o, &mut tools)
}

fn has_graphical_display() -> bool {
	#[cfg(unix)]
	{
		let has_env = |k: &str| std::env::var_os(k).is_some_and(|v| !v.is_empty());
		has_env("DISPLAY") || has_env("WAYLAND_DISPLAY")
	}
	#[cfg(not(unix))]
	{
		true
	}
}

pub(crate) fn check_graphical_display(cmd: &str) -> Result<(), String> {
	if has_graphical_display() {
		return Ok(());
	}
	Err(format!(
		"{cmd}: no graphical display available (DISPLAY and WAYLAND_DISPLAY are unset); \
		use headless commands such as 'vibebox list', 'vibebox run <preset> --ms 1000', \
		or 'vibebox desktop --headless --ms 1000'"
	))
}

const EMBEDDED_DESKTOP_JS: &str = include_str!(concat!(env!("OUT_DIR"), "/embedded-desktop/desktop.js"));
const EMBEDDED_DESKTOP_CSS: &str = include_str!(concat!(env!("OUT_DIR"), "/embedded-desktop/desktop.css"));

fn write_embedded_if_changed(path: &Path, content: &str) -> Result<(), String> {
	let needs_write = match std::fs::metadata(path) {
		Ok(m) if m.len() == content.len() as u64 => std::fs::read_to_string(path).map(|s| s != content).unwrap_or(true),
		_ => true,
	};
	if needs_write {
		std::fs::write(path, content).map_err(|e| format!("{}: {e}", path.display()))?;
	}
	Ok(())
}

fn run_desktop(extra: &[String]) -> ExitCode {
	if extra.iter().any(|a| matches!(a.as_str(), "-h" | "--help")) {
		println!(
			"usage: vibebox desktop [options]\n\
			  open the full native vibeOS desktop (windowed by default)\n\
			options:\n\
			  --headless       run without opening a GTK4 window\n\
			  --size WxH       viewport size (default: 1280x800)\n\
			  --ms N           run for N milliseconds then exit\n\
			  --frames N       render N frames then exit\n\
			  --png PATH       save framebuffer screenshot to PATH\n\
			  --click X,Y      send a mouse click at (X, Y)\n\
			  --hot            enable live CSS/JS/WASM hot reload"
		);
		return ExitCode::SUCCESS;
	}
	let root = repo_root();
	let entry = root.join("rust/crates/vibe-box/native/desktop/entry.ts");
	let bundle_script = root.join("rust/crates/vibe-box/native/bundle.mjs");
	let has_headless = extra.iter().any(|a| matches!(a.as_str(), "--ms" | "--png" | "--frames" | "--headless" | "--bench"));
	let has_window = extra.iter().any(|a| a == "--window");
	if !has_headless {
		if let Err(msg) = check_graphical_display("vibeos desktop") {
			eprintln!("{msg}");
			return ExitCode::FAILURE;
		}
	}
	let mut native_args: Vec<String> = Vec::with_capacity(extra.len() + 7);
	native_args.push("run".into());
	if entry.is_file() && bundle_script.is_file() {
		native_args.push(entry.display().to_string());
	} else {
		let dir = native::cli::bundle_dir();
		let pub_dir = dir.join("public");
		if let Err(e) = std::fs::create_dir_all(&pub_dir) {
			eprintln!("vibeos desktop: {}: {e}", pub_dir.display());
			return ExitCode::FAILURE;
		}
		let js_path = dir.join("desktop-embedded.js");
		let css_path = dir.join("desktop-embedded.css");
		if let Err(e) = write_embedded_if_changed(&js_path, EMBEDDED_DESKTOP_JS) {
			eprintln!("vibeos desktop: {e}");
			return ExitCode::FAILURE;
		}
		if let Err(e) = write_embedded_if_changed(&css_path, EMBEDDED_DESKTOP_CSS) {
			eprintln!("vibeos desktop: {e}");
			return ExitCode::FAILURE;
		}
		native_args.push(js_path.display().to_string());
		if !EMBEDDED_DESKTOP_CSS.is_empty() {
			native_args.push("--css".into());
			native_args.push(format!("file://{}", css_path.display()));
		}
		if !extra.iter().any(|a| a == "--root") {
			native_args.push("--root".into());
			native_args.push(pub_dir.display().to_string());
		}
	}
	if !has_headless && !has_window {
		native_args.push("--window".into());
	}
	for a in extra {
		if a != "--headless" {
			native_args.push(a.clone());
		}
	}
	match native::main(&native_args) {
		Ok(()) => ExitCode::SUCCESS,
		Err(e) => {
			eprintln!("vibeos desktop: {e}");
			ExitCode::FAILURE
		}
	}
}

fn main() -> ExitCode {
	let argv0 = std::env::args().next().unwrap_or_default();
	let exe_stem = Path::new(&argv0)
		.file_stem()
		.and_then(|s| s.to_str())
		.unwrap_or("")
		.to_ascii_lowercase();
	let invoked_as_vibeos = exe_stem == "vibeos";
	let invoked_as_vibedos = exe_stem == "vibedos";
	let args: Vec<String> = std::env::args().skip(1).collect();
	if invoked_as_vibeos {
		match args.first().map(String::as_str) {
			None => return run_desktop(&[]),
			Some("-h" | "--help" | "help") => {
				println!("{USAGE}");
				return ExitCode::SUCCESS;
			}
			Some("-V" | "--version" | "version") => {
				println!("vibeos {}", env!("CARGO_PKG_VERSION"));
				return ExitCode::SUCCESS;
			}
			Some(a) if a.starts_with('-') => return run_desktop(&args),
			_ => {}
		}
	}
	if invoked_as_vibedos {
		match args.first().map(String::as_str) {
			Some("-V" | "--version" | "version") => {
				println!("vibedos {}", env!("CARGO_PKG_VERSION"));
				return ExitCode::SUCCESS;
			}
			Some(first) if PRESETS.iter().any(|p| p.name == first) => {
				let mut run_args = Vec::with_capacity(args.len() + 1);
				run_args.push("run".to_string());
				run_args.extend(args.iter().cloned());
				return run_or_aot("run", &run_args);
			}
			_ => {}
		}
	}
	match args.first().map(String::as_str) {
		Some("-h" | "--help" | "help") => {
			println!("{USAGE}");
			ExitCode::SUCCESS
		}
		Some("-V" | "--version" | "version") => {
			println!("vibebox {}", env!("CARGO_PKG_VERSION"));
			ExitCode::SUCCESS
		}
		// no arguments (the desktop entry, or typing `vibebox`): vibeBox's own interface, the
		// browser vibeBox in the vibeNative runtime; `gui PRESET` selects and starts a machine
		None | Some("gui") => {
			if args.get(1).is_some_and(|a| matches!(a.as_str(), "-h" | "--help")) {
				println!(
					"usage: vibebox [gui [PRESET]]\n\
					  open vibeBox Manager on the vibeNative GTK4 runtime.\n\
					  If PRESET is given, select and start that VM immediately."
				);
				return ExitCode::SUCCESS;
			}
			match vbui::run(args.get(1).cloned()) {
				Ok(()) => ExitCode::SUCCESS,
				Err(e) => {
					eprintln!("vibebox: {e}");
					ExitCode::FAILURE
				}
			}
		}
		Some("desktop") => run_desktop(&args[1..]),
		Some("list") => {
			if args.get(1).is_some_and(|a| matches!(a.as_str(), "-h" | "--help")) {
				println!("usage: vibebox list\n  list all built-in VM presets, snapshot states, and disks");
				return ExitCode::SUCCESS;
			}
			list()
		}
		Some("native") => match native::main(&args[1..]) {
			Ok(()) => ExitCode::SUCCESS,
			Err(e) => {
				eprintln!("vibebox native: {e}");
				ExitCode::FAILURE
			}
		},
		Some("ui") => match ui::main(&args[1..]) {
			Ok(()) => ExitCode::SUCCESS,
			Err(e) => {
				eprintln!("vibebox ui: {e}");
				ExitCode::FAILURE
			}
		},
		Some("bundle") => match legacy::ensure_bundle(true) {
			Ok(p) => {
				println!("{}", p.display());
				ExitCode::SUCCESS
			}
			Err(e) => {
				eprintln!("vibebox: {e}");
				ExitCode::FAILURE
			}
		},
		Some("hmr") => hot_rust::cmd_hmr(&args[1..]),
		Some("test") => cmd_test_with_replays(&args[1..]),
		Some("replay") => cmd_replay(&args[1..]),
		Some("watch") => hot_rust::cmd_watch(&args[1..]),
		Some("capture-ui") => match ui_capture::cmd_capture_ui(&args[1..]) {
			Ok(()) => ExitCode::SUCCESS,
			Err(e) => {
				eprintln!("vibebox capture-ui: {e}");
				ExitCode::FAILURE
			}
		},
		Some("resnap") => match resnap::cmd_resnap(&args[1..]) {
			Ok(()) => ExitCode::SUCCESS,
			Err(e) => {
				eprintln!("vibebox resnap: {e}");
				ExitCode::FAILURE
			}
		},
		Some("daemon") => daemon::cmd_daemon(&args[1..]),
		Some("mcp") => mcp::cmd_mcp(&args[1..]),
		Some("app") => mcp::cmd_app(&args[1..]),
		Some("service") => service::cmd_service(&args[1..]),
		Some("update" | "upgrade") => update::cmd_update(&args[1..]),
		Some("completions") => completions::cmd_completions(&args[1..]),
		Some(cmd @ ("run" | "aot-compile")) => run_or_aot(cmd, &args),
		_ => {
			eprintln!("{USAGE}");
			ExitCode::from(2)
		}
	}
}

fn run_or_aot(cmd: &str, args: &[String]) -> ExitCode {
	if args[1..].iter().any(|a| matches!(a.as_str(), "-h" | "--help")) {
		println!("{USAGE}");
		return ExitCode::SUCCESS;
	}
	let mut o = match parse_run(&args[1..]) {
		Ok(o) => o,
		Err(e) => {
			eprintln!("{e}");
			return ExitCode::from(2);
		}
	};
	o.raw_args = args.to_vec();
	if cmd == "aot-compile" {
		o.aot_compile = true;
		o.jit = true;
		if o.steps.is_empty() {
			o.steps.push(("--run".into(), "20000000".into()));
		}
	}
	if o.engine == EngineKind::Node {
		return run_node(&o);
	}
	let t0 = Instant::now();
	let res = run(o);
	println!("[vibebox] wall {:.1} ms, peak RSS {:.0} MB", t0.elapsed().as_secs_f64() * 1e3, devtools::peak_rss_mb());
	match res {
		Ok(()) => ExitCode::SUCCESS,
		Err(e) => {
			eprintln!("vibebox: {e}");
			ExitCode::FAILURE
		}
	}
}

fn run_node_tooling_script(script_rel: &str, extra_args: &[String]) -> ExitCode {
	let root = repo_root();
	let script_path = root.join(script_rel);
	match Command::new("node")
		.arg(&script_path)
		.args(extra_args)
		.current_dir(&root)
		.status()
	{
		Ok(status) => match status.code() {
			Some(0) => ExitCode::SUCCESS,
			Some(code) => ExitCode::from(code.clamp(1, 255) as u8),
			None => ExitCode::FAILURE,
		},
		Err(e) => {
			eprintln!("vibebox replay: failed to run node {}: {e}", script_path.display());
			ExitCode::FAILURE
		}
	}
}

fn cmd_test_with_replays(args: &[String]) -> ExitCode {
	if args.iter().any(|a| a == "-h" || a == "--help") {
		let _ = hot_rust::cmd_test(args);
		eprintln!("  extra target: replays (runs node tooling/verify-windows-replays.mjs; included in 'all')");
		return ExitCode::SUCCESS;
	}
	let wants_all = args.iter().any(|a| a == "all");
	let wants_replays = args.iter().any(|a| a == "replays");
	if !wants_all && !wants_replays {
		return hot_rust::cmd_test(args);
	}
	let filtered: Vec<String> = args.iter().filter(|a| a.as_str() != "replays").cloned().collect();
	let mut ok = true;
	if !filtered.is_empty() {
		if hot_rust::cmd_test(&filtered) != ExitCode::SUCCESS {
			ok = false;
		}
	}
	println!("[test] running 'replays'...");
	let t0 = Instant::now();
	let replay_rc = run_node_tooling_script("tooling/verify-windows-replays.mjs", &[]);
	if replay_rc == ExitCode::SUCCESS {
		println!("[test] PASS replays ({:.2} s)", t0.elapsed().as_secs_f64());
	} else {
		eprintln!("[test] FAIL replays ({:.2} s)", t0.elapsed().as_secs_f64());
		ok = false;
	}
	if ok { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}

fn cmd_replay(args: &[String]) -> ExitCode {
	match args.first().map(String::as_str) {
		Some("verify") => run_node_tooling_script("tooling/verify-windows-replays.mjs", &args[1..]),
		Some("generate") => run_node_tooling_script("tooling/run-parallel-replays-bench.mjs", &args[1..]),
		Some("list") | None => cmd_replay_list(),
		Some("-h" | "--help") => {
			println!(
				"usage: vibebox replay <verify|list|generate>\n\
				  verify    run node tooling/verify-windows-replays.mjs\n\
				  list      print edition table from replays/index.json\n\
				  generate  run node tooling/run-parallel-replays-bench.mjs"
			);
			ExitCode::SUCCESS
		}
		Some(other) => {
			eprintln!("vibebox replay: unknown subcommand '{other}' (expected verify, list, or generate)");
			ExitCode::from(2)
		}
	}
}

fn json_extract_str(block: &str, key: &str) -> Option<String> {
	let needle = format!("\"{key}\"");
	let pos = block.find(&needle)?;
	let rest = &block[pos + needle.len()..];
	let colon = rest.find(':')?;
	let after_colon = rest[colon + 1..].trim_start();
	let after_quote = after_colon.strip_prefix('"')?;
	let end = after_quote.find('"')?;
	Some(after_quote[..end].to_string())
}

fn json_extract_u64(block: &str, key: &str) -> Option<u64> {
	let needle = format!("\"{key}\"");
	let pos = block.find(&needle)?;
	let rest = &block[pos + needle.len()..];
	let colon = rest.find(':')?;
	let digits: String = rest[colon + 1..]
		.trim_start()
		.chars()
		.take_while(|c| c.is_ascii_digit())
		.collect();
	digits.parse::<u64>().ok()
}

fn json_extract_object<'a>(block: &'a str, key: &str) -> Option<&'a str> {
	let needle = format!("\"{key}\"");
	let pos = block.find(&needle)?;
	let rest = &block[pos + needle.len()..];
	let open = rest.find('{')?;
	let bytes = rest.as_bytes();
	let mut depth = 0usize;
	let mut in_str = false;
	let mut escaped = false;
	for i in open..bytes.len() {
		let b = bytes[i];
		if in_str {
			if escaped {
				escaped = false;
			} else if b == b'\\' {
				escaped = true;
			} else if b == b'"' {
				in_str = false;
			}
			continue;
		}
		match b {
			b'"' => in_str = true,
			b'{' => depth += 1,
			b'}' => {
				depth = depth.saturating_sub(1);
				if depth == 0 {
					return Some(&rest[open..=i]);
				}
			}
			_ => {}
		}
	}
	None
}

fn cmd_replay_list() -> ExitCode {
	let index_path = repo_root().join("replays/index.json");
	let raw = match std::fs::read_to_string(&index_path) {
		Ok(s) => s,
		Err(e) => {
			eprintln!("vibebox replay list: failed to read {}: {e}", index_path.display());
			return ExitCode::FAILURE;
		}
	};
	let Some(editions_pos) = raw.find("\"editions\"") else {
		eprintln!("vibebox replay list: missing 'editions' array in {}", index_path.display());
		return ExitCode::FAILURE;
	};
	let after_editions = &raw[editions_pos..];
	let Some(arr_start) = after_editions.find('[') else {
		eprintln!("vibebox replay list: malformed 'editions' array");
		return ExitCode::FAILURE;
	};
	let arr_slice = &after_editions[arr_start + 1..];
	let mut edition_blocks: Vec<&str> = Vec::new();
	let bytes = arr_slice.as_bytes();
	let mut depth = 0usize;
	let mut obj_start = None;
	let mut in_str = false;
	let mut escaped = false;
	for i in 0..bytes.len() {
		let b = bytes[i];
		if in_str {
			if escaped {
				escaped = false;
			} else if b == b'\\' {
				escaped = true;
			} else if b == b'"' {
				in_str = false;
			}
			continue;
		}
		match b {
			b'"' => in_str = true,
			b'{' => {
				if depth == 0 {
					obj_start = Some(i);
				}
				depth += 1;
			}
			b'}' => {
				depth = depth.saturating_sub(1);
				if depth == 0 {
					if let Some(s) = obj_start.take() {
						edition_blocks.push(&arr_slice[s..=i]);
					}
				}
			}
			b']' if depth == 0 => break,
			_ => {}
		}
	}

	let total_files = json_extract_u64(&raw, "replayFileCount").unwrap_or(0);
	let total_bytes = json_extract_u64(&raw, "totalBytes").unwrap_or(0);
	println!(
		"Windows Replays ({} editions, {} files, {:.2} MiB):",
		edition_blocks.len(),
		total_files,
		total_bytes as f64 / (1024.0 * 1024.0)
	);
	println!(
		"{:<8} {:<16} {:>9} {:>8} {:>8} {:>10} {:>8} {:>8}",
		"EDITION", "NAME", "BOOT_MS", "BOOT_WIN", "BOOT_API", "INTER_MS", "INT_WIN", "INT_API"
	);
	println!("{}", "-".repeat(82));
	for blk in edition_blocks {
		let ed = json_extract_str(blk, "edition").unwrap_or_else(|| "?".to_string());
		let name = json_extract_str(blk, "name").unwrap_or_else(|| "?".to_string());
		let boot = json_extract_object(blk, "boot").unwrap_or("");
		let inter = json_extract_object(blk, "interactive").unwrap_or("");
		let boot_ms = json_extract_u64(boot, "durationMs").unwrap_or(0);
		let boot_win = json_extract_u64(boot, "windowCount").unwrap_or(0);
		let boot_api = json_extract_u64(boot, "apiCallCount").unwrap_or(0);
		let inter_ms = json_extract_u64(inter, "durationMs").unwrap_or(0);
		let inter_win = json_extract_u64(inter, "windowCount").unwrap_or(0);
		let inter_api = json_extract_u64(inter, "apiCallCount").unwrap_or(0);
		println!(
			"{:<8} {:<16} {:>9} {:>8} {:>8} {:>10} {:>8} {:>8}",
			ed, name, boot_ms, boot_win, boot_api, inter_ms, inter_win, inter_api
		);
	}
	ExitCode::SUCCESS
}

#[cfg(test)]
mod disk_override_tests {
	use super::*;

	#[test]
	fn disk_override_merges_and_replaces_single_slot() {
		let args: Vec<String> = ["win101", "--disk", "1=extra.img"]
			.iter()
			.map(|s| s.to_string())
			.collect();
		let opts = parse_run(&args).unwrap();
		assert!(opts.disks.iter().any(|(d, _)| *d == 0), "preset A: must be kept");
		assert!(opts.disks.iter().any(|(d, _)| *d == 0x80), "preset C: must be kept");
		assert!(opts.disks.iter().any(|(d, p)| *d == 1 && p == "extra.img"));

		let args2: Vec<String> = ["win101", "--disk", "0=first.img", "--disk", "0=second.img"]
			.iter()
			.map(|s| s.to_string())
			.collect();
		let opts2 = parse_run(&args2).unwrap();
		let a_slots: Vec<_> = opts2.disks.iter().filter(|(d, _)| *d == 0).collect();
		assert_eq!(a_slots.len(), 1, "duplicate --disk 0 should override in place");
		assert_eq!(a_slots[0].1, "second.img");
		assert!(opts2.disks.iter().any(|(d, _)| *d == 0x80), "preset C: must be kept");
	}

	#[test]
	fn parse_run_allows_cold_without_positional_target() {
		let args: Vec<String> = ["--cold", "--engine=rust", "--disk", "0x80=/tmp/test.img"]
			.iter()
			.map(|s| s.to_string())
			.collect();
		let opts = parse_run(&args).unwrap();
		assert!(opts.cold);
		assert_eq!(opts.engine, EngineKind::Rust);
		assert!(opts.snapshot.is_empty());
		assert_eq!(opts.disks.len(), 1);
		assert_eq!(opts.disks[0].0, 0x80);
		assert_eq!(opts.disks[0].1, "/tmp/test.img");

		let missing: Vec<String> = ["--cold", "--engine=rust"]
			.iter()
			.map(|s| s.to_string())
			.collect();
		assert!(parse_run(&missing).is_err(), "--cold without any disk or vext must fail");
	}
}

#[cfg(test)]
mod file_disk_tests {
	use super::*;
	use std::time::SystemTime;

	#[test]
	fn file_disk_source_streams_and_cow_preserves_backing_file() {
		let nonce = SystemTime::now()
			.duration_since(SystemTime::UNIX_EPOCH)
			.unwrap_or_default()
			.as_nanos();
		let path = std::env::temp_dir().join(format!(
			"vibebox-file-disk-test-{}-{nonce}.img",
			std::process::id()
		));
		let mut initial = vec![0u8; 4 * 512];
		for (i, b) in initial.iter_mut().enumerate() {
			*b = (i.wrapping_mul(31) ^ 0x5A) as u8;
		}
		std::fs::write(&path, &initial).unwrap();

		let src = FileDiskSource::open(&path).unwrap();
		assert_eq!(src.size_bytes(), initial.len() as u64);
		let mut disk = Disk::new(Box::new(src), 0x80, false);

		// Stream sectors directly from the file and zero-fill past EOF.
		let mut buf = [0xEEu8; 512];
		disk.read_sectors(0, 1, &mut buf);
		assert_eq!(&buf[..], &initial[0..512]);
		disk.read_sectors(2, 1, &mut buf);
		assert_eq!(&buf[..], &initial[1024..1536]);
		disk.read_sectors(4, 1, &mut buf);
		assert!(buf.iter().all(|&b| b == 0), "read past EOF must return zeros");

		// Write goes to Disk's in-memory CoW overlay, not the backing file.
		let patch = [0xA5u8; 512];
		disk.write_sectors(1, &patch);
		disk.read_sectors(1, 1, &mut buf);
		assert_eq!(&buf[..], &patch[..]);
		assert_eq!(disk.overlay_len(), 1);

		let on_disk = std::fs::read(&path).unwrap();
		assert_eq!(on_disk, initial, "backing image file must remain unmodified");

		let _ = std::fs::remove_file(&path);
	}
}

#[cfg(test)]
mod sync_drive_tests {
	use super::*;
	use std::time::SystemTime;

	#[test]
	fn parse_sync_drive_validates_format_and_bounds() {
		assert_eq!(parse_sync_drive("1024x768").unwrap(), (1024, 768));
		assert_eq!(parse_sync_drive("320X200").unwrap(), (320, 200));
		assert_eq!(parse_sync_drive("3840x2160").unwrap(), (3840, 2160));
		assert!(parse_sync_drive("1024").is_err());
		assert!(parse_sync_drive("319x200").is_err());
		assert!(parse_sync_drive("3841x2160").is_err());
		assert!(parse_sync_drive("800x199").is_err());
		assert!(parse_sync_drive("800x2161").is_err());

		let args: Vec<String> = ["winxp", "--sync-drive", "1280x720", "--sync-exe", "/tmp/vbsync.exe"]
			.iter()
			.map(|s| s.to_string())
			.collect();
		let opts = parse_run(&args).unwrap();
		assert_eq!(opts.sync_drive, Some((1280, 720)));
		assert_eq!(opts.sync_exe, Some(PathBuf::from("/tmp/vbsync.exe")));
	}

	#[test]
	fn synthesize_sync_drive_image_writes_valid_fat12_and_cleans_up() {
		let nonce = SystemTime::now()
			.duration_since(SystemTime::UNIX_EPOCH)
			.unwrap_or_default()
			.as_nanos();
		let base = std::env::temp_dir().join(format!("vibebox-sync-test-{}-{nonce}", std::process::id()));
		let out_path = base.with_extension("img");
		let exe_path = base.with_extension("exe");
		let fake_pe = b"MZ\x90\x00VBSYNC_CLI_TEST";
		std::fs::write(&exe_path, fake_pe).unwrap();

		let (size, has_exe) = synthesize_sync_drive_image(1024, 768, Some(&exe_path), &out_path).unwrap();
		assert!(has_exe);
		assert!(size > 0);
		let img = std::fs::read(&out_path).unwrap();
		assert_eq!(img.len(), size);
		assert_eq!(img[0x1FE], 0x55);
		assert_eq!(img[0x1FF], 0xAA);
		assert!(img.windows(b"width=1024".len()).any(|w| w == b"width=1024"));
		assert!(img.windows(b"height=768".len()).any(|w| w == b"height=768"));
		assert!(img.windows(fake_pe.len()).any(|w| w == fake_pe));

		let guard = TempFileGuard(out_path.clone());
		drop(guard);
		assert!(!out_path.exists(), "TempFileGuard must remove synthesized image");
		let _ = std::fs::remove_file(&exe_path);
	}
}


#[cfg(test)]
mod aot_isolation_tests {
	use super::*;

	#[test]
	fn aot_dir_for_opts_isolates_presets_snapshots_and_disk_overrides() {
		let base = PathBuf::from("/tmp/vibebox-aot-test");
		let winxp = parse_run(&["winxp".into()]).unwrap();
		let tinyvista = parse_run(&["tinyvista".into()]).unwrap();
		let wince500 = parse_run(&["wince500".into()]).unwrap();
		let d_xp = aot_dir_for_opts(&winxp, Some(base.clone())).unwrap();
		let d_vista = aot_dir_for_opts(&tinyvista, Some(base.clone())).unwrap();
		let d_ce5 = aot_dir_for_opts(&wince500, Some(base.clone())).unwrap();
		assert_ne!(d_xp, d_vista);
		assert_ne!(d_xp, d_ce5);
		assert_ne!(d_vista, d_ce5);
		assert!(d_xp.starts_with(base.join("guests")));
		assert!(d_xp.file_name().unwrap().to_str().unwrap().starts_with("winxp-"));
		assert!(d_vista.file_name().unwrap().to_str().unwrap().starts_with("tinyvista-"));

		// Worktree checkout paths and vext query bumps map to the same preset cache key.
		let mut winxp_wt = winxp.clone();
		winxp_wt.snapshot = "/home/dev/wt/public/vibedos-states/winxp.vds.br".to_string();
		winxp_wt.vext = Some("https://pages.eli.gift/vibedos/catalogs/extents/winxp.vext.br?v=20990101".to_string());
		assert_eq!(d_xp, aot_dir_for_opts(&winxp_wt, Some(base.clone())).unwrap());

		// Custom disk overrides isolate from stock preset cache.
		let mut winxp_custom = winxp;
		winxp_custom.disks.push((0, "/tmp/custom.img".to_string()));
		assert_ne!(d_xp, aot_dir_for_opts(&winxp_custom, Some(base.clone())).unwrap());

		// Disabled cache stays disabled.
		assert_eq!(aot_dir_for_opts(&tinyvista, None), None);

		// Resuming a renamed checkpoint with a short-vext preset reuses the preset cache key.
		let win2k = parse_run(&["win2k".into()]).unwrap();
		let d_2k = aot_dir_for_opts(&win2k, Some(base.clone())).unwrap();
		let win2k_ckpt = parse_run(&["--vext".into(), "win2k".into(), "/tmp/win2k-desktop.vds".into()]).unwrap();
		assert_eq!(d_2k, aot_dir_for_opts(&win2k_ckpt, Some(base.clone())).unwrap());

		// Custom snapshot path gets its own slugged directory.
		let snap = parse_run(&["/tmp/my-test.vds.br".into()]).unwrap();
		let d_snap = aot_dir_for_opts(&snap, Some(base)).unwrap();
		assert!(d_snap.file_name().unwrap().to_str().unwrap().starts_with("my-test-"));
		assert_ne!(d_snap, d_xp);
	}
}
