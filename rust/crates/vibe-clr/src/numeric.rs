// CIL arithmetic, comparison and conversion semantics over the value encoding in value.rs,
// matching src/nt/clr/numeric.ts. Faults come back as NumFault so the interpreter can raise
// DivideByZeroException / OverflowException objects.

use crate::value::{js_to_int32, Value};

// stack kinds
pub const K_I4: u8 = 1;
pub const K_I8: u8 = 2;
pub const K_F: u8 = 3;
pub const K_O: u8 = 4;
pub const K_REF: u8 = 5;
pub const K_VT: u8 = 6;

pub mod bop {
	pub const ADD: u8 = 0;
	pub const SUB: u8 = 1;
	pub const MUL: u8 = 2;
	pub const DIV: u8 = 3;
	pub const DIV_UN: u8 = 4;
	pub const REM: u8 = 5;
	pub const REM_UN: u8 = 6;
	pub const AND: u8 = 7;
	pub const OR: u8 = 8;
	pub const XOR: u8 = 9;
	pub const SHL: u8 = 10;
	pub const SHR: u8 = 11;
	pub const SHR_UN: u8 = 12;
	pub const ADD_OVF: u8 = 13;
	pub const ADD_OVF_UN: u8 = 14;
	pub const MUL_OVF: u8 = 15;
	pub const MUL_OVF_UN: u8 = 16;
	pub const SUB_OVF: u8 = 17;
	pub const SUB_OVF_UN: u8 = 18;
}

pub mod cmpk {
	pub const EQ: u8 = 0;
	pub const GE: u8 = 1;
	pub const GT: u8 = 2;
	pub const LE: u8 = 3;
	pub const LT: u8 = 4;
	pub const NE_UN: u8 = 5;
	pub const GE_UN: u8 = 6;
	pub const GT_UN: u8 = 7;
	pub const LE_UN: u8 = 8;
	pub const LT_UN: u8 = 9;
}

pub mod cv {
	pub const I1: u8 = 0;
	pub const U1: u8 = 1;
	pub const I2: u8 = 2;
	pub const U2: u8 = 3;
	pub const I4: u8 = 4;
	pub const U4: u8 = 5;
	pub const I8: u8 = 6;
	pub const U8: u8 = 7;
	pub const R4: u8 = 8;
	pub const R8: u8 = 9;
	pub const I: u8 = 10;
	pub const U: u8 = 11;
	pub const R_UN: u8 = 12;
}

#[derive(Clone, Copy, Debug)]
pub enum NumFault {
	Div0,
	Overflow,
	Arith,
}

pub fn combine(a: u8, b: u8) -> u8 {
	if a == K_F || b == K_F {
		return K_F;
	}
	if a == K_I8 || b == K_I8 {
		return K_I8;
	}
	if a == K_REF || b == K_REF {
		return K_REF;
	}
	if a == K_O || b == K_O {
		return K_O;
	}
	K_I4
}

fn is_num(v: Value) -> bool {
	matches!(v, Value::I4(_) | Value::F(_))
}

// TS big(v): bigint as is, numbers truncated
#[inline]
fn big(v: Value) -> i64 {
	match v {
		Value::I8(x) => x,
		Value::I4(x) => x as i64,
		Value::F(x) => {
			if x.is_finite() {
				x.trunc() as i64
			} else {
				0
			}
		}
		_ => 0,
	}
}

// TS num(v) | 0
#[inline]
fn n32(v: Value) -> i32 {
	match v {
		Value::I4(x) => x,
		Value::I8(x) => x as i32,
		Value::F(x) => js_to_int32(x),
		_ => 0,
	}
}

#[inline]
fn fnum(v: Value) -> f64 {
	match v {
		Value::F(x) => x,
		Value::I4(x) => x as f64,
		Value::I8(x) => x as f64,
		Value::Null => 0.0,
		_ => f64::NAN,
	}
}

