//! GTK4 window (placeholder until the window lands).
use std::time::Instant;

use crate::devtools::Tools;
use crate::engine::Engine;
use crate::RunOpts;

pub fn run(_e: Box<dyn Engine>, _o: &RunOpts, _tools: Tools, _vds: &[u8], _t0: Instant) -> Result<(), String> {
	Err("--window is not built yet".into())
}
