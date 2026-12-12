//! The host calls' JSON: the reader of the UI capture files (ui::serde_json_lite) with the
//! accessors the host calls use, and string quoting for the messages back to JS.

pub use crate::ui::serde_json_lite::{Value as Json, parse};

impl Json {
	pub fn as_str(&self) -> Option<&str> {
		self.str()
	}

	pub fn as_f64(&self) -> Option<f64> {
		self.num()
	}

	pub fn as_bool(&self) -> Option<bool> {
		match self {
			Json::Bool(b) => Some(*b),
			_ => None,
		}
	}
}

/// A JSON string literal.
pub fn quote(s: &str) -> String {
	let mut o = String::with_capacity(s.len() + 2);
	o.push('"');
	for c in s.chars() {
		match c {
			'"' => o.push_str("\\\""),
			'\\' => o.push_str("\\\\"),
			'\n' => o.push_str("\\n"),
			'\r' => o.push_str("\\r"),
			'\t' => o.push_str("\\t"),
			c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
			c => o.push(c),
		}
	}
	o.push('"');
	o
}
