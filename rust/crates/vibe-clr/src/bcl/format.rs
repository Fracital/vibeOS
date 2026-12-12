// .NET Framework number and composite formatting (en-US invariant style), ported from
// src/nt/clr/bcl/format.ts: standard format strings C D E F G N P R X, custom patterns like
// "0.00" and "#,##0", double.ToString() with 15 significant digits, and String.Format holes.

use super::jsnum::*;
use crate::types::Prim;
use crate::value::Value;

fn group_thousands(int_part: &str) -> String {
	let b = int_part.as_bytes();
	let mut out = String::new();
	// regex \B(?=(\d{3})+(?!\d)) on a digit string
	let n = b.len();
	for (i, &c) in b.iter().enumerate() {
		out.push(c as char);
		let rest = n - i - 1;
		if rest > 0 && rest % 3 == 0 && b[i].is_ascii_digit() && b[i + 1..].iter().all(|x| x.is_ascii_digit()) {
			out.push(',');
		}
	}
	out
}

// round-half-away-from-zero to n decimals, as .NET Framework does for F/N
fn to_fixed_away(x: f64, n: usize) -> String {
	if !x.is_finite() {
		return js_num_to_string(x);
	}
	let neg = x < 0.0;
	let ax = x.abs();
	let mut s = to_fixed(ax, n.min(100));
	let precise = js_number(&to_precision(ax, 15));
	let f = 10f64.powi(n as i32);
	if n <= 15 && (precise * f).is_finite() {
		let scaled = precise * f;
		let sign = if scaled > 0.0 { 1.0 } else if scaled < 0.0 { -1.0 } else { 0.0 };
		let r = js_round(scaled + 1e-9 * sign);
		s = to_fixed(r / f, n);
	}
	let is_zero = js_number(&s) == 0.0;
	format!("{}{s}", if neg && !is_zero { "-" } else { "" })
}

pub fn format_double(x: f64, single: bool) -> String {
	if x.is_nan() {
		return "NaN".into();
	}
	if x == f64::INFINITY {
		return "Infinity".into();
	}
	if x == f64::NEG_INFINITY {
		return "-Infinity".into();
	}
	if x == 0.0 {
		return if x.is_sign_negative() { "-0".into() } else { "0".into() };
	}
	let digits: i32 = if single { 7 } else { 15 };
	let e = to_exponential(x, (digits - 1) as usize);
	let ei = e.find('e').unwrap();
	let mut mant = &e[..ei];
	let exp: i32 = e[ei + 1..].parse().unwrap_or(0);
	let neg = mant.starts_with('-');
	if neg {
		mant = &mant[1..];
	}
	let ds = mant.replace('.', "");
	let ds = ds.trim_end_matches('0');
	let ds = if ds.is_empty() { "0" } else { ds };
	if exp >= -5 && exp < digits {
		let out = if exp >= 0 {
			let k = (exp + 1) as usize;
			let mut ip: String = ds.chars().take(k).collect();
			while ip.len() < k {
				ip.push('0');
			}
			let fp: String = ds.chars().skip(k).collect();
			if fp.is_empty() { ip } else { format!("{ip}.{fp}") }
		} else {
			format!("0.{}{ds}", "0".repeat((-exp - 1) as usize))
		};
		return if neg { format!("-{out}") } else { out };
	}
	let m = if ds.len() > 1 { format!("{}.{}", &ds[..1], &ds[1..]) } else { ds.to_string() };
	format!("{}{m}E{}{:02}", if neg { "-" } else { "" }, if exp < 0 { "-" } else { "+" }, exp.abs())
}

fn int_value(v: Value, p: Prim) -> i128 {
	match v {
		Value::I8(x) => {
			if p == Prim::U8 {
				x as u64 as i128
			} else {
				x as i128
			}
		}
		_ => {
			let n = v.f();
			if matches!(p, Prim::U4 | Prim::U) {
				return v.i4() as u32 as i128;
			}
			if n.is_finite() { n.trunc() as i128 } else { 0 }
		}
	}
}

fn is_integral(p: Prim) -> bool {
	!matches!(p, Prim::R4 | Prim::R8)
}

fn num_f(v: Value) -> f64 {
	match v {
		Value::I8(x) => x as f64,
		_ => v.f(),
	}
}

