//! The JavaScript string semantics the HTTP proxy of wispNet.ts depends on, so a request
//! parses and a response serializes to the same bytes as in the browser: TextDecoder('latin1')
//! (which the Encoding Standard maps to windows-1252), String.prototype.trim, parseInt and
//! the WHATWG URL host parser, reduced to what the proxy reads from it (the host name).

/// windows-1252 bytes 0x80-0x9F. The five undefined bytes decode to the C1 control of the
/// same value, as the Encoding Standard index does.
const CP1252_HIGH: [u16; 32] = [
	0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008D, 0x017D, 0x008F, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x009D, 0x017E, 0x0178,
];

/// new TextDecoder('latin1').decode(bytes).
pub fn decode_latin1(b: &[u8]) -> String {
	b.iter()
		.map(|&c| {
			let u = if (0x80..0xA0).contains(&c) { CP1252_HIGH[(c - 0x80) as usize] } else { c as u16 };
			char::from_u32(u as u32).unwrap_or('\u{FFFD}')
		})
		.collect()
}

/// JS WhiteSpace and LineTerminator, the set trim(), \s and parseInt skip.
pub fn js_space(c: char) -> bool {
	matches!(c, '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

pub fn js_trim(s: &str) -> &str {
	s.trim_matches(js_space)
}

/// Number.parseInt(s, 10), NaN as None. Large values lose precision the way a double does.
pub fn js_parse_int(s: &str) -> Option<f64> {
	let t = s.trim_start_matches(js_space);
	let (neg, digits) = match t.as_bytes().first() {
		Some(b'-') => (true, &t[1..]),
		Some(b'+') => (false, &t[1..]),
		_ => (false, t),
	};
	let run: String = digits.chars().take_while(|c| c.is_ascii_digit()).collect();
	if run.is_empty() {
		return None;
	}
	// the decimal string through f64's parser rounds like V8's parseInt
	let v: f64 = run.parse().ok()?;
	Some(if neg { -v } else { v })
}

/// ToInt32 of a double, for `port & 0xFFFF` on a parseInt result.
pub fn js_to_int32(v: f64) -> i32 {
	if !v.is_finite() {
		return 0;
	}
	let t = v.trunc();
	let m = t.rem_euclid(4294967296.0);
	(m as u64 as u32) as i32
}

/// String.prototype.toLowerCase for the Latin-1 range String.fromCharCode(byte) produces.
pub fn latin1_lower(b: u8) -> char {
	let c = b as u32;
	let l = if (0x41..=0x5A).contains(&c) || ((0xC0..=0xDE).contains(&c) && c != 0xD7) { c + 0x20 } else { c };
	char::from_u32(l).unwrap()
}

/// JS string length in UTF-16 code units and the code units themselves.
pub fn utf16(s: &str) -> Vec<u16> {
	s.encode_utf16().collect()
}

/// Splits on `/,\s*(?=[^;,=\s]+=)/` (fetch joins repeated Set-Cookie headers with ", ").
pub fn split_set_cookie(val: &str) -> Vec<String> {
	let chars: Vec<char> = val.chars().collect();
	let mut out = Vec::new();
	let mut cur = String::new();
	let mut i = 0;
	while i < chars.len() {
		if chars[i] == ',' {
			let mut j = i + 1;
			while j < chars.len() && js_space(chars[j]) {
				j += 1;
			}
			let mut k = j;
			while k < chars.len() && !matches!(chars[k], ';' | ',' | '=') && !js_space(chars[k]) {
				k += 1;
			}
			if k > j && k < chars.len() && chars[k] == '=' {
				out.push(std::mem::take(&mut cur));
				i = j;
				continue;
			}
		}
		cur.push(chars[i]);
		i += 1;
	}
	out.push(cur);
	out
}

/// `/^([A-Z]+)\s+(\S+)\s+HTTP\/1\.[01]$/i` on a trimmed request line: (method, target).
pub fn parse_request_line(line: &str) -> Option<(String, String)> {
	let mut parts = Vec::new();
	let mut cur = String::new();
	for c in line.chars() {
		if js_space(c) {
			if !cur.is_empty() {
				parts.push(std::mem::take(&mut cur));
			}
		} else {
			cur.push(c);
		}
	}
	if !cur.is_empty() {
		parts.push(cur);
	}
	// leading or doubled whitespace never makes an empty token in the regex either
	if parts.len() != 3 || line.starts_with(js_space) {
		return None;
	}
	if parts[0].is_empty() || !parts[0].chars().all(|c| c.is_ascii_alphabetic()) {
		return None;
	}
	let v = parts[2].as_bytes();
	if v.len() != 8 || !v[..7].eq_ignore_ascii_case(b"HTTP/1.") || !(v[7] == b'0' || v[7] == b'1') {
		return None;
	}
	Some((parts[0].clone(), parts[1].clone()))
}

/// The hostname `new URL(url)` reports for an http(s) URL, or None where the constructor
/// throws. Covers the WHATWG host rules a guest can reach: tab and newline removal, any
/// mix of slashes after the scheme, userinfo, port validation, percent-decoding, forbidden
/// domain code points and IPv4 numbers in every radix. Non-ASCII names are accepted as is
/// (the caller only compares against ASCII names, which a punycoded name never equals).
pub fn url_hostname(url: &str) -> Option<String> {
	let s: String = url.chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect();
	let s = s.trim_matches(|c: char| c <= ' ');
	let colon = s.find(':')?;
	let scheme = s[..colon].to_ascii_lowercase();
	if scheme != "http" && scheme != "https" {
		return None;
	}
	let rest = s[colon + 1..].trim_start_matches(['/', '\\']);
	let end = rest.find(['/', '\\', '?', '#']).unwrap_or(rest.len());
	let auth = &rest[..end];
	let hostport = match auth.rfind('@') {
		Some(i) => &auth[i + 1..],
		None => auth,
	};
	let (host, port) = if hostport.starts_with('[') {
		let close = hostport.find(']')?;
		(&hostport[..=close], &hostport[close + 1..])
	} else {
		match hostport.find(':') {
			Some(i) => (&hostport[..i], &hostport[i..]),
			None => (hostport, ""),
		}
	};
	if !port.is_empty() {
		let p = port.strip_prefix(':')?;
		if !p.chars().all(|c| c.is_ascii_digit()) {
			return None;
		}
		if !p.is_empty() && p.trim_start_matches('0').len() > 5 {
			return None;
		}
		if !p.is_empty() && p.parse::<u32>().ok()? > 65535 {
			return None;
		}
	}
	if host.is_empty() {
		return None;
	}
	if host.starts_with('[') {
		// IPv6 literal: the proxy never compares these, any well formed one is accepted
		return Some(host.to_ascii_lowercase());
	}
	let decoded = percent_decode(host);
	let domain = String::from_utf8(decoded).ok()?;
	let lower: String = domain.chars().map(|c| c.to_ascii_lowercase()).collect();
	for c in lower.chars() {
		if (c as u32) <= 0x20 || matches!(c, '#' | '%' | '/' | ':' | '<' | '>' | '?' | '@' | '[' | '\\' | ']' | '^' | '|' | '\u{7F}') {
			return None;
		}
	}
	if ends_in_number(&lower) {
		return parse_ipv4(&lower);
	}
	Some(lower)
}

fn percent_decode(s: &str) -> Vec<u8> {
	let b = s.as_bytes();
	let mut out = Vec::with_capacity(b.len());
	let mut i = 0;
	while i < b.len() {
		if b[i] == b'%' && i + 2 < b.len() {
			let h = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|x| u8::from_str_radix(x, 16).ok());
			if let Some(v) = h {
				out.push(v);
				i += 3;
				continue;
			}
		}
		out.push(b[i]);
		i += 1;
	}
	out
}

fn ipv4_number(part: &str) -> Option<u64> {
	if part.is_empty() {
		return None;
	}
	let (digits, radix) = if part.len() >= 2 && (part.starts_with("0x") || part.starts_with("0X")) {
		(&part[2..], 16)
	} else if part.len() >= 2 && part.starts_with('0') {
		(&part[1..], 8)
	} else {
		(part, 10)
	};
	if digits.is_empty() {
		return Some(0);
	}
	let mut v: u64 = 0;
	for c in digits.chars() {
		let d = c.to_digit(radix)? as u64;
		v = v.saturating_mul(radix as u64).saturating_add(d);
	}
	Some(v)
}

fn ends_in_number(host: &str) -> bool {
	let mut parts: Vec<&str> = host.split('.').collect();
	if parts.last() == Some(&"") {
		if parts.len() == 1 {
			return false;
		}
		parts.pop();
	}
	let last = parts.last().copied().unwrap_or("");
	if !last.is_empty() && last.chars().all(|c| c.is_ascii_digit()) {
		return true;
	}
	ipv4_number(last).is_some() && (last.starts_with("0x") || last.starts_with("0X"))
}

fn parse_ipv4(host: &str) -> Option<String> {
	let mut parts: Vec<&str> = host.split('.').collect();
	if parts.last() == Some(&"") && parts.len() > 1 {
		parts.pop();
	}
	if parts.len() > 4 {
		return None;
	}
	let nums: Vec<u64> = parts.iter().map(|p| ipv4_number(p)).collect::<Option<Vec<_>>>()?;
	let n = nums.len();
	if nums[..n - 1].iter().any(|&x| x > 255) {
		return None;
	}
	if nums[n - 1] >= 256u64.pow((5 - n) as u32) {
		return None;
	}
	let mut ip = nums[n - 1];
	for (i, &x) in nums[..n - 1].iter().enumerate() {
		ip += x << (8 * (3 - i));
	}
	Some(format!("{}.{}.{}.{}", (ip >> 24) & 0xFF, (ip >> 16) & 0xFF, (ip >> 8) & 0xFF, ip & 0xFF))
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn hosts_parse_like_whatwg_url() {
		assert_eq!(url_hostname("http://10.0.2.2:8080/").as_deref(), Some("10.0.2.2"));
		assert_eq!(url_hostname("http://VibeOS.Local/x").as_deref(), Some("vibeos.local"));
		assert_eq!(url_hostname("http://0x0a.0.2.2/").as_deref(), Some("10.0.2.2"));
		assert_eq!(url_hostname("http://167772674/").as_deref(), Some("10.0.2.2"));
		assert_eq!(url_hostname("http://10.0.2.02/").as_deref(), Some("10.0.2.2"));
		assert_eq!(url_hostname("http://u:p@proxy:99/").as_deref(), Some("proxy"));
		assert_eq!(url_hostname("http:///\\\\example.com/").as_deref(), Some("example.com"));
		assert_eq!(url_hostname("http://bad host/"), None);
		assert_eq!(url_hostname("http://x:99999/"), None);
		assert_eq!(url_hostname("http:///"), None);
		assert_eq!(url_hostname("http://1.2.3.256/"), None);
	}

	#[test]
	fn request_line_matches_the_regex() {
		assert_eq!(parse_request_line("get http://a/ HTTP/1.0"), Some(("get".into(), "http://a/".into())));
		assert_eq!(parse_request_line("GET /  http/1.1"), Some(("GET".into(), "/".into())));
		assert_eq!(parse_request_line("GET / HTTP/2.0"), None);
		assert_eq!(parse_request_line("G3T / HTTP/1.1"), None);
		assert_eq!(parse_request_line("GET a b HTTP/1.1"), None);
	}

	#[test]
	fn set_cookie_split() {
		assert_eq!(split_set_cookie("a=1; Expires=Wed, 21 Oct 2015 07:28:00 GMT, b=2"), vec!["a=1; Expires=Wed, 21 Oct 2015 07:28:00 GMT", "b=2"]);
		assert_eq!(split_set_cookie("x,y"), vec!["x,y"]);
	}
}
