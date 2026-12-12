// ECMAScript number formatting (Number.prototype.toString, toFixed, toExponential,
// toPrecision) and parsing helpers. The TypeScript BCL formats through these JS primitives,
// so their exact rounding (ties go to the larger magnitude, on the exact binary value) is
// reproduced from an exact decimal expansion of the double.

// exact decimal expansion: value = 0.d1 d2 ... dn x 10^point, no leading or trailing zeros
pub fn exact_decimal(x: f64) -> (Vec<u8>, i32) {
	let x = x.abs();
	if x == 0.0 {
		return (Vec::new(), 0);
	}
	let bits = x.to_bits();
	let exp = ((bits >> 52) & 0x7ff) as i32;
	let frac = bits & ((1u64 << 52) - 1);
	let (mant, e2) = if exp == 0 { (frac, -1074) } else { (frac | (1u64 << 52), exp - 1075) };
	// big number in base 1e9, little endian
	let mut limbs: Vec<u64> = vec![mant % 1_000_000_000, (mant / 1_000_000_000) % 1_000_000_000, mant / 1_000_000_000_000_000_000];
	let mul = |limbs: &mut Vec<u64>, k: u64| {
		let mut carry = 0u64;
		for l in limbs.iter_mut() {
			let v = *l * k + carry;
			*l = v % 1_000_000_000;
			carry = v / 1_000_000_000;
		}
		while carry > 0 {
			limbs.push(carry % 1_000_000_000);
			carry /= 1_000_000_000;
		}
	};
	let mut dec_shift = 0i32;
	if e2 >= 0 {
		let mut e = e2;
		while e >= 29 {
			mul(&mut limbs, 1 << 29);
			e -= 29;
		}
		if e > 0 {
			mul(&mut limbs, 1 << e);
		}
	} else {
		// m / 2^k = m * 5^k / 10^k
		let mut k = -e2;
		dec_shift = -k;
		while k >= 13 {
			mul(&mut limbs, 1_220_703_125);
			k -= 13;
		}
		if k > 0 {
			mul(&mut limbs, 5u64.pow(k as u32));
		}
	}
	while limbs.len() > 1 && *limbs.last().unwrap() == 0 {
		limbs.pop();
	}
	let mut s = String::new();
	let n = limbs.len();
	s.push_str(&limbs[n - 1].to_string());
	for i in (0..n - 1).rev() {
		s.push_str(&format!("{:09}", limbs[i]));
	}
	let mut digits: Vec<u8> = s.bytes().map(|b| b - b'0').collect();
	let point = digits.len() as i32 + dec_shift;
	while digits.last() == Some(&0) {
		digits.pop();
	}
	(digits, point)
}

// rounds an exact expansion to `keep` digits (ties away from zero); returns digits and point
fn round_digits(mut digits: Vec<u8>, mut point: i32, keep: i32) -> (Vec<u8>, i32) {
	if keep < 0 {
		return (Vec::new(), point);
	}
	let keep = keep as usize;
	if digits.len() <= keep {
		digits.resize(keep, 0);
		return (digits, point);
	}
	let up = digits[keep] >= 5;
	digits.truncate(keep);
	if up {
		let mut i = keep;
		loop {
			if i == 0 {
				digits.insert(0, 1);
				digits.truncate(keep.max(1));
				point += 1;
				break;
			}
			i -= 1;
			if digits[i] == 9 {
				digits[i] = 0;
			} else {
				digits[i] += 1;
				break;
			}
		}
	}
	(digits, point)
}

fn ds(d: &[u8]) -> String {
	d.iter().map(|b| (b'0' + b) as char).collect()
}

// shortest round-trip digits: (digits, point) with value = 0.digits x 10^point
fn shortest(x: f64) -> (String, i32) {
	let s = format!("{:e}", x.abs());
	let (m, e) = s.split_once('e').unwrap();
	let e: i32 = e.parse().unwrap();
	let digits: String = m.chars().filter(|c| *c != '.').collect();
	let digits = digits.trim_end_matches('0').to_string();
	let digits = if digits.is_empty() { "0".to_string() } else { digits };
	(digits, e + 1)
}

// Number.prototype.toString()
pub fn js_num_to_string(x: f64) -> String {
	if x.is_nan() {
		return "NaN".into();
	}
	if x == 0.0 {
		return "0".into();
	}
	if x.is_infinite() {
		return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
	}
	let sign = if x < 0.0 { "-" } else { "" };
	let (d, n) = shortest(x);
	let k = d.len() as i32;
	let body = if k <= n && n <= 21 {
		format!("{d}{}", "0".repeat((n - k) as usize))
	} else if 0 < n && n <= 21 {
		format!("{}.{}", &d[..n as usize], &d[n as usize..])
	} else if -6 < n && n <= 0 {
		format!("0.{}{d}", "0".repeat((-n) as usize))
	} else {
		let e = n - 1;
		let es = if e < 0 { format!("-{}", -e) } else { format!("+{e}") };
		if k == 1 { format!("{d}e{es}") } else { format!("{}.{}e{es}", &d[..1], &d[1..]) }
	};
	format!("{sign}{body}")
}