pub fn format_number(v: Value, p: Prim, format: Option<&str>) -> String {
	if p == Prim::Bool {
		return if v.truthy() { "True".into() } else { "False".into() };
	}
	if p == Prim::Char {
		return String::from_utf16_lossy(&[v.i4() as u16]);
	}
	let fmt = format.unwrap_or("").trim();
	if fmt.is_empty() || fmt == "G" || fmt == "g" {
		if is_integral(p) {
			return int_value(v, p).to_string();
		}
		return format_double(num_f(v), p == Prim::R4);
	}
	let b = fmt.as_bytes();
	let std_kind = b[0];
	let rest = &fmt[1..];
	let is_std = b"CcDdEeFfGgNnPpRrXx".contains(&std_kind) && rest.len() <= 2 && rest.bytes().all(|c| c.is_ascii_digit());
	if !is_std {
		let n = if is_integral(p) { int_value(v, p) as f64 } else { num_f(v) };
		return format_custom(n, fmt);
	}
	let prec: i32 = if rest.is_empty() { -1 } else { rest.parse().unwrap() };
	let fl = |v: Value| -> f64 { if is_integral(p) { int_value(v, p) as f64 } else { num_f(v) } };
	match std_kind {
		b'D' | b'd' => {
			let iv = int_value(v, p);
			let s = format!("{:0>w$}", iv.unsigned_abs(), w = prec.max(1) as usize);
			if iv < 0 { format!("-{s}") } else { s }
		}
		b'X' | b'x' => {
			let iv: u64 = match v {
				Value::I8(x) => x as u64,
				_ => {
					let n = v.f();
					let t = if n.is_finite() { n.trunc() as i64 } else { 0 };
					match p {
						Prim::I1 | Prim::U1 => (t as u64) & 0xff,
						Prim::I2 | Prim::U2 => (t as u64) & 0xffff,
						_ => (t as u64) & 0xffff_ffff,
					}
				}
			};
			let s = format!("{:0>w$x}", iv, w = prec.max(1) as usize);
			if std_kind == b'X' { s.to_uppercase() } else { s }
		}
		b'F' | b'f' => to_fixed_away(fl(v), if prec < 0 { 2 } else { prec as usize }),
		b'N' | b'n' => {
			let s = to_fixed_away(fl(v), if prec < 0 { 2 } else { prec as usize });
			let neg = s.starts_with('-');
			let body = if neg { &s[1..] } else { &s[..] };
			let (ip, fp) = match body.split_once('.') {
				Some((a, b)) => (a, Some(b)),
				None => (body, None),
			};
			format!("{}{}{}", if neg { "-" } else { "" }, group_thousands(ip), fp.map(|f| format!(".{f}")).unwrap_or_default())
		}
		b'C' | b'c' => {
			let s = format_number(v, p, Some(&format!("N{}", if prec < 0 { 2 } else { prec })));
			match s.strip_prefix('-') {
				Some(r) => format!("(${r})"),
				None => format!("${s}"),
			}
		}
		b'P' | b'p' => {
			let s = format_number(Value::F(num_f(v) * 100.0), Prim::R8, Some(&format!("N{}", if prec < 0 { 2 } else { prec })));
			format!("{s} %")
		}
		b'E' | b'e' => {
			let n = num_f(v);
			let s = to_exponential(n, if prec < 0 { 6 } else { prec as usize });
			let (mant, ex) = s.split_once('e').unwrap_or((&s, "0"));
			let e: i32 = ex.parse().unwrap_or(0);
			format!("{mant}{}{}{:03}", std_kind as char, if e < 0 { "-" } else { "+" }, e.abs())
		}
		b'G' | b'g' => {
			if is_integral(p) && prec <= 0 {
				return int_value(v, p).to_string();
			}
			let n = num_f(v);
			let s = to_precision(n, if prec <= 0 { 15 } else { prec as usize });
			format_double(js_number(&s), false)
		}
		_ => {
			if is_integral(p) {
				return int_value(v, p).to_string();
			}
			let n = num_f(v);
			let r = format_double(n, p == Prim::R4);
			if js_number(&r) == n {
				return r;
			}
			let s = js_num_to_string(n);
			match s.rfind('e') {
				Some(i) => {
					let (sign, d) = s[i + 1..].split_at(1);
					format!("{}E{sign}{:0>2}", &s[..i], d)
				}
				None => s,
			}
		}
	}
}

