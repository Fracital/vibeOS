// Culture-sensitive string comparison. The TypeScript BCL uses
// String.prototype.localeCompare(b, 'en-US') (ICU root collation); this reproduces its
// order for ASCII exactly (table generated from ICU) with three levels: base letters,
// accents (Latin-1 letters decompose to their base letter), then case with lowercase first.
// Characters outside Latin-1 sort after the letters by code point.

// ICU primary order of printable ASCII; control characters are ignorable
const ORDER: &[u8] = b"\t\n\x0b\x0c\r _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789aAbBcCdDeEfFgGhHiIjJkKlLmMnNoOpPqQrRsStTuUvVwWxXyYzZ";

thread_local! {
	static PRIMARY: [u16; 128] = {
		let mut t = [0u16; 128];
		let mut w = 1u16;
		let mut i = 0;
		while i < ORDER.len() {
			let c = ORDER[i];
			t[c as usize] = w;
			if c.is_ascii_lowercase() {
				t[c.to_ascii_uppercase() as usize] = w;
				i += 1;
			}
			w += 1;
			i += 1;
		}
		t
	};
}

// (primary, secondary accent, tertiary upper) for one UTF-16 unit; None when ignorable
fn key(c: u16) -> Option<(u32, u8, u8)> {
	if c < 128 {
		let p = PRIMARY.with(|t| t[c as usize]);
		if p == 0 {
			return None;
		}
		let upper = (c as u8).is_ascii_uppercase() as u8;
		return Some((p as u32, 0, upper));
	}
	if let Some((base, accent)) = latin1_fold(c) {
		let (p, _, _) = key(base as u16)?;
		let upper = (base as u8).is_ascii_uppercase() as u8;
		return Some((p, accent, upper));
	}
	Some((1000 + c as u32, 0, 0))
}

fn latin1_fold(c: u16) -> Option<(u8, u8)> {
	let (base, accent) = match c {
		0xc0..=0xc5 => (b'A', (c - 0xc0 + 1) as u8),
		0xe0..=0xe5 => (b'a', (c - 0xe0 + 1) as u8),
		0xc7 => (b'C', 7),
		0xe7 => (b'c', 7),
		0xc8..=0xcb => (b'E', (c - 0xc8 + 1) as u8),
		0xe8..=0xeb => (b'e', (c - 0xe8 + 1) as u8),
		0xcc..=0xcf => (b'I', (c - 0xcc + 1) as u8),
		0xec..=0xef => (b'i', (c - 0xec + 1) as u8),
		0xd1 => (b'N', 3),
		0xf1 => (b'n', 3),
		0xd2..=0xd6 => (b'O', (c - 0xd2 + 1) as u8),
		0xf2..=0xf6 => (b'o', (c - 0xf2 + 1) as u8),
		0xd9..=0xdc => (b'U', (c - 0xd9 + 1) as u8),
		0xf9..=0xfc => (b'u', (c - 0xf9 + 1) as u8),
		0xdd => (b'Y', 1),
		0xfd | 0xff => (b'y', if c == 0xfd { 1 } else { 4 }),
		_ => return None,
	};
	Some((base, accent))
}

// localeCompare(a, b, 'en-US', { sensitivity: ignore_case ? 'accent' : 'variant' }) sign
pub fn culture_compare(a: &[u16], b: &[u16], ignore_case: bool) -> i32 {
	let ka: Vec<(u32, u8, u8)> = a.iter().filter_map(|&c| key(c)).collect();
	let kb: Vec<(u32, u8, u8)> = b.iter().filter_map(|&c| key(c)).collect();
	for level in 0..3 {
		if level == 2 && ignore_case {
			break;
		}
		let n = ka.len().min(kb.len());
		for i in 0..n {
			let (x, y) = match level {
				0 => (ka[i].0, kb[i].0),
				1 => (ka[i].1 as u32, kb[i].1 as u32),
				_ => (ka[i].2 as u32, kb[i].2 as u32),
			};
			if x != y {
				return if x < y { -1 } else { 1 };
			}
		}
		if level == 0 && ka.len() != kb.len() {
			return if ka.len() < kb.len() { -1 } else { 1 };
		}
	}
	0
}
