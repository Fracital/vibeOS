//! Engines that run inside this process (the Rust vibe-cpu interpreter).

use crate::case::{Case, State};

/// (name, modes)
pub const ENGINES: &[(&str, &[u8])] = &[];

pub fn run(name: &str, _c: &Case) -> (Vec<State>, Option<String>) {
	(Vec::new(), Some(format!("unknown in-process engine {name}")))
}