#[inline]
pub fn binop(op: u8, kind: u8, a: Value, b: Value) -> Result<Value, NumFault> {
	use bop::*;
	if kind == K_F {
		let (x, y) = (fnum(a), fnum(b));
		return Ok(Value::F(match op {
			ADD | ADD_OVF | ADD_OVF_UN => x + y,
			SUB | SUB_OVF | SUB_OVF_UN => x - y,
			MUL | MUL_OVF | MUL_OVF_UN => x * y,
			DIV | DIV_UN => x / y,
			REM | REM_UN => x % y,
			_ => return Err(NumFault::Arith),
		}));
	}
	if kind == K_I8 {
		let x = big(a);
		match op {
			SHL => return Ok(Value::I8(x.wrapping_shl((n32(b) & 63) as u32))),
			SHR => return Ok(Value::I8(x >> (n32(b) & 63))),
			SHR_UN => return Ok(Value::I8(((x as u64) >> (n32(b) & 63)) as i64)),
			_ => {}
		}
		let y = big(b);
		return Ok(Value::I8(match op {
			ADD => x.wrapping_add(y),
			SUB => x.wrapping_sub(y),
			MUL => x.wrapping_mul(y),
			DIV => {
				if y == 0 {
					return Err(NumFault::Div0);
				}
				if x == i64::MIN && y == -1 {
					return Err(NumFault::Overflow);
				}
				x / y
			}
			DIV_UN => {
				if y == 0 {
					return Err(NumFault::Div0);
				}
				((x as u64) / (y as u64)) as i64
			}
			REM => {
				if y == 0 {
					return Err(NumFault::Div0);
				}
				if y == -1 {
					0
				} else {
					x % y
				}
			}
			REM_UN => {
				if y == 0 {
					return Err(NumFault::Div0);
				}
				((x as u64) % (y as u64)) as i64
			}
			AND => x & y,
			OR => x | y,
			XOR => x ^ y,
			ADD_OVF => x.checked_add(y).ok_or(NumFault::Overflow)?,
			SUB_OVF => x.checked_sub(y).ok_or(NumFault::Overflow)?,
			MUL_OVF => x.checked_mul(y).ok_or(NumFault::Overflow)?,
			ADD_OVF_UN => (x as u64).checked_add(y as u64).ok_or(NumFault::Overflow)? as i64,
			SUB_OVF_UN => (x as u64).checked_sub(y as u64).ok_or(NumFault::Overflow)? as i64,
			MUL_OVF_UN => (x as u64).checked_mul(y as u64).ok_or(NumFault::Overflow)? as i64,
			_ => return Err(NumFault::Arith),
		}));
	}
	if kind == K_REF || kind == K_O {
		// pointer arithmetic on managed references is not modelled; keep the reference
		if !is_num(a) {
			return Ok(a);
		}
		if !is_num(b) {
			return Ok(b);
		}
	}
	let x = n32(a);
	let y = n32(b);
	Ok(Value::I4(match op {
		ADD => x.wrapping_add(y),
		SUB => x.wrapping_sub(y),
		MUL => x.wrapping_mul(y),
		DIV => {
			if y == 0 {
				return Err(NumFault::Div0);
			}
			if x == i32::MIN && y == -1 {
				return Err(NumFault::Overflow);
			}
			x / y
		}
		DIV_UN => {
			if y == 0 {
				return Err(NumFault::Div0);
			}
			((x as u32) / (y as u32)) as i32
		}
		REM => {
			if y == 0 {
				return Err(NumFault::Div0);
			}
			if y == -1 {
				0
			} else {
				x % y
			}
		}
		REM_UN => {
			if y == 0 {
				return Err(NumFault::Div0);
			}
			((x as u32) % (y as u32)) as i32
		}
		AND => x & y,
		OR => x | y,
		XOR => x ^ y,
		SHL => x.wrapping_shl((y & 31) as u32),
		SHR => x >> (y & 31),
		SHR_UN => ((x as u32) >> (y & 31)) as i32,
		ADD_OVF => x.checked_add(y).ok_or(NumFault::Overflow)?,
		SUB_OVF => x.checked_sub(y).ok_or(NumFault::Overflow)?,
		MUL_OVF => x.checked_mul(y).ok_or(NumFault::Overflow)?,
		ADD_OVF_UN => (x as u32).checked_add(y as u32).ok_or(NumFault::Overflow)? as i32,
		SUB_OVF_UN => (x as u32).checked_sub(y as u32).ok_or(NumFault::Overflow)? as i32,
		MUL_OVF_UN => (x as u32).checked_mul(y as u32).ok_or(NumFault::Overflow)? as i32,
		_ => return Err(NumFault::Arith),
	}))
}

pub fn unop(op: u8, kind: u8, a: Value) -> Value {
	if kind == K_F {
		return if op == 0 { Value::F(-fnum(a)) } else { a };
	}
	match a {
		Value::I8(x) => Value::I8(if op == 0 { x.wrapping_neg() } else { !x }),
		_ => {
			let x = n32(a);
			Value::I4(if op == 0 { x.wrapping_neg() } else { !x })
		}
	}
}

