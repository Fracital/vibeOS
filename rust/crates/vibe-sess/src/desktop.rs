//! The live desktop session: the real vibeOS desktop, driven for real.
//!
//! The headless native runtime (`vibebox desktop --headless`) renders frames
//! but exits when its step list runs out, so it cannot be driven over time.
//! The windowed runtime (`vibebox desktop --window`) does run for as long as
//! the window lives, and its GTK4 event controllers
//! (rust/crates/vibe-box/src/native/window.rs:135 to :202) turn real X events
//! into the runtime's `Input` values.
//!
//! So a live desktop session owns:
//!
//! - an Xvfb display of its own, so two sessions never share a screen,
//! - an xfwm4 window manager on that display, so the window has focus and
//!   XTEST input lands on it (without a WM the click goes to the root
//!   window and the runtime never sees it),
//! - the `vibebox desktop --window` process itself,
//! - and the input injection path: `xdotool` for keys and pointer, and
//!   `import` for the frame.
//!
//! Everything here is the real thing: the real runtime, the real GTK window,
//! real X input events. Nothing is drawn by the service.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::session::repo_root;

/// The tools the session needs on PATH.
const XDOTOOL: &str = "xdotool";
const IMPORT: &str = "import";
const XVFB: &str = "Xvfb";
const XFWM4: &str = "xfwm4";

/// The height of the GTK header bar above the runtime's viewport.
const HEADER_HEIGHT: u32 = 29;

/// How far the window manager's frame puts the window origin left of the
/// screen origin, and above it.
const FRAME_LEFT: u32 = 12;
const FRAME_TOP: u32 = 12;

/// A live desktop: one display, one window, one runtime process.
pub struct LiveDesktop {
	pub display: String,
	pub window_id: String,
	pub width: u32,
	pub height: u32,
	pub dir: PathBuf,
	child: Option<Child>,
	xvfb: Option<Child>,
	wm: Option<Child>,
	pub started_at: Instant,
}

impl LiveDesktop {
	/// Starts a desktop on a free display number.
	pub fn start(
		bin: &Path,
		dir: &Path,
		width: u32,
		height: u32,
		display_number: u32,
	) -> Result<LiveDesktop, String> {
		std::fs::create_dir_all(dir)
			.map_err(|e| format!("create desktop dir {}: {e}", dir.display()))?;
		let display = format!(":{display_number}");

		let mut xvfb = Command::new(XVFB)
			.arg(&display)
			.arg("-screen")
			.arg("0")
			.arg(format!("{width}x{height}x24"))
			.arg("-nolisten")
			.arg("tcp")
			.stdin(Stdio::null())
			.stdout(Stdio::null())
			.stderr(Stdio::null())
			.spawn()
			.map_err(|e| format!("spawn {XVFB} {display}: {e}"))?;

		// Give the display a moment to accept connections.
		if !wait_for_display(&display, Duration::from_secs(10)) {
			let _ = xvfb.kill();
			return Err(format!("Xvfb {display} did not come up"));
		}

		// A window manager gives the window focus. Without one, XTEST clicks
		// land on the root window and the runtime never sees them.
		let wm = Command::new(XFWM4)
			.arg("--display")
			.arg(&display)
			.stdin(Stdio::null())
			.stdout(Stdio::null())
			.stderr(Stdio::null())
			.spawn()
			.map_err(|e| format!("spawn {XFWM4} on {display}: {e}"))?;
		std::thread::sleep(Duration::from_millis(800));

		let child = Command::new(bin)
			.arg("desktop")
			.arg("--window")
			.arg("--size")
			.arg(format!("{width}x{height}"))
			.env("DISPLAY", &display)
			.current_dir(repo_root())
			.stdin(Stdio::null())
			.stdout(Stdio::null())
			.stderr(Stdio::null())
			.spawn()
			.map_err(|e| format!("spawn {} desktop: {e}", bin.display()))?;

		let mut desktop = LiveDesktop {
			display: display.clone(),
			window_id: String::new(),
			width,
			height,
			dir: dir.to_path_buf(),
			child: Some(child),
			xvfb: Some(xvfb),
			wm: Some(wm),
			started_at: Instant::now(),
		};

		// The runtime bundles 833 modules before it opens the window, so the
		// window takes a while to appear.
		let window = desktop
			.wait_for_window(Duration::from_secs(90))
			.inspect_err(|_| desktop.stop())?;
		desktop.window_id = window;

		// Focus it once, so the first real click lands on the runtime.
		let _ = xdotool(&display, &["windowactivate", "--sync", &desktop.window_id]);
		Ok(desktop)
	}

	/// Waits for the runtime's window to appear and returns its id.
	fn wait_for_window(&mut self, timeout: Duration) -> Result<String, String> {
		let deadline = Instant::now() + timeout;
		while Instant::now() < deadline {
			let out = Command::new(XDOTOOL)
				.args(["search", "--onlyvisible", "--name", "native"])
				.env("DISPLAY", &self.display)
				.stdout(Stdio::piped())
				.stderr(Stdio::null())
				.output()
				.map_err(|e| format!("run {XDOTOOL} search: {e}"))?;
			let text = String::from_utf8_lossy(&out.stdout);
			if let Some(id) = text.lines().find(|l| !l.trim().is_empty()) {
				let id = id.trim().to_string();
				if !id.is_empty() {
					return Ok(id);
				}
			}
			std::thread::sleep(Duration::from_millis(500));
		}
		Err(format!(
			"the vibeOS desktop window did not appear on {} within {} s",
			self.display,
			timeout.as_secs()
		))
	}

	/// Sends a key chord, for example "ctrl+alt+t".
	pub fn key(&self, chord: &str) -> Result<(), String> {
		xdotool(
			&self.display,
			&["key", "--clearmodifiers", chord],
		)
		.map(|_| ())
	}

