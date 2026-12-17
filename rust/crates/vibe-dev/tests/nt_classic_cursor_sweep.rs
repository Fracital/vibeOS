//! Classic NT cursor suppression & mouse integration sweep across
//! Windows NT 3.51, NT 4.0, 2000, 2000 SMP, and XP.

use std::io::Read;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use vibe_dev::guest_mouse_sync::{GuestKernelMouseSync, SyncAction};
use vibe_dev::guest_windows;
use vibe_dev::machine::{Machine, MachineConfig};

fn repo() -> PathBuf {
	PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn find_state(name: &str) -> Option<PathBuf> {
	let home = std::env::var("HOME").ok().map(PathBuf::from);
	let mut candidates = vec![repo().join(format!("public/vibedos-states/{name}.vds.br"))];
	if let Some(h) = home {
		candidates.push(h.join(format!(".cache/vibebox/states/{name}.vds.br")));
		candidates.push(h.join(format!(".cache/vibebox/download/pages.eli.gift_vibedos_states_{name}.vds.br")));
	}
	candidates.into_iter().find(|p| p.exists())
}

fn diff_box_pixels(a: &[u32], b: &[u32], w: usize, h: usize, cx: i32, cy: i32, half: i32) -> usize {
	let x0 = (cx - half).max(0) as usize;
	let y0 = (cy - half).max(0) as usize;
	let x1 = (cx + half).min(w as i32) as usize;
	let y1 = (cy + half).min(h as i32) as usize;
	let mut changed = 0usize;
	for y in y0..y1 {
		let row = y * w;
		for x in x0..x1 {
			if (a[row + x] & 0x00FF_FFFF) != (b[row + x] & 0x00FF_FFFF) {
				changed += 1;
			}
		}
	}
	changed
}

fn diff_total_pixels(a: &[u32], b: &[u32]) -> usize {
	a.iter()
		.zip(b.iter())
		.filter(|&(p, q)| (*p & 0x00FF_FFFF) != (*q & 0x00FF_FFFF))
		.count()
}

fn send_mouse(
	m: &mut Machine,
	sync: &mut GuestKernelMouseSync,
	w: u32,
	h: u32,
	x: i32,
	y: i32,
	btn: u8,
	prev_btn: &mut u8,
) {
	let btn_changed = btn != *prev_btn;
	let old_btn = *prev_btn;
	*prev_btn = btn;
	match sync.apply(&mut m.board.hw.ram, x, y, w, h) {
		SyncAction::SyncedWithNudge { dx, dy } => {
			if (dx != 0 || dy != 0) && btn_changed {
				m.mouse_move_rel(dx as f64, dy as f64, old_btn);
				m.mouse_move_rel(0.0, 0.0, btn);
			} else if dx != 0 || dy != 0 || btn_changed {
				m.mouse_move_rel(dx as f64, dy as f64, btn);
			}
			m.mouse_engine.router.set_last_pos(x as f64, y as f64);
		}
		SyncAction::Fallback => {
			m.mouse_move_abs(x as f64, y as f64, btn);
		}
	}
}

fn run_ms(m: &mut Machine, ms: u64) {
	let _ = m.run_until(Instant::now() + Duration::from_millis(ms));
}

fn run_edition_sweep(name: &str) -> Result<(), String> {
	let Some(snap) = find_state(name) else {
		return Err(format!("snapshot for {name} not found locally"));
	};
	let raw = std::fs::read(&snap).unwrap();
	let mut vds = Vec::new();
	brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut vds).unwrap();
	let mut m = Machine::restore(&vds, MachineConfig::default()).unwrap();

	let mut fb0 = Vec::new();
	let (w, h) = m.render(&mut fb0);
	assert!(w >= 640 && h >= 480, "{name}: unexpected resolution {w}x{h}");

	let root = guest_windows::detect(&m.board.hw.ram, w as i32, h as i32, false);
	m.set_host_dom_cursor_active(true, root.as_ref());
	let _ = m.suppress_cursors_immediately(root.as_ref());

	let mut mouse_sync = GuestKernelMouseSync::default();
	let _ = mouse_sync.detect(&m.board.hw.ram, w, h);
	let mut prev_btn = 0u8;

	let nt35_cnt = m.mouse_engine.winnt35_cursor.blanked_count();
	let ntlog_cnt = m.mouse_engine.nt_logical_cursor.blanked_count();
	let leg_sup = m.mouse_engine.legacy_cursor.is_suppressed();
	let mod_loc = m.mouse_engine.modern_cursor.is_located();
	let transport = m.mouse_transport();
	eprintln!(
		"[{name}] {w}x{h} transport={transport:?} sync={:?} root={:?} nt35_blanked={nt35_cnt} nt_logical_blanked={ntlog_cnt} legacy_sup={leg_sup} modern_loc={mod_loc}",
		mouse_sync.target().map(|t| t.kind),
		root.as_ref().map(|r| r.era),
	);

	// Settle initial move so any snapshot-baked pointer is erased by the guest.
	send_mouse(&mut m, &mut mouse_sync, w, h, (w / 2) as i32, (h / 2) as i32, 0, &mut prev_btn);
	run_ms(&mut m, 150);
	let _ = m.poll_cursor_suppression(root.as_ref());

	let mut fb_base = Vec::new();
	let _ = m.render(&mut fb_base);

	// 20 moves across Desktop, Progman/Explorer area, window borders, and Taskbar/bottom edge.
	let mut max_desktop_box_diff = 0usize;
	let mut move_diffs = Vec::new();
	let points: [(f64, f64); 20] = [
		(0.20, 0.20), (0.35, 0.25), (0.50, 0.30), (0.65, 0.25), (0.80, 0.20),
		(0.85, 0.40), (0.70, 0.45), (0.55, 0.50), (0.40, 0.55), (0.25, 0.50),
		(0.15, 0.65), (0.30, 0.70), (0.45, 0.75), (0.60, 0.70), (0.75, 0.65),
		(0.88, 0.80), (0.65, 0.85), (0.40, 0.90), (0.20, 0.85), (0.12, 0.35),
	];
	let mut fb_cur = Vec::new();
	for &(fx, fy) in &points {
		let tx = (fx * (w as f64)).round() as i32;
		let ty = (fy * (h as f64)).round() as i32;
		send_mouse(&mut m, &mut mouse_sync, w, h, tx, ty, 0, &mut prev_btn);
		run_ms(&mut m, 40);
		let _ = m.poll_cursor_suppression(root.as_ref());
		let _ = m.render(&mut fb_cur);
		let box_diff = diff_box_pixels(&fb_base, &fb_cur, w as usize, h as usize, tx, ty, 32);
		if box_diff > 0 && max_desktop_box_diff == 0 {
			let mut samples = Vec::new();
			let x0 = (tx - 32).max(0) as usize;
			let y0 = (ty - 32).max(0) as usize;
			let x1 = (tx + 32).min(w as i32) as usize;
			let y1 = (ty + 32).min(h as i32) as usize;
			for y in y0..y1 {
				for x in x0..x1 {
					let p0 = fb_base[y * w as usize + x] & 0x00FF_FFFF;
					let p1 = fb_cur[y * w as usize + x] & 0x00FF_FFFF;
					if p0 != p1 && samples.len() < 8 {
						samples.push((x as i32 - tx, y as i32 - ty, p0, p1));
					}
				}
			}
			eprintln!("[{name}] first non-zero diff at ({tx},{ty}): count={box_diff} samples={samples:x?}");
		}
		move_diffs.push(box_diff);
		if box_diff > max_desktop_box_diff {
			max_desktop_box_diff = box_diff;
		}
	}
	eprintln!(
		"[{name}] 20-move box diffs: {move_diffs:?} (max={max_desktop_box_diff})"
	);

	// Click test: Start button on NT4/2k/XP, or File menu in Program Manager on NT 3.51.
	// Without an IDE disk attached to MachineConfig::default(), NT 3.51's lazy disk writer
	// blocks UI clicks after ~200ms of uptime, so run the NT 3.51 File-menu click check on a
	// fresh suppressed restore to verify click delivery with WinNt35CursorSuppressor active.
	let (click_x, click_y) = if name == "winnt35" {
		(20, 30)
	} else {
		(24, (h as i32) - 14)
	};
	let click_diff = if name == "winnt35" {
		let mut mc = Machine::restore(&vds, MachineConfig::default()).unwrap();
		let mut fbc = Vec::new();
		let (wc, hc) = mc.render(&mut fbc);
		mc.set_host_dom_cursor_active(true, None);
		let _ = mc.suppress_cursors_immediately(None);
		let mut sc = GuestKernelMouseSync::default();
		let _ = sc.detect(&mc.board.hw.ram, wc, hc);
		let mut pb = 0u8;
		send_mouse(&mut mc, &mut sc, wc, hc, click_x, click_y, 0, &mut pb);
		run_ms(&mut mc, 60);
		let mut fb_pre = Vec::new();
		let _ = mc.render(&mut fb_pre);
		send_mouse(&mut mc, &mut sc, wc, hc, click_x, click_y, 1, &mut pb);
		run_ms(&mut mc, 60);
		send_mouse(&mut mc, &mut sc, wc, hc, click_x, click_y, 0, &mut pb);
		run_ms(&mut mc, 300);
		let mut fb_post = Vec::new();
		let _ = mc.render(&mut fb_post);
		let d = diff_total_pixels(&fb_pre, &fb_post);
		eprintln!("[{name}] click at ({click_x}, {click_y}) total pixel diff = {d}");
		d
	} else {
		run_ms(&mut m, 120);
		let mut fb_pre_click = Vec::new();
		let _ = m.render(&mut fb_pre_click);
		send_mouse(&mut m, &mut mouse_sync, w, h, click_x, click_y, 0, &mut prev_btn);
		run_ms(&mut m, 120);
		send_mouse(&mut m, &mut mouse_sync, w, h, click_x, click_y, 1, &mut prev_btn);
		run_ms(&mut m, 60);
		let mut fb_mid_click = Vec::new();
		let _ = m.render(&mut fb_mid_click);
		let mid_diff = diff_total_pixels(&fb_pre_click, &fb_mid_click);
		send_mouse(&mut m, &mut mouse_sync, w, h, click_x, click_y, 0, &mut prev_btn);
		run_ms(&mut m, 300);
		let mut fb_post_click = Vec::new();
		let _ = m.render(&mut fb_post_click);
		let post_diff = diff_total_pixels(&fb_pre_click, &fb_post_click);
		eprintln!(
			"[{name}] click at ({click_x}, {click_y}) mid_diff={mid_diff} post_diff={post_diff} (kbd_q={:?} sync_target={:?})",
			m.board.hw.chip.kbd_queue_len(),
			mouse_sync.target().map(|t| (t.kind, format_args!("0x{:x}", t.addr).to_string())),
		);
		post_diff.max(mid_diff)
	};

	// Pointer Lock reversibility check
	m.set_host_dom_cursor_active(false, root.as_ref());
	if m.mouse_engine.winnt35_cursor.is_suppressed()
		|| m.mouse_engine.nt_logical_cursor.is_suppressed()
		|| m.mouse_engine.legacy_cursor.is_suppressed()
	{
		return Err(format!("{name}: suppressor failed to restore on host_dom_cursor_active=false"));
	}

	if max_desktop_box_diff != 0 {
		return Err(format!(
			"{name}: guest painted cursor pixels during 20-move sweep (diffs={move_diffs:?})"
		));
	}
	if click_diff <= 100 {
		return Err(format!(
			"{name}: click at ({click_x}, {click_y}) did not visibly open Start/File menu (diff={click_diff})"
		));
	}
	Ok(())
}

#[test]
#[ignore = "full 5-edition NT snapshot sweep"]
fn sweep_all_classic_nt_editions() {
	let mut failures = Vec::new();
	for name in ["winnt35", "winnt4", "win2k", "win2k-smp", "winxp"] {
		if let Err(err) = run_edition_sweep(name) {
			eprintln!("[{name}] FAIL: {err}");
			failures.push(err);
		} else {
			eprintln!("[{name}] PASS");
		}
	}
	assert!(failures.is_empty(), "sweep failures:\n{}", failures.join("\n"));
}
