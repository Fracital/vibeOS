// Monotonic clock that also works on wasm32-unknown-unknown, where std::time::Instant panics.

#[cfg(not(target_arch = "wasm32"))]
pub fn nanos() -> u64 {
	static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
	START.get_or_init(std::time::Instant::now).elapsed().as_nanos() as u64
}

#[cfg(target_arch = "wasm32")]
pub fn nanos() -> u64 {
	(crate::wasm::perf_now() * 1e6) as u64
}

pub fn millis_f64() -> f64 {
	nanos() as f64 / 1e6
}