// custom numeric format strings: 0 # . , % and literal text, with ; sections
pub fn format_custom(n: f64, fmt: &str) -> String {
	let sections: Vec<&str> = fmt.split(';').collect();
	let mut section = sections[0];
	let mut value = n;
	if n < 0.0 && sections.len() > 1 {
		section = sections[1];
		value = -n;
	} else if n == 0.0 && sections.len() > 2 {
		section = sections[2];
	}
	let mut percent = false;
	let mut pattern = String::new();
	let mut prefix = String::new();
	let mut suffix = String::new();
	let mut seen_digit = false;
	let cs: Vec<char> = section.chars().collect();
	let mut i = 0;
	while i < cs.len() {
		let c = cs[i];
		if c == '\'' || c == '"' {
			let end = cs[i + 1..].iter().position(|&x| x == c).map(|p| p + i + 1);
			let lit: String = cs[i + 1..end.unwrap_or(cs.len())].iter().collect();
			if seen_digit {
				suffix.push_str(&lit);
			} else {
				prefix.push_str(&lit);
			}
			i = end.map(|e| e + 1).unwrap_or(cs.len());
			continue;
		}
		if c == '\\' {
			let lit: String = cs.get(i + 1).map(|c| c.to_string()).unwrap_or_default();
			if seen_digit {
				suffix.push_str(&lit);
			} else {
				prefix.push_str(&lit);
			}
			i += 2;
			continue;
		}
		if "0#.,".contains(c) {
			pattern.push(c);
			seen_digit = true;
			i += 1;
			continue;
		}
		if c == '%' {
			percent = true;
		}
		if seen_digit {
			suffix.push(c);
		} else {
			prefix.push(c);
		}
		i += 1;
	}
	if percent {
		value *= 100.0;
	}
	let (int_pat, frac_pat) = match pattern.find('.') {
		Some(d) => (&pattern[..d], &pattern[d + 1..]),
		None => (&pattern[..], ""),
	};
	let ib = int_pat.as_bytes();
	let grouping = (1..ib.len().saturating_sub(1)).any(|k| ib[k] == b',' && (ib[k - 1] == b'0' || ib[k - 1] == b'#') && (ib[k + 1] == b'0' || ib[k + 1] == b'#'));
	let min_int = int_pat.chars().filter(|&c| c == '0').count();
	let max_frac = frac_pat.chars().filter(|&c| c != ',').count();
	let min_frac = frac_pat.chars().filter(|&c| c == '0').count();
	let neg = value < 0.0 && sections.len() == 1;
	let s = to_fixed_away(value.abs(), max_frac);
	let (ip0, fp0) = match s.split_once('.') {
		Some((a, b)) => (a.to_string(), b.to_string()),
		None => (s.clone(), String::new()),
	};
	let mut ip = if ip0 == "0" && min_int == 0 { String::new() } else { ip0 };
	while ip.len() < min_int {
		ip.insert(0, '0');
	}
	let mut fp = fp0;
	while fp.len() > min_frac && fp.ends_with('0') {
		fp.pop();
	}
	if grouping {
		ip = group_thousands(&ip);
	}
	let mut s = if !fp.is_empty() { format!("{ip}.{fp}") } else { ip };
	if s.is_empty() {
		s = "0".into();
	}
	let is_zero = js_number(&s.replace(',', "")) == 0.0;
	format!("{}{prefix}{s}{suffix}", if neg && !is_zero { "-" } else { "" })
}

pub enum Part {
	Lit(Vec<u16>),
	Hole { index: usize, align: i32, format: Option<Vec<u16>> },
}