// reference identity of the TS engine (=== with null and undefined treated alike)
#[inline]
pub fn identical(a: Value, b: Value) -> bool {
	match (a, b) {
		(Value::Null, Value::Null) => true,
		(Value::I4(x), Value::I4(y)) => x == y,
		(Value::I8(x), Value::I8(y)) => x == y,
		(Value::F(x), Value::F(y)) => x == y,
		(Value::I4(x), Value::F(y)) | (Value::F(y), Value::I4(x)) => x as f64 == y,
		(Value::Obj(x), Value::Obj(y)) => x == y,
		(Value::Ptr(x), Value::Ptr(y)) => x == y,
		(Value::Fn(x), Value::Fn(y)) => x == y,
		_ => false,
	}
}

#[inline]
pub fn compare(cmp: u8, kind: u8, a: Value, b: Value) -> bool {
	use cmpk::*;
	if kind == K_O || kind == K_REF {
		return match cmp {
			EQ => identical(a, b),
			NE_UN => !identical(a, b),
			GT_UN => {
				if !a.is_null() && b.is_null() {
					true
				} else {
					!identical(a, b) && !a.is_null()
				}
			}
			LT_UN => a.is_null() && !b.is_null(),
			_ => false,
		};
	}
	if kind == K_F {
		let (x, y) = (fnum(a), fnum(b));
		return match cmp {
			EQ => x == y,
			GE => x >= y,
			GT => x > y,
			LE => x <= y,
			LT => x < y,
			NE_UN => x != y,
			GE_UN => !(x < y),
			GT_UN => !(x <= y),
			LE_UN => !(x > y),
			LT_UN => !(x >= y),
			_ => false,
		};
	}
	if kind == K_I8 {
		let (x, y) = (big(a), big(b));
		if cmp >= GE_UN {
			let (x, y) = (x as u64, y as u64);
			return match cmp {
				GE_UN => x >= y,
				GT_UN => x > y,
				LE_UN => x <= y,
				_ => x < y,
			};
		}
		return match cmp {
			EQ => x == y,
			NE_UN => x != y,
			GE => x >= y,
			GT => x > y,
			LE => x <= y,
			LT => x < y,
			_ => false,
		};
	}
	if !matches!(a, Value::I4(_) | Value::F(_) | Value::I8(_)) {
		return compare(cmp, K_O, a, b);
	}
	// int32 kind: numbers compare as JS numbers (a stray double keeps its fraction)
	let (x, y) = match (a, b) {
		(Value::I4(x), Value::I4(y)) => (x as f64, y as f64),
		_ => (num_of(a), num_of(b)),
	};
	if cmp >= GE_UN {
		let (x, y) = (js_to_int32(x) as u32, js_to_int32(y) as u32);
		return match cmp {
			GE_UN => x >= y,
			GT_UN => x > y,
			LE_UN => x <= y,
			_ => x < y,
		};
	}
	match cmp {
		EQ => x == y,
		NE_UN => x != y,
		GE => x >= y,
		GT => x > y,
		LE => x <= y,
		LT => x < y,
		_ => false,
	}
}

fn num_of(v: Value) -> f64 {
	match v {
		Value::I4(x) => x as f64,
		Value::F(x) => x,
		Value::I8(x) => x as i32 as f64,
		Value::Null => 0.0,
		_ => f64::NAN,
	}
}

fn trunc_to_i32(x: f64) -> i32 {
	if x.is_nan() || x <= -2147483649.0 || x >= 2147483648.0 {
		return i32::MIN;
	}
	x.trunc() as i32
}

enum Exact {
	B(i128),
	N(f64),
}