	/// Types literal text.
	pub fn type_text(&self, text: &str) -> Result<(), String> {
		xdotool(&self.display, &["type", "--clearmodifiers", "--delay", "20", text])
			.map(|_| ())
	}

	/// Moves the pointer to a point in DOM coordinates.
	///
	/// The DOM point is translated into the window's own coordinates: the
	/// GTK header bar is 29 px tall and sits above the runtime's viewport,
	/// and the window manager's frame puts the window's origin 12 px left
	/// and above the screen origin, so the client point is (x + 12,
	/// y + 41).
	pub fn mouse_move(&self, x: u32, y: u32) -> Result<(), String> {
		let (wx, wy) = self.to_window(x, y);
		xdotool(
			&self.display,
			&["mousemove", "--window", &self.window_id, &format!("{wx}"), &format!("{wy}")],
		)
		.map(|_| ())
	}

	/// Clicks at a point in DOM coordinates.
	pub fn mouse_click(&self, x: u32, y: u32, button: u8) -> Result<(), String> {
		let (wx, wy) = self.to_window(x, y);
		xdotool(
			&self.display,
			&[
				"mousemove",
				"--window",
				&self.window_id,
				&format!("{wx}"),
				&format!("{wy}"),
				"click",
				&format!("{button}"),
			],
		)
		.map(|_| ())
	}

	/// Translates a DOM point into the window's coordinates.
	fn to_window(&self, x: u32, y: u32) -> (u32, u32) {
		(x + FRAME_LEFT, y + HEADER_HEIGHT + FRAME_TOP)
	}

	/// Scrolls the wheel at the pointer.
	pub fn mouse_wheel(&self, up: i32) -> Result<(), String> {
		let button = if up >= 0 { "4" } else { "5" };
		xdotool(&self.display, &["click", button]).map(|_| ())
	}

	/// Captures the composited Xvfb root display as PNG bytes.
	///
	/// Capturing the root window (instead of only `self.window_id`) ensures
	/// child X11 windows spawned by the desktop (terminals, editors, app
	/// pickers, popups) appear in the frame rather than being hidden behind
	/// the underlying GTK window capture.
	pub fn screenshot(&self) -> Result<Vec<u8>, String> {
		std::fs::create_dir_all(&self.dir)
			.map_err(|e| format!("create desktop dir {}: {e}", self.dir.display()))?;
		let path = self.dir.join("frame.png");
		let _ = std::fs::remove_file(&path);
		let out = Command::new(IMPORT)
			.arg("-display")
			.arg(&self.display)
			.arg("-window")
			.arg("root")
			.arg(&path)
			.stdout(Stdio::null())
			.stderr(Stdio::null())
			.status()
			.map_err(|e| format!("run {IMPORT}: {e}"))?;
		if !out.success() {
			return Err(format!(
				"{IMPORT} failed on root window of {}",
				self.display
			));
		}
		std::fs::read(&path).map_err(|e| format!("read {}: {e}", path.display()))
	}

	/// The public view of the desktop.
	pub fn to_json(&self) -> Value {
		json!({
			"display": self.display,
			"window_id": self.window_id,
			"width": self.width,
			"height": self.height,
			"age_secs": self.started_at.elapsed().as_secs(),
		})
	}

	/// Stops the runtime, the window manager and the display.
	pub fn stop(&mut self) {
		for mut child in [self.child.take(), self.wm.take(), self.xvfb.take()]
			.into_iter()
			.flatten()
		{
			let _ = child.kill();
			let _ = child.wait();
		}
	}
}

impl Drop for LiveDesktop {
	fn drop(&mut self) {
		self.stop();
	}
}

/// Waits for an X display to accept connections.
fn wait_for_display(display: &str, timeout: Duration) -> bool {
	let deadline = Instant::now() + timeout;
	while Instant::now() < deadline {
		let ok = Command::new(XDOTOOL)
			.args(["getdisplaygeometry"])
			.env("DISPLAY", display)
			.stdout(Stdio::null())
			.stderr(Stdio::null())
			.status()
			.map(|s| s.success())
			.unwrap_or(false);
		if ok {
			return true;
		}
		std::thread::sleep(Duration::from_millis(250));
	}
	false
}

/// Runs xdotool on a display and fails on a non-zero exit.
fn xdotool(display: &str, args: &[&str]) -> Result<String, String> {
	let out = Command::new(XDOTOOL)
		.args(args)
		.env("DISPLAY", display)
		.output()
		.map_err(|e| format!("run {XDOTOOL} {args:?}: {e}"))?;
	if !out.status.success() {
		let err = String::from_utf8_lossy(&out.stderr);
		let err = err.trim();
		return Err(if err.is_empty() {
			format!("{XDOTOOL} {args:?} failed")
		} else {
			format!("{XDOTOOL} {args:?}: {err}")
		});
	}
	Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Picks a display number that is free.
pub fn free_display_number() -> u32 {
	for n in 90..200u32 {
		let socket = format!("/tmp/.X11-unix/X{n}");
		if !Path::new(&socket).exists() {
			return n;
		}
	}
	200
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn dom_to_window_adds_frame_and_header_offsets() {
		let desktop = LiveDesktop {
			display: ":99".to_string(),
			window_id: "123".to_string(),
			width: 1024,
			height: 700,
			dir: PathBuf::from("/tmp/vibe-sess-test"),
			child: None,
			xvfb: None,
			wm: None,
			started_at: Instant::now(),
		};
		assert_eq!(desktop.to_window(0, 0), (FRAME_LEFT, HEADER_HEIGHT + FRAME_TOP));
		assert_eq!(desktop.to_window(300, 350), (312, 391));
	}
}