// parses a composite format string into literal text and argument holes
pub fn parse_composite(fmt: &[u16]) -> Result<Vec<Part>, ()> {
	let mut out = Vec::new();
	let mut lit = Vec::new();
	let mut i = 0;
	let o = b'{' as u16;
	let c_ = b'}' as u16;
	while i < fmt.len() {
		let c = fmt[i];
		if c == o {
			if fmt.get(i + 1) == Some(&o) {
				lit.push(o);
				i += 2;
				continue;
			}
			let end = fmt[i..].iter().position(|&x| x == c_).map(|p| p + i).ok_or(())?;
			let body = String::from_utf16_lossy(&fmt[i + 1..end]);
			let (head, format) = match body.find(':') {
				Some(k) => (body[..k].to_string(), Some(fmt[i + 1 + body[..k].encode_utf16().count() + 1..end].to_vec())),
				None => (body.clone(), None),
			};
			let (idx_s, align_s) = match head.split_once(',') {
				Some((a, b)) => (a.trim().to_string(), Some(b.trim().to_string())),
				None => (head.trim().to_string(), None),
			};
			if idx_s.is_empty() || !idx_s.bytes().all(|b| b.is_ascii_digit()) {
				return Err(());
			}
			let align = match align_s {
				Some(a) => {
					let ok = !a.is_empty() && a.trim_start_matches('-').bytes().all(|b| b.is_ascii_digit()) && a.trim_start_matches('-').len() == a.len() - (a.starts_with('-') as usize) && !a.trim_start_matches('-').is_empty();
					if !ok {
						return Err(());
					}
					a.parse().map_err(|_| ())?
				}
				None => 0,
			};
			if !lit.is_empty() {
				out.push(Part::Lit(std::mem::take(&mut lit)));
			}
			out.push(Part::Hole { index: idx_s.parse().map_err(|_| ())?, align, format });
			i = end + 1;
			continue;
		}
		if c == c_ {
			if fmt.get(i + 1) == Some(&c_) {
				lit.push(c_);
				i += 2;
				continue;
			}
			return Err(());
		}
		lit.push(c);
		i += 1;
	}
	if !lit.is_empty() {
		out.push(Part::Lit(lit));
	}
	Ok(out)
}

pub fn align_text(s: Vec<u16>, align: i32) -> Vec<u16> {
	let w = align.unsigned_abs() as usize;
	if s.len() >= w || align == 0 {
		return s;
	}
	let pad = vec![b' ' as u16; w - s.len()];
	if align > 0 { [pad, s].concat() } else { [s, pad].concat() }
}

// Int32.Parse with NumberStyles.Integer semantics
pub fn parse_int_strict(s: &str) -> Option<i128> {
	let t = js_trim(s);
	let body = t.strip_prefix('+').or_else(|| t.strip_prefix('-')).unwrap_or(&t);
	if body.is_empty() || !body.bytes().all(|b| b.is_ascii_digit()) || body.len() > 38 {
		return None;
	}
	t.parse::<i128>().ok()
}

pub fn parse_float_strict(s: &str) -> Option<f64> {
	let t: String = js_trim(s).chars().filter(|&c| c != ',').collect();
	if is_decimal_literal(&t) {
		return Some(js_number(&t));
	}
	match t.as_str() {
		"NaN" => Some(f64::NAN),
		"Infinity" | "+Infinity" => Some(f64::INFINITY),
		"-Infinity" => Some(f64::NEG_INFINITY),
		_ => None,
	}
}

// ^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$
fn is_decimal_literal(t: &str) -> bool {
	let b = t.as_bytes();
	let mut i = 0;
	if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
		i += 1;
	}
	let d0 = i;
	while i < b.len() && b[i].is_ascii_digit() {
		i += 1;
	}
	let int_digits = i - d0;
	if int_digits > 0 {
		if i < b.len() && b[i] == b'.' {
			i += 1;
			while i < b.len() && b[i].is_ascii_digit() {
				i += 1;
			}
		}
	} else {
		if i >= b.len() || b[i] != b'.' {
			return false;
		}
		i += 1;
		let f0 = i;
		while i < b.len() && b[i].is_ascii_digit() {
			i += 1;
		}
		if i == f0 {
			return false;
		}
	}
	if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
		i += 1;
		if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
			i += 1;
		}
		let e0 = i;
		while i < b.len() && b[i].is_ascii_digit() {
			i += 1;
		}
		if i == e0 {
			return false;
		}
	}
	i == b.len()
}

// JS whitespace (\s and String.prototype.trim)
pub fn is_js_space(c: u32) -> bool {
	matches!(c, 0x09..=0x0d | 0x20 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff)
}

pub fn js_trim(s: &str) -> String {
	s.trim_matches(|c: char| is_js_space(c as u32)).to_string()
}