// Number.prototype.toFixed(f)
pub fn to_fixed(x: f64, f: usize) -> String {
	if !x.is_finite() {
		return js_num_to_string(x);
	}
	if x.abs() >= 1e21 {
		return js_num_to_string(x);
	}
	let neg = x < 0.0;
	let (digits, point) = exact_decimal(x);
	let (d, p) = round_digits(digits, point, point + f as i32);
	// value = 0.d x 10^p with p + f digits after rounding
	let mut int_part = String::new();
	let mut frac = String::new();
	let all = ds(&d);
	if p > 0 {
		let pu = p as usize;
		if all.len() >= pu {
			int_part.push_str(&all[..pu]);
			frac.push_str(&all[pu..]);
		} else {
			int_part.push_str(&all);
			int_part.push_str(&"0".repeat(pu - all.len()));
		}
	} else {
		frac.push_str(&"0".repeat((-p) as usize));
		frac.push_str(&all);
	}
	if int_part.is_empty() {
		int_part.push('0');
	}
	let int_part = {
		let t = int_part.trim_start_matches('0');
		if t.is_empty() { "0".to_string() } else { t.to_string() }
	};
	frac.truncate(f);
	while frac.len() < f {
		frac.push('0');
	}
	let zero = int_part == "0" && frac.chars().all(|c| c == '0');
	let s = if f > 0 { format!("{int_part}.{frac}") } else { int_part };
	if neg && !zero { format!("-{s}") } else { s }
}

// Number.prototype.toExponential(f)
pub fn to_exponential(x: f64, f: usize) -> String {
	if !x.is_finite() {
		return js_num_to_string(x);
	}
	let neg = x < 0.0;
	let (d, e) = if x == 0.0 {
		(vec![0u8; f + 1], 0)
	} else {
		let (digits, point) = exact_decimal(x);
		let (d, p) = round_digits(digits, point, f as i32 + 1);
		(d, p - 1)
	};
	let s = ds(&d);
	let m = if f > 0 { format!("{}.{}", &s[..1], &s[1..]) } else { s[..1].to_string() };
	let es = if e < 0 { format!("-{}", -e) } else { format!("+{e}") };
	format!("{}{m}e{es}", if neg { "-" } else { "" })
}

// Number.prototype.toPrecision(p)
pub fn to_precision(x: f64, p: usize) -> String {
	if !x.is_finite() {
		return js_num_to_string(x);
	}
	let neg = x < 0.0;
	let sign = if neg { "-" } else { "" };
	if x == 0.0 {
		return if p > 1 { format!("0.{}", "0".repeat(p - 1)) } else { "0".into() };
	}
	let (digits, point) = exact_decimal(x);
	let (d, pt) = round_digits(digits, point, p as i32);
	let e = pt - 1;
	let s = ds(&d);
	if e < -6 || e >= p as i32 {
		let m = if p > 1 { format!("{}.{}", &s[..1], &s[1..]) } else { s[..1].to_string() };
		let es = if e < 0 { format!("-{}", -e) } else { format!("+{e}") };
		return format!("{sign}{m}e{es}");
	}
	if e >= 0 {
		let eu = e as usize + 1;
		if eu >= s.len() {
			return format!("{sign}{s}");
		}
		return format!("{sign}{}.{}", &s[..eu], &s[eu..]);
	}
	format!("{sign}0.{}{s}", "0".repeat((-e - 1) as usize))
}

// Math.round
pub fn js_round(x: f64) -> f64 {
	if !x.is_finite() || x.fract() == 0.0 {
		return x;
	}
	let f = x.floor();
	let r = if x - f >= 0.5 { f + 1.0 } else { f };
	if r == 0.0 && x < 0.0 { -0.0 } else { r }
}

// Number(str) for the forms the BCL passes in (already validated decimal text)
pub fn js_number(s: &str) -> f64 {
	let t = s.trim();
	if t.is_empty() {
		return 0.0;
	}
	match t {
		"Infinity" | "+Infinity" => return f64::INFINITY,
		"-Infinity" => return f64::NEG_INFINITY,
		_ => {}
	}
	if let Some(h) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
		return u64::from_str_radix(h, 16).map(|v| v as f64).unwrap_or(f64::NAN);
	}
	t.parse::<f64>().unwrap_or(f64::NAN)
}

// parseInt(str, radix)
pub fn js_parse_int(s: &str, radix: i32) -> f64 {
	let t = s.trim_start();
	let (neg, t) = match t.strip_prefix('-') {
		Some(r) => (true, r),
		None => (false, t.strip_prefix('+').unwrap_or(t)),
	};
	let mut radix = radix;
	let mut t = t;
	if radix == 0 || radix == 16 {
		if let Some(r) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
			t = r;
			radix = 16;
		}
	}
	if radix == 0 {
		radix = 10;
	}
	if !(2..=36).contains(&radix) {
		return f64::NAN;
	}
	let mut v = 0f64;
	let mut any = false;
	for c in t.chars() {
		match c.to_digit(radix as u32) {
			Some(d) => {
				v = v * radix as f64 + d as f64;
				any = true;
			}
			None => break,
		}
	}
	if !any {
		return f64::NAN;
	}
	if neg { -v } else { v }
}