pub fn convert(target: u8, src: u8, flags: u8, v: Value) -> Result<Value, NumFault> {
	if !matches!(v, Value::I4(_) | Value::I8(_) | Value::F(_)) {
		// object references and managed pointers pass through conv.i / conv.u
		return Ok(v);
	}
	let ovf = flags & 1 != 0;
	let un = flags & 2 != 0;
	let exact = if src == K_I8 || matches!(v, Value::I8(_)) {
		let b = big(v);
		Exact::B(if un { b as u64 as i128 } else { b as i128 })
	} else if src == K_F {
		Exact::N(fnum(v))
	} else {
		let x = n32(v);
		Exact::N(if un { x as u32 as f64 } else { x as f64 })
	};
	let range = |lo: i128, hi: i128| -> Result<i128, NumFault> {
		match exact {
			Exact::B(b) => {
				if b < lo || b > hi {
					return Err(NumFault::Overflow);
				}
				Ok(b)
			}
			Exact::N(n) => {
				if n.is_nan() {
					return Err(NumFault::Overflow);
				}
				let t = n.trunc();
				if t < lo as f64 || t > hi as f64 {
					return Err(NumFault::Overflow);
				}
				Ok(t as i128)
			}
		}
	};
	let as_i32 = || -> i32 {
		match exact {
			Exact::B(b) => b as i32,
			Exact::N(n) => {
				if src == K_F {
					trunc_to_i32(n)
				} else {
					js_to_int32(n)
				}
			}
		}
	};
	use cv::*;
	Ok(match target {
		I1 => Value::I4(if ovf { range(-128, 127)? as i32 } else { as_i32() as i8 as i32 }),
		U1 => Value::I4(if ovf { range(0, 255)? as i32 } else { as_i32() & 0xff }),
		I2 => Value::I4(if ovf { range(-32768, 32767)? as i32 } else { as_i32() as i16 as i32 }),
		U2 => Value::I4(if ovf { range(0, 65535)? as i32 } else { as_i32() & 0xffff }),
		I4 | I => Value::I4(if ovf { range(i32::MIN as i128, i32::MAX as i128)? as i32 } else { as_i32() }),
		U4 | U => {
			if ovf {
				return Ok(Value::I4(range(0, 0xffffffff)? as u32 as i32));
			}
			if let (true, Exact::N(n)) = (src == K_F, &exact) {
				let n = *n;
				if n.is_nan() {
					return Ok(Value::I4(0));
				}
				if (0.0..4294967296.0).contains(&n) {
					return Ok(Value::I4(n.trunc() as u32 as i32));
				}
				return Ok(Value::I4(trunc_to_i32(n)));
			}
			Value::I4(as_i32())
		}
		I8 => match exact {
			Exact::B(b) => {
				if ovf && (b < i64::MIN as i128 || b > i64::MAX as i128) {
					return Err(NumFault::Overflow);
				}
				Value::I8(b as i64)
			}
			Exact::N(n) => {
				if !n.is_finite() {
					if ovf {
						return Err(NumFault::Overflow);
					}
					return Ok(Value::I8(i64::MIN));
				}
				let t = n.trunc();
				if ovf && (t < -9223372036854775808.0 || t >= 9223372036854775808.0) {
					return Err(NumFault::Overflow);
				}
				Value::I8(wrap_f64_to_i64(t))
			}
		},
		U8 => match exact {
			Exact::B(b) => {
				if ovf && (b < 0 || b > u64::MAX as i128) {
					return Err(NumFault::Overflow);
				}
				Value::I8(b as i64)
			}
			Exact::N(n) => {
				if src != K_F && !un {
					// conv.u8 on an int32 zero-extends
					if ovf && n < 0.0 {
						return Err(NumFault::Overflow);
					}
					return Ok(Value::I8(if ovf { n as i64 } else { (n as i64 as i32 as u32) as i64 }));
				}
				if !n.is_finite() {
					if ovf {
						return Err(NumFault::Overflow);
					}
					return Ok(Value::I8(0));
				}
				let t = n.trunc();
				if ovf && (t < 0.0 || t >= 18446744073709551616.0) {
					return Err(NumFault::Overflow);
				}
				Value::I8(wrap_f64_to_i64(t))
			}
		},
		R4 => Value::F(match exact {
			Exact::B(b) => b as f64,
			Exact::N(n) => n,
		} as f32 as f64),
		R8 => Value::F(match exact {
			Exact::B(b) => b as f64,
			Exact::N(n) => n,
		}),
		R_UN => match v {
			Value::I8(x) => Value::F(x as u64 as f64),
			_ => {
				if src == K_F {
					Value::F(fnum(v))
				} else {
					Value::F(n32(v) as u32 as f64)
				}
			}
		},
		_ => v,
	})
}

// BigInt.asIntN(64, BigInt(t)) for an integral double
fn wrap_f64_to_i64(t: f64) -> i64 {
	if t.abs() < 9223372036854775808.0 {
		return t as i64;
	}
	let m = t.rem_euclid(18446744073709551616.0);
	m as u64 as i64
}
