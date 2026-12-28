//! Host time for the machine. Native hosts use std::time. On wasm32-unknown-unknown std has no
//! clock (Instant::now and SystemTime::now panic), so the page supplies two imports from the
//! "env" module: vibe_host_now_ms (performance.now) and vibe_host_wall_ms (Date.now).

#[cfg(not(target_arch = "wasm32"))]
pub use std::time::Instant;

/// Milliseconds since the Unix epoch, for the RTC and the DOS clock.
#[cfg(not(target_arch = "wasm32"))]
pub fn wall_ms() -> u64 {
	std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[cfg(target_arch = "wasm32")]
mod host {
	#[link(wasm_import_module = "env")]
	unsafe extern "C" {
		pub fn vibe_host_now_ms() -> f64;
		pub fn vibe_host_wall_ms() -> f64;
	}
}

#[cfg(target_arch = "wasm32")]
pub fn wall_ms() -> u64 {
	unsafe { host::vibe_host_wall_ms() as u64 }
}

/// Alias for `wall_ms()` (milliseconds since the Unix epoch, UTC).
#[inline]
pub fn unix_millis() -> u64 {
	wall_ms()
}

/// A monotonic instant in host milliseconds (performance.now), with the subset of the
/// std::time::Instant API the machine uses.
#[cfg(target_arch = "wasm32")]
#[derive(Clone, Copy, Debug, PartialEq, PartialOrd)]
pub struct Instant(f64);

#[cfg(target_arch = "wasm32")]
impl Instant {
	pub fn now() -> Instant {
		Instant(unsafe { host::vibe_host_now_ms() })
	}
	pub fn saturating_duration_since(&self, earlier: Instant) -> std::time::Duration {
		std::time::Duration::from_secs_f64(((self.0 - earlier.0) / 1000.0).max(0.0))
	}
	pub fn duration_since(&self, earlier: Instant) -> std::time::Duration {
		self.saturating_duration_since(earlier)
	}
	pub fn elapsed(&self) -> std::time::Duration {
		Instant::now().saturating_duration_since(*self)
	}
}

#[cfg(target_arch = "wasm32")]
impl std::ops::Add<std::time::Duration> for Instant {
	type Output = Instant;
	fn add(self, d: std::time::Duration) -> Instant {
		Instant(self.0 + d.as_secs_f64() * 1000.0)
	}
}

#[cfg(target_arch = "wasm32")]
impl std::ops::Sub<Instant> for Instant {
	type Output = std::time::Duration;
	fn sub(self, other: Instant) -> std::time::Duration {
		self.saturating_duration_since(other)
	}
}
