// StringBuilder, Console and the TextWriter / TextReader pair, Math, Convert, Environment,
// Encoding and the small enums of src/nt/clr/bcl/text.ts.

use std::rc::Rc;

use super::format::*;
use super::jsnum::*;
use super::text::*;
use super::*;
use crate::objects::lossy;
use crate::types::*;
use crate::value::*;

fn sb_get(rt: &mut Runtime, v: Value) -> Vec<u16> {
	match rt.host(v) {
		Some(Host::Sb(s)) => s.clone(),
		_ => {
			rt.set_host(v, Host::Sb(Vec::new()));
			Vec::new()
		}
	}
}

fn sb_mut(rt: &mut Runtime, v: Value) -> Option<&mut Vec<u16>> {
	if !matches!(rt.host(v), Some(Host::Sb(_))) {
		rt.set_host(v, Host::Sb(Vec::new()));
	}
	match rt.host_mut(v) {
		Some(Host::Sb(s)) => Some(s),
		_ => None,
	}
}

fn sb_append(rt: &mut Runtime, v: Value, s: &[u16]) -> NResult {
	if let Some(b) = sb_mut(rt, v) {
		b.extend_from_slice(s);
	}
	Ok(v)
}

fn sb_set(rt: &mut Runtime, v: Value, s: Vec<u16>) {
	rt.set_host(v, Host::Sb(s));
}

fn arg_s(rt: &Runtime, v: Value) -> Vec<u16> {
	opt_str(rt, v).unwrap_or_default()
}

fn chars(rt: &Runtime, v: Value) -> Vec<u16> {
	rt.array_items(v).iter().map(|c| c.i4() as u16).collect()
}

fn string_builder() -> NativeTypeDef {
	let typed = |f: fn(&Runtime, Value) -> Vec<u16>| -> NativeFn { Rc::new(move |rt: &mut Runtime, a: &[Value], _| {
		let s = f(rt, a[1]);
		sb_append(rt, a[0], &s)
	}) };
	let mut d = nt("System.Text", "StringBuilder")
		.sealed()
		.m(".ctor()", |rt, a, _| {
			sb_set(rt, a[0], Vec::new());
			ok_null()
		})
		.m(".ctor(int)", |rt, a, _| {
			sb_set(rt, a[0], Vec::new());
			ok_null()
		})
		.m(".ctor(string)", |rt, a, _| {
			let s = arg_s(rt, a[1]);
			sb_set(rt, a[0], s);
			ok_null()
		})
		.m(".ctor(string,int)", |rt, a, _| {
			let s = arg_s(rt, a[1]);
			sb_set(rt, a[0], s);
			ok_null()
		})
		.m(".ctor(int,int)", |rt, a, _| {
			sb_set(rt, a[0], Vec::new());
			ok_null()
		});
	let list: Vec<(&str, fn(&Runtime, Value) -> Vec<u16>)> = vec![
		("Append(string)", |rt, v| arg_s(rt, v)),
		("Append(char)", |_, v| vec![v.i4() as u16]),
		("Append(int)", |_, v| s16(&v.i4().to_string())),
		("Append(uint)", |_, v| s16(&(v.i4() as u32).to_string())),
		("Append(long)", |_, v| s16(&v.i8().to_string())),
		("Append(ulong)", |_, v| s16(&(v.i8() as u64).to_string())),
		("Append(short)", |_, v| s16(&v.i4().to_string())),
		("Append(byte)", |_, v| s16(&v.i4().to_string())),
		("Append(bool)", |_, v| s16(if v.truthy() { "True" } else { "False" })),
		("Append(double)", |_, v| s16(&format_double(v.f(), false))),
		("Append(float)", |_, v| s16(&format_double(v.f(), true))),
		("Append(char[])", |rt, v| chars(rt, v)),
	];
	for (k, f) in list {
		d.methods.push((k.to_string(), typed(f)));
	}
	d.m("Append(char,int)", |rt, a, _| {
		let s = vec![a[1].i4() as u16; a[2].i4().max(0) as usize];
		sb_append(rt, a[0], &s)
	})
	.m("Append(string,int,int)", |rt, a, _| {
		let s = js_substr(&arg_s(rt, a[1]), a[2].i4() as i64, Some(a[3].i4() as i64));
		sb_append(rt, a[0], &s)
	})
	.m("Append(object)", |rt, a, _| {
		let s = rt.to_str(a[1], None)?;
		sb_append(rt, a[0], &s)
	})
	.m("AppendLine()", |rt, a, _| sb_append(rt, a[0], &s16("\r\n")))
	.m("AppendLine(string)", |rt, a, _| {
		let mut s = arg_s(rt, a[1]);
		s.extend(s16("\r\n"));
		sb_append(rt, a[0], &s)
	})
	.m("AppendFormat(string,object)", |rt, a, m| {
		let p = rt.param_types(m);
		let args = format_args_from(rt, a, 2, &p);
		let s = composite_format(rt, a[1], &args, None)?;
		sb_append(rt, a[0], &s)
	})
	.m("AppendFormat(string,object,object)", |rt, a, _| {
		let s = composite_format(rt, a[1], &a[2..], None)?;
		sb_append(rt, a[0], &s)
	})
	.m("AppendFormat(string,object,object,object)", |rt, a, _| {
		let s = composite_format(rt, a[1], &a[2..], None)?;
		sb_append(rt, a[0], &s)
	})
	.m("AppendFormat(string,object[])", |rt, a, _| {
		let items = rt.array_items(a[2]);
		let s = composite_format(rt, a[1], &items, None)?;
		sb_append(rt, a[0], &s)
	})
	.m("Insert(int,string)", |rt, a, _| {
		let t = sb_get(rt, a[0]);
		let i = a[1].i4() as i64;
		let mut out = js_slice(&t, 0, Some(i));
		out.extend(arg_s(rt, a[2]));
		out.extend(js_slice(&t, i, None));
		sb_set(rt, a[0], out);
		Ok(a[0])
	})
	.m("Insert(int,char)", |rt, a, _| {
		let t = sb_get(rt, a[0]);
		let i = a[1].i4() as i64;
		let mut out = js_slice(&t, 0, Some(i));
		out.push(a[2].i4() as u16);
		out.extend(js_slice(&t, i, None));
		sb_set(rt, a[0], out);
		Ok(a[0])
	})
	.m("Remove(int,int)", |rt, a, _| {
		let t = sb_get(rt, a[0]);
		let (i, n) = (a[1].i4() as i64, a[2].i4() as i64);
		let mut out = js_slice(&t, 0, Some(i));
		out.extend(js_slice(&t, i + n, None));
		sb_set(rt, a[0], out);
		Ok(a[0])
	})
	.m("Replace(string,string)", |rt, a, _| {
		let t = sb_get(rt, a[0]);
		let p = rt.js_string(a[1]);
		let r = arg_s(rt, a[2]);
		let mut out = Vec::new();
		if p.is_empty() {
			for (i, &c) in t.iter().enumerate() {
				if i > 0 {
					out.extend_from_slice(&r);
				}
				out.push(c);
			}
		} else {
			let mut i = 0;
			while i < t.len() {
				if t.len() - i >= p.len() && t[i..i + p.len()] == *p {
					out.extend_from_slice(&r);
					i += p.len();
				} else {
					out.push(t[i]);
					i += 1;
				}
			}
		}
		sb_set(rt, a[0], out);
		Ok(a[0])
	})
	.m("Replace(char,char)", |rt, a, _| {
		let t = sb_get(rt, a[0]);
		let (f, to) = (a[1].i4() as u16, a[2].i4() as u16);
		sb_set(rt, a[0], t.iter().map(|&c| if c == f { to } else { c }).collect());
		Ok(a[0])
	})
	.m("Clear()", |rt, a, _| {
		sb_set(rt, a[0], Vec::new());
		Ok(a[0])
	})
	.m("get_Length()", |rt, a, _| ok_i(sb_get(rt, a[0]).len() as i32))
	.m("set_Length(int)", |rt, a, _| {
		let mut t = sb_get(rt, a[0]);
		t.resize(a[1].i4().max(0) as usize, 0);
		sb_set(rt, a[0], t);
		ok_null()
	})
	.m("get_Capacity()", |rt, a, _| ok_i((sb_get(rt, a[0]).len() as i32).max(16)))
	.m("set_Capacity(int)", |_, _, _| ok_null())
	.m("EnsureCapacity(int)", |_, a, _| ok_i(a[1].i4().max(16)))
	.m("get_Chars(int)", |rt, a, _| {
		let t = sb_get(rt, a[0]);
		let i = a[1].i4();
		if i < 0 || i as usize >= t.len() {
			return Err(arg_out_of_range(rt, "index", None));
		}
		ok_i(t[i as usize] as i32)
	})
	.m("set_Chars(int,char)", |rt, a, _| {
		let t = sb_get(rt, a[0]);
		let i = a[1].i4() as i64;
		let mut out = js_slice(&t, 0, Some(i));
		out.push(a[2].i4() as u16);
		out.extend(js_slice(&t, i + 1, None));
		sb_set(rt, a[0], out);
		ok_null()
	})
	.m("virtual ToString()", |rt, a, _| {
		let t = sb_get(rt, a[0]);
		ret_str(rt, t)
	})
	.m("ToString(int,int)", |rt, a, _| {
		let t = sb_get(rt, a[0]);
		ret_str(rt, js_substr(&t, a[1].i4() as i64, Some(a[2].i4() as i64)))
	})
}

type Fmt = fn(&mut Runtime, &[Value], &[TypeId], usize) -> Result<Vec<u16>, Throw>;

// Console.Write/WriteLine overloads; instance writers (TextWriter) take `this` first
fn console_writers(newline: bool, is_static: bool) -> Vec<(String, NativeFn)> {
	let name = if newline { "WriteLine" } else { "Write" };
	let prefix = if is_static { "static " } else { "virtual " };
	let off = if is_static { 0 } else { 1 };
	let list: Vec<(&str, Fmt)> = vec![
		("(string)", |rt, a, _, _| Ok(arg_s(rt, a[0]))),
		("(object)", |rt, a, p, _| rt.to_str(a[0], p.first().copied())),
		("(bool)", |_, a, _, _| Ok(s16(if a[0].truthy() { "True" } else { "False" }))),
		("(char)", |_, a, _, _| Ok(vec![a[0].i4() as u16])),
		("(int)", |_, a, _, _| Ok(s16(&a[0].i4().to_string()))),
		("(uint)", |_, a, _, _| Ok(s16(&(a[0].i4() as u32).to_string()))),
		("(long)", |_, a, _, _| Ok(s16(&a[0].i8().to_string()))),
		("(ulong)", |_, a, _, _| Ok(s16(&(a[0].i8() as u64).to_string()))),
		("(double)", |_, a, _, _| Ok(s16(&format_double(a[0].f(), false)))),
		("(float)", |_, a, _, _| Ok(s16(&format_double(a[0].f(), true)))),
		("(decimal)", |rt, a, _, _| {
			let t = rt.ty("System.Decimal")?;
			rt.to_str(a[0], Some(t))
		}),
		("(char[])", |rt, a, _, _| Ok(chars(rt, a[0]))),
		("(char[],int,int)", |rt, a, _, _| {
			let c = chars(rt, a[0]);
			let s = a[1].i4() as i64;
			Ok(js_slice(&c, s, Some(s + a[2].i4() as i64)))
		}),
		("(string,object)", |rt, a, p, off| {
			let ps = &p[off.min(p.len())..];
			let args = format_args_from(rt, a, 1, ps);
			composite_format(rt, a[0], &args, Some(&p[(off + 1).min(p.len())..]))
		}),
		("(string,object,object)", |rt, a, p, off| composite_format(rt, a[0], &a[1..], Some(&p[(off + 1).min(p.len())..]))),
		("(string,object,object,object)", |rt, a, p, off| composite_format(rt, a[0], &a[1..], Some(&p[(off + 1).min(p.len())..]))),
		("(string,object,object,object,object)", |rt, a, p, off| composite_format(rt, a[0], &a[1..], Some(&p[(off + 1).min(p.len())..]))),
		("(string,object[])", |rt, a, _, _| {
			let items = rt.array_items(a[1]);
			composite_format(rt, a[0], &items, None)
		}),
	];
	let mut out: Vec<(String, NativeFn)> = Vec::new();
	let mut add = |sig: &str, f: Fmt| {
		let key = format!("{prefix}{name}{sig}");
		out.push((
			key,
			Rc::new(move |rt: &mut Runtime, all: &[Value], m| {
				let stream = if is_static {
					1
				} else {
					match rt.host(all[0]) {
						Some(Host::Writer(s)) => *s,
						_ => 1,
					}
				};
				let p = rt.param_types(m);
				let mut text = f(rt, &all[off..], &p, off)?;
				if newline {
					text.extend_from_slice(&[13, 10]);
				}
				rt.host.write(stream, &text);
				ok_null()
			}),
		));
	};
	for (sig, f) in list {
		add(sig, f);
	}
	if newline {
		add("()", |_, _, _, _| Ok(Vec::new()));
	}
	out
}

fn read_line(rt: &mut Runtime) -> Option<Vec<u16>> {
	rt.host.read_line()
}

fn next_pending(rt: &mut Runtime, nl: &str) -> Option<i32> {
	if rt.console.pending_line.is_none() {
		let l = read_line(rt);
		match l {
			None if nl == "\r\n" => return None,
			l => {
				let mut s = l.unwrap_or_default();
				s.extend(s16(nl));
				rt.console.pending_line = Some(s);
			}
		}
	}
	let p = rt.console.pending_line.as_mut().unwrap();
	let c = p.remove(0) as i32;
	if p.is_empty() {
		rt.console.pending_line = None;
	}
	Some(c)
}

fn read_key(rt: &mut Runtime) -> NResult {
	let c = next_pending(rt, "\r").unwrap_or(13);
	let key = if c == 13 { 13 } else { js_case(&[c as u16], true)[0] as i32 };
	let t = rt.ty("System.ConsoleKeyInfo")?;
	Ok(rt.new_struct_with(t, Host::KeyInfo(c, key)))
}

fn writer_obj(rt: &mut Runtime, stream: u8) -> NResult {
	let t = rt.ty("System.IO.TextWriter")?;
	Ok(rt.new_object_with(t, Host::Writer(stream)))
}

fn console_def() -> NativeTypeDef {
	nt("System", "Console")
		.methods(console_writers(false, true))
		.methods(console_writers(true, true))
		.m("static ReadLine()", |rt, _, _| match read_line(rt) {
			Some(s) => ret_str(rt, s),
			None => ok_null(),
		})
		.m("static Read()", |rt, _, _| ok_i(next_pending(rt, "\r\n").unwrap_or(-1)))
		.m("static ReadKey()", |rt, _, _| read_key(rt))
		.m("static ReadKey(bool)", |rt, _, _| read_key(rt))
		.m("static get_KeyAvailable()", |_, _, _| ok_i(0))
		.m("static Clear()", |_, _, _| ok_null())
		.m("static Beep()", |_, _, _| ok_null())
		.m("static Beep(int,int)", |_, _, _| ok_null())
		.m("static get_Title()", |rt, _, _| {
			let t = rt.console.title.clone();
			ret_str(rt, t)
		})
		.m("static set_Title(string)", |rt, a, _| {
			rt.console.title = arg_s(rt, a[0]);
			ok_null()
		})
		.m("static get_ForegroundColor()", |rt, _, _| ok_i(rt.console.fg))
		.m("static set_ForegroundColor(System.ConsoleColor)", |rt, a, _| {
			rt.console.fg = a[0].i4();
			ok_null()
		})
		.m("static get_BackgroundColor()", |rt, _, _| ok_i(rt.console.bg))
		.m("static set_BackgroundColor(System.ConsoleColor)", |rt, a, _| {
			rt.console.bg = a[0].i4();
			ok_null()
		})
		.m("static ResetColor()", |rt, _, _| {
			rt.console.fg = 7;
			rt.console.bg = 0;
			ok_null()
		})
		.m("static get_Out()", |rt, _, _| writer_obj(rt, 1))
		.m("static get_Error()", |rt, _, _| writer_obj(rt, 2))
		.m("static get_In()", |rt, _, _| {
			let t = rt.ty("System.IO.TextReader")?;
			Ok(rt.new_object_with(t, Host::Reader(true)))
		})
		.m("static get_WindowWidth()", |_, _, _| ok_i(80))
		.m("static get_WindowHeight()", |_, _, _| ok_i(25))
		.m("static get_BufferWidth()", |_, _, _| ok_i(80))
		.m("static get_BufferHeight()", |_, _, _| ok_i(300))
		.m("static set_WindowWidth(int)", |_, _, _| ok_null())
		.m("static set_WindowHeight(int)", |_, _, _| ok_null())
		.m("static set_BufferWidth(int)", |_, _, _| ok_null())
		.m("static set_BufferHeight(int)", |_, _, _| ok_null())
		.m("static SetWindowSize(int,int)", |_, _, _| ok_null())
		.m("static SetBufferSize(int,int)", |_, _, _| ok_null())
		.m("static get_CursorLeft()", |_, _, _| ok_i(0))
		.m("static get_CursorTop()", |_, _, _| ok_i(0))
		.m("static set_CursorLeft(int)", |_, _, _| ok_null())
		.m("static set_CursorTop(int)", |_, _, _| ok_null())
		.m("static SetCursorPosition(int,int)", |_, _, _| ok_null())
		.m("static set_CursorVisible(bool)", |_, _, _| ok_null())
		.m("static get_CursorVisible()", |_, _, _| ok_i(1))
		.m("static get_OutputEncoding()", |rt, _, _| {
			let t = rt.ty("System.Text.Encoding")?;
			Ok(Value::Obj(rt.new_object(t)))
		})
		.m("static set_OutputEncoding(System.Text.Encoding)", |_, _, _| ok_null())
		.m("static get_InputEncoding()", |rt, _, _| {
			let t = rt.ty("System.Text.Encoding")?;
			Ok(Value::Obj(rt.new_object(t)))
		})
		.m("static set_InputEncoding(System.Text.Encoding)", |_, _, _| ok_null())
		.m("static get_IsOutputRedirected()", |_, _, _| ok_i(0))
		.m("static get_IsInputRedirected()", |_, _, _| ok_i(0))
		.m("static SetOut(System.IO.TextWriter)", |_, _, _| ok_null())
}

fn round_even(x: f64) -> f64 {
	let r = js_round(x);
	if (x % 1.0).abs() == 0.5 {
		return 2.0 * js_round(x / 2.0);
	}
	r
}

fn sign(x: f64) -> f64 {
	if x > 0.0 {
		1.0
	} else if x < 0.0 {
		-1.0
	} else {
		x
	}
}

fn jmax(a: f64, b: f64) -> f64 {
	if a.is_nan() || b.is_nan() {
		return f64::NAN;
	}
	if a == b && a == 0.0 {
		return if a.is_sign_positive() { a } else { b };
	}
	a.max(b)
}

fn jmin(a: f64, b: f64) -> f64 {
	if a.is_nan() || b.is_nan() {
		return f64::NAN;
	}
	if a == b && a == 0.0 {
		return if a.is_sign_negative() { a } else { b };
	}
	a.min(b)
}

fn math_def() -> NativeTypeDef {
	let f1 = |f: fn(f64) -> f64| -> NativeFn { Rc::new(move |_: &mut Runtime, a: &[Value], _| Ok(Value::F(f(a[0].f())))) };
	let mut d = nt("System", "Math")
		.field("PI", "double", true, NInit::F(std::f64::consts::PI))
		.field("E", "double", true, NInit::F(std::f64::consts::E))
		.m("static Abs(int)", |rt, a, _| {
			if a[0].i4() == i32::MIN {
				return Err(rt.exception("System.OverflowException", Some("Negating the minimum value of a twos complement number is invalid.")));
			}
			ok_i(a[0].i4().abs())
		})
		.m("static Abs(long)", |_, a, _| Ok(Value::I8(a[0].i8().wrapping_abs())))
		.m("static Abs(short)", |_, a, _| ok_i(a[0].i4().abs()))
		.m("static Abs(sbyte)", |_, a, _| ok_i(a[0].i4().abs()))
		.m("static Abs(double)", |_, a, _| Ok(Value::F(a[0].f().abs())))
		.m("static Abs(float)", |_, a, _| Ok(Value::F(a[0].f().abs())))
		.m("static Max(int,int)", |_, a, _| ok_i(a[0].i4().max(a[1].i4())))
		.m("static Min(int,int)", |_, a, _| ok_i(a[0].i4().min(a[1].i4())))
		.m("static Max(uint,uint)", |_, a, _| Ok(if (a[0].i4() as u32) > (a[1].i4() as u32) { a[0] } else { a[1] }))
		.m("static Min(uint,uint)", |_, a, _| Ok(if (a[0].i4() as u32) < (a[1].i4() as u32) { a[0] } else { a[1] }))
		.m("static Max(long,long)", |_, a, _| Ok(Value::I8(a[0].i8().max(a[1].i8()))))
		.m("static Min(long,long)", |_, a, _| Ok(Value::I8(a[0].i8().min(a[1].i8()))))
		.m("static Max(double,double)", |_, a, _| Ok(Value::F(jmax(a[0].f(), a[1].f()))))
		.m("static Min(double,double)", |_, a, _| Ok(Value::F(jmin(a[0].f(), a[1].f()))))
		.m("static Max(float,float)", |_, a, _| Ok(Value::F(jmax(a[0].f(), a[1].f()))))
		.m("static Min(float,float)", |_, a, _| Ok(Value::F(jmin(a[0].f(), a[1].f()))))
		.m("static Max(byte,byte)", |_, a, _| ok_i(a[0].i4().max(a[1].i4())))
		.m("static Min(byte,byte)", |_, a, _| ok_i(a[0].i4().min(a[1].i4())))
		.m("static Max(short,short)", |_, a, _| ok_i(a[0].i4().max(a[1].i4())))
		.m("static Min(short,short)", |_, a, _| ok_i(a[0].i4().min(a[1].i4())))
		.m("static Pow(double,double)", |_, a, _| {
			let (x, y) = (a[0].f(), a[1].f());
			// JS: 1 ** NaN and (+-1) ** Infinity are NaN
			let r = if y.is_nan() || (x.abs() == 1.0 && y.is_infinite()) { f64::NAN } else { x.powf(y) };
			Ok(Value::F(r))
		})
		.m("static Log(double,double)", |_, a, _| Ok(Value::F(a[0].f().ln() / a[1].f().ln())))
		.m("static Atan2(double,double)", |_, a, _| Ok(Value::F(a[0].f().atan2(a[1].f()))))
		.m("static Round(double,int)", |_, a, _| {
			let f = 10f64.powi(a[1].i4());
			Ok(Value::F(round_even(a[0].f() * f) / f))
		})
		.m("static Round(double,System.MidpointRounding)", |_, a, _| {
			let x = a[0].f();
			Ok(Value::F(if a[1].i4() == 1 { sign(x) * js_round(x.abs()) } else { round_even(x) }))
		})
		.m("static Round(double,int,System.MidpointRounding)", |_, a, _| {
			let f = 10f64.powi(a[1].i4());
			let x = a[0].f();
			Ok(Value::F((if a[2].i4() == 1 { sign(x) * js_round((x * f).abs()) } else { round_even(x * f) }) / f))
		})
		.m("static Sign(int)", |_, a, _| ok_i(a[0].i4().signum()))
		.m("static Sign(double)", |rt, a, _| {
			let x = a[0].f();
			if x.is_nan() {
				return Err(rt.exception("System.ArithmeticException", Some("Function does not accept floating point Not-a-Number values.")));
			}
			ok_i(if x > 0.0 { 1 } else if x < 0.0 { -1 } else { 0 })
		})
		.m("static Sign(long)", |_, a, _| ok_i(a[0].i8().signum() as i32))
		.m("static BigMul(int,int)", |_, a, _| Ok(Value::I8(a[0].i4() as i64 * a[1].i4() as i64)))
		.m("static IEEERemainder(double,double)", |_, a, _| {
			let (x, y) = (a[0].f(), a[1].f());
			Ok(Value::F(x - y * round_even(x / y)))
		})
		.m("static DivRem(int,int,int&)", |rt, a, _| {
			let (x, y) = (a[0].i4(), a[1].i4());
			if y == 0 {
				return Err(rt.exception("System.DivideByZeroException", Some("Attempted to divide by zero.")));
			}
			if let Value::Ptr(p) = a[2] {
				rt.store(p, Value::I4(x.wrapping_rem(y)));
			}
			ok_i(x.wrapping_div(y))
		});
	let ones: Vec<(&str, fn(f64) -> f64)> = vec![
		("Sqrt", f64::sqrt),
		("Exp", f64::exp),
		("Log", f64::ln),
		("Log10", f64::log10),
		("Sin", f64::sin),
		("Cos", f64::cos),
		("Tan", f64::tan),
		("Asin", f64::asin),
		("Acos", f64::acos),
		("Atan", f64::atan),
		("Sinh", f64::sinh),
		("Cosh", f64::cosh),
		("Tanh", f64::tanh),
		("Floor", f64::floor),
		("Ceiling", f64::ceil),
		("Truncate", f64::trunc),
		("Round", round_even),
	];
	for (n, f) in ones {
		d.methods.push((format!("static {n}(double)"), f1(f)));
	}
	d
}

fn overflow(rt: &mut Runtime, name: &str) -> Throw {
	rt.exception("System.OverflowException", Some(&format!("Value was either too large or too small for {name}.")))
}

fn to_int(rt: &mut Runtime, v: Value, lo: f64, hi: f64, name: &str) -> Result<f64, Throw> {
	let n = if let Some(s) = opt_str(rt, v) {
		match parse_int_strict(&lossy(&s)) {
			Some(b) => b as f64,
			None => return Err(rt.exception("System.FormatException", Some("Input string was not in a correct format."))),
		}
	} else if v.is_null() {
		return Ok(0.0);
	} else {
		match rt.boxed_parts(v) {
			Some((t, raw)) => match rt.t(t).prim {
				Some(Prim::R8 | Prim::R4) => round_even(raw.f()),
				Some(Prim::Bool) => raw.truthy() as i32 as f64,
				Some(Prim::U4) => raw.i4() as u32 as f64,
				_ => num_of(raw),
			},
			None => num_of(v),
		}
	};
	if !(n >= lo && n <= hi) {
		return Err(overflow(rt, name));
	}
	Ok(n)
}

fn num_of(v: Value) -> f64 {
	match v {
		Value::I8(x) => x as f64,
		other => other.f(),
	}
}

fn convert_numeric(target: &'static str, lo: f64, hi: f64, wrap32: bool) -> Vec<(String, NativeFn)> {
	let name: &'static str = if target == "Int32" { "an Int32" } else { Box::leak(format!("a {target}").into_boxed_str()) };
	let fin = move |n: f64| -> Value {
		if wrap32 {
			return Value::I4(js_to_int32(n));
		}
		Value::I4(n as i64 as i32)
	};
	let mut out: Vec<(String, NativeFn)> = Vec::new();
	for src in ["string", "object", "int", "uint", "short", "ushort", "byte", "sbyte", "char", "bool"] {
		out.push((
			format!("static To{target}({src})"),
			Rc::new(move |rt: &mut Runtime, a: &[Value], m| {
				let declared = rt.param_types(m).first().copied();
				let mut v = a[0];
				if let Some(d) = declared {
					if !rt.is_boxed(v) {
						match rt.t(d).prim {
							Some(Prim::U4) => v = Value::F(v.i4() as u32 as f64),
							Some(Prim::Bool) => v = Value::I4(v.truthy() as i32),
							_ => {}
						}
					}
				}
				Ok(fin(to_int(rt, v, lo, hi, name)?))
			}),
		));
	}
	let rf: NativeFn = Rc::new(move |rt: &mut Runtime, a: &[Value], _| Ok(fin(to_int(rt, Value::F(round_even(a[0].f())), lo, hi, name)?)));
	out.push((format!("static To{target}(double)"), rf.clone()));
	out.push((format!("static To{target}(float)"), rf));
	out.push((format!("static To{target}(long)"), Rc::new(move |rt: &mut Runtime, a: &[Value], _| Ok(fin(to_int(rt, Value::F(a[0].i8() as f64), lo, hi, name)?)))));
	out.push((format!("static To{target}(decimal)"), Rc::new(move |rt: &mut Runtime, _: &[Value], _| Ok(fin(to_int(rt, Value::F(0.0), lo, hi, name)?)))));
	out.push((
		format!("static To{target}(string,int)"),
		Rc::new(move |rt: &mut Runtime, a: &[Value], _| {
			let Some(s) = opt_str(rt, a[0]) else { return Ok(fin(0.0)) };
			let s = lossy(&s);
			let s = if s.len() >= 2 && (s.starts_with("0x") || s.starts_with("0X")) { s[2..].to_string() } else { s };
			let n = js_parse_int(&s, a[1].i4());
			if n.is_nan() {
				return Err(rt.exception("System.FormatException", Some("Could not find any recognizable digits.")));
			}
			Ok(if hi == 4294967295.0 || hi == 2147483647.0 {
				Value::I4(js_to_int32(n))
			} else if hi == 255.0 {
				Value::I4(js_to_int32(n) & 0xff)
			} else if hi == 65535.0 {
				Value::I4(js_to_int32(n) & 0xffff)
			} else {
				Value::I4(n as i64 as i32)
			})
		}),
	));
	out.push((format!("static To{target}(string,System.IFormatProvider)"), Rc::new(move |rt: &mut Runtime, a: &[Value], _| Ok(fin(to_int(rt, a[0], lo, hi, name)?)))));
	out
}

const B64: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn b64_encode(b: &[u8]) -> String {
	let mut s = String::new();
	for ch in b.chunks(3) {
		let n = (ch[0] as u32) << 16 | (*ch.get(1).unwrap_or(&0) as u32) << 8 | *ch.get(2).unwrap_or(&0) as u32;
		s.push(B64[(n >> 18) as usize & 63] as char);
		s.push(B64[(n >> 12) as usize & 63] as char);
		s.push(if ch.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
		s.push(if ch.len() > 2 { B64[n as usize & 63] as char } else { '=' });
	}
	s
}

// window.atob
fn b64_decode(s: &str) -> Option<Vec<u8>> {
	let mut t: Vec<u8> = s.bytes().filter(|c| !matches!(c, b' ' | b'\t' | b'\n' | b'\x0c' | b'\r')).collect();
	if t.len() % 4 == 0 {
		if t.ends_with(b"==") {
			t.truncate(t.len() - 2);
		} else if t.ends_with(b"=") {
			t.truncate(t.len() - 1);
		}
	}
	if t.len() % 4 == 1 {
		return None;
	}
	let mut out = Vec::new();
	let mut acc = 0u32;
	let mut bits = 0;
	for c in t {
		let v = B64.iter().position(|&x| x == c)? as u32;
		acc = (acc << 6) | v;
		bits += 6;
		if bits >= 8 {
			bits -= 8;
			out.push((acc >> bits) as u8);
		}
	}
	Some(out)
}

fn convert_def() -> NativeTypeDef {
	nt("System", "Convert")
		.field("DBNull", "object", true, NInit::Null)
		.methods(convert_numeric("Int32", -2147483648.0, 2147483647.0, false))
		.methods(convert_numeric("Int16", -32768.0, 32767.0, false))
		.methods(convert_numeric("Byte", 0.0, 255.0, false))
		.methods(convert_numeric("SByte", -128.0, 127.0, false))
		.methods(convert_numeric("UInt16", 0.0, 65535.0, false))
		.methods(convert_numeric("UInt32", 0.0, 4294967295.0, true))
		.m("static ToInt64(string)", |rt, a, _| {
			let Some(s) = opt_str(rt, a[0]) else { return Ok(Value::I8(0)) };
			match parse_int_strict(&lossy(&s)) {
				Some(b) => Ok(Value::I8(b as i64)),
				None => Err(rt.exception("System.FormatException", Some("Input string was not in a correct format."))),
			}
		})
		.m("static ToInt64(int)", |_, a, _| Ok(Value::I8(a[0].i4() as i64)))
		.m("static ToInt64(double)", |_, a, _| Ok(Value::I8(round_even(a[0].f()) as i64)))
		.m("static ToInt64(object)", |rt, a, _| {
			let v = rt.boxed_parts(a[0]).map(|x| x.1).unwrap_or(a[0]);
			Ok(Value::I8(match v {
				Value::I8(x) => x,
				o => o.f().trunc() as i64,
			}))
		})
		.m("static ToInt64(string,int)", |rt, a, _| {
			let s = rt.string(a[0]);
			let r = match a[1].i4() {
				16 => i128::from_str_radix(&s, 16).ok(),
				2 => i128::from_str_radix(&s, 2).ok(),
				8 => i128::from_str_radix(&s, 8).ok(),
				_ => s.trim().parse::<i128>().ok(),
			};
			match r {
				Some(v) => Ok(Value::I8(v as i64)),
				None => Err(rt.exception("System.FormatException", Some("Could not find any recognizable digits."))),
			}
		})
		.m("static ToDouble(string)", |rt, a, _| {
			let Some(s) = opt_str(rt, a[0]) else { return Ok(Value::F(0.0)) };
			match parse_float_strict(&lossy(&s)) {
				Some(f) => Ok(Value::F(f)),
				None => Err(rt.exception("System.FormatException", Some("Input string was not in a correct format."))),
			}
		})
		.m("static ToDouble(int)", |_, a, _| Ok(Value::F(a[0].i4() as f64)))
		.m("static ToDouble(long)", |_, a, _| Ok(Value::F(a[0].i8() as f64)))
		.m("static ToDouble(float)", |_, a, _| Ok(Value::F(a[0].f())))
		.m("static ToDouble(object)", |rt, a, _| {
			if a[0].is_null() {
				return Ok(Value::F(0.0));
			}
			if let Some((_, v)) = rt.boxed_parts(a[0]) {
				return Ok(Value::F(num_of(v)));
			}
			let s = lossy(&rt.js_string(a[0]));
			Ok(Value::F(parse_float_strict(&s).unwrap_or(0.0)))
		})
		.m("static ToSingle(string)", |rt, a, _| {
			let s = rt.string(a[0]);
			Ok(Value::F(js_number(&s) as f32 as f64))
		})
		.m("static ToSingle(double)", |_, a, _| Ok(Value::F(a[0].f() as f32 as f64)))
		.m("static ToSingle(int)", |_, a, _| Ok(Value::F(a[0].i4() as f32 as f64)))
		.m("static ToBoolean(string)", |rt, a, _| {
			let t = js_trim(&lossy(&rt.js_string(a[0]))).to_lowercase();
			match t.as_str() {
				"true" => ok_i(1),
				"false" => ok_i(0),
				_ => Err(rt.exception("System.FormatException", Some("String was not recognized as a valid Boolean."))),
			}
		})
		.m("static ToBoolean(int)", |_, a, _| ok_b(a[0].i4() != 0))
		.m("static ToBoolean(object)", |rt, a, _| {
			let v = rt.boxed_parts(a[0]).map(|x| x.1).unwrap_or(a[0]);
			ok_b(v.truthy())
		})
		.m("static ToChar(int)", |_, a, _| ok_i(a[0].i4() & 0xffff))
		.m("static ToChar(string)", |rt, a, _| match opt_str(rt, a[0]) {
			Some(s) if s.len() == 1 => ok_i(s[0] as i32),
			_ => Err(rt.exception("System.FormatException", Some("String must be exactly one character long."))),
		})
		.m("static ToString(int)", |rt, a, _| ret_s(rt, &a[0].i4().to_string()))
		.m("static ToString(long)", |rt, a, _| ret_s(rt, &a[0].i8().to_string()))
		.m("static ToString(double)", |rt, a, _| ret_s(rt, &format_double(a[0].f(), false)))
		.m("static ToString(bool)", |rt, a, _| ret_s(rt, if a[0].truthy() { "True" } else { "False" }))
		.m("static ToString(char)", |rt, a, _| ret_str(rt, vec![a[0].i4() as u16]))
		.m("static ToString(object)", |rt, a, _| {
			let s = rt.to_str(a[0], None)?;
			ret_str(rt, s)
		})
		.m("static ToString(int,int)", |rt, a, _| {
			let r = a[1].i4();
			let s = if r == 10 { a[0].i4().to_string() } else { radix(a[0].i4() as u32 as u64, r as u32) };
			ret_s(rt, &s)
		})
		.m("static ToString(long,int)", |rt, a, _| {
			let r = a[1].i4();
			let s = if r == 10 { a[0].i8().to_string() } else { radix(a[0].i8() as u64, r as u32) };
			ret_s(rt, &s)
		})
		.m("static ToString(byte,int)", |rt, a, _| ret_s(rt, &radix(a[0].i4() as u64, a[1].i4() as u32)))
		.m("static ToBase64String(byte[])", |rt, a, _| {
			let b: Vec<u8> = rt.array_items(a[0]).iter().map(|v| v.i4() as u8).collect();
			ret_s(rt, &b64_encode(&b))
		})
		.m("static FromBase64String(string)", |rt, a, _| {
			let s = lossy(&rt.js_string(a[0]));
			match b64_decode(&s) {
				Some(b) => {
					let vals: Vec<Value> = b.iter().map(|&x| Value::I4(x as i32)).collect();
					let t = rt.wk.byte;
					Ok(rt.array_from(t, &vals))
				}
				None => Err(rt.exception("System.FormatException", Some("The input is not a valid Base-64 string."))),
			}
		})
		.m("static ChangeType(object,System.Type)", |rt, a, _| {
			let t = rt.type_of_type_object(a[1]).unwrap_or(rt.wk.object);
			let v = rt.boxed_parts(a[0]).map(|x| x.1).unwrap_or(a[0]);
			if t == rt.wk.string {
				let s = rt.to_str(a[0], None)?;
				return ret_str(rt, s);
			}
			if let Some(p) = rt.t(t).prim {
				let n = match opt_str(rt, v) {
					Some(s) => js_number(&lossy(&s)),
					None => num_of(v),
				};
				let bv = match p {
					Prim::I8 | Prim::U8 => Value::I8(n.trunc() as i64),
					Prim::R8 | Prim::R4 => Value::F(n),
					_ => Value::I4(js_to_int32(n.trunc())),
				};
				return Ok(rt.box_(bv, t));
			}
			Ok(a[0])
		})
}

fn radix(mut v: u64, r: u32) -> String {
	if !(2..=36).contains(&r) {
		return v.to_string();
	}
	if v == 0 {
		return "0".into();
	}
	let mut out = Vec::new();
	while v > 0 {
		out.push(std::char::from_digit((v % r as u64) as u32, r).unwrap());
		v /= r as u64;
	}
	out.iter().rev().collect()
}

fn special_folder(id: i32) -> &'static str {
	match id {
		0 | 16 => "C:\\Documents and Settings\\user\\Desktop",
		2 => "C:\\Documents and Settings\\user\\Start Menu\\Programs",
		5 => "C:\\Documents and Settings\\user\\My Documents",
		6 => "C:\\Documents and Settings\\user\\Favorites",
		26 => "C:\\Documents and Settings\\user\\Application Data",
		28 => "C:\\Documents and Settings\\user\\Local Settings\\Application Data",
		35 => "C:\\Documents and Settings\\All Users\\Application Data",
		36 => "C:\\WINDOWS",
		37 => "C:\\WINDOWS\\system32",
		38 => "C:\\Program Files",
		39 => "C:\\Documents and Settings\\user\\My Documents\\My Pictures",
		43 => "C:\\Program Files\\Common Files",
		_ => "",
	}
}

fn environment_def() -> NativeTypeDef {
	nt("System", "Environment")
		.m("static get_NewLine()", |rt, _, _| ret_s(rt, "\r\n"))
		.m("static get_TickCount()", |rt, _, _| {
			if let Some(t) = rt.host.tick_count() {
				return ok_i(t);
			}
			let now = rt.host.now_ms();
			ok_i(js_to_int32(now - rt.env_start))
		})
		.m("static Exit(int)", |rt, a, _| {
			rt.exit_code = a[0].i4();
			Err(Throw::Exit(a[0].i4()))
		})
		.m("static FailFast(string)", |rt, a, _| {
			let mut s = opt_str(rt, a[0]).unwrap_or_default();
			s.extend(s16("\r\n"));
			rt.host.write(2, &s);
			Err(Throw::Exit(-2146232797))
		})
		.m("static get_ExitCode()", |rt, _, _| ok_i(rt.exit_code))
		.m("static set_ExitCode(int)", |rt, a, _| {
			rt.exit_code = a[0].i4();
			ok_null()
		})
		.m("static GetCommandLineArgs()", |rt, _, _| {
			let args = rt.command_line_args.clone();
			Ok(rt.string_array(&args))
		})
		.m("static get_CommandLine()", |rt, _, _| {
			let s = rt.command_line_args.iter().map(|s| if s.contains(' ') { format!("\"{s}\"") } else { s.clone() }).collect::<Vec<_>>().join(" ");
			ret_s(rt, &s)
		})
		.m("static get_CurrentDirectory()", |rt, _, _| {
			let d = rt.base_directory.trim_end_matches('\\').to_string();
			ret_s(rt, &d)
		})
		.m("static set_CurrentDirectory(string)", |_, _, _| ok_null())
		.m("static get_MachineName()", |rt, _, _| ret_s(rt, "VIBEOS"))
		.m("static get_UserName()", |rt, _, _| ret_s(rt, "user"))
		.m("static get_UserDomainName()", |rt, _, _| ret_s(rt, "VIBEOS"))
		.m("static get_UserInteractive()", |_, _, _| ok_i(1))
		.m("static get_ProcessorCount()", |_, _, _| ok_i(1))
		.m("static get_Is64BitProcess()", |_, _, _| ok_i(0))
		.m("static get_Is64BitOperatingSystem()", |_, _, _| ok_i(0))
		.m("static get_SystemDirectory()", |rt, _, _| ret_s(rt, "C:\\Windows\\system32"))
		.m("static get_StackTrace()", |rt, _, _| {
			let s = rt.stack_trace();
			ret_s(rt, &s)
		})
		.m("static get_HasShutdownStarted()", |_, _, _| ok_i(0))
		.m("static get_Version()", |rt, _, _| {
			let t = rt.ty("System.Version")?;
			Ok(rt.new_object_with(t, Host::Version([4, 0, 30319, 42000])))
		})
		.m("static get_OSVersion()", |rt, _, _| {
			let t = rt.ty("System.OperatingSystem")?;
			Ok(rt.new_object_with(t, Host::Os))
		})
		.m("static get_WorkingSet()", |_, _, _| Ok(Value::I8(16 * 1024 * 1024)))
		.m("static GetEnvironmentVariable(string)", |rt, a, _| {
			let n = rt.string(a[0]);
			match rt.host.get_env(&n) {
				Some(v) => ret_s(rt, &v),
				None => ok_null(),
			}
		})
		.m("static GetEnvironmentVariable(string,System.EnvironmentVariableTarget)", |rt, a, _| {
			let n = rt.string(a[0]);
			match rt.host.get_env(&n) {
				Some(v) => ret_s(rt, &v),
				None => ok_null(),
			}
		})
		.m("static SetEnvironmentVariable(string,string)", |_, _, _| ok_null())
		.m("static ExpandEnvironmentVariables(string)", |rt, a, _| {
			let s = lossy(&rt.js_string(a[0]));
			let mut out = String::new();
			let mut rest = s.as_str();
			while let Some(p) = rest.find('%') {
				out.push_str(&rest[..p]);
				let after = &rest[p + 1..];
				match after.find('%') {
					Some(q) if q > 0 => {
						let name = &after[..q];
						match rt.host.get_env(name) {
							Some(v) => out.push_str(&v),
							None => {
								out.push('%');
								out.push_str(name);
								out.push('%');
							}
						}
						rest = &after[q + 1..];
					}
					_ => {
						out.push('%');
						rest = after;
					}
				}
			}
			out.push_str(rest);
			ret_s(rt, &out)
		})
		.m("static GetFolderPath(System.Environment+SpecialFolder)", |rt, a, _| ret_s(rt, special_folder(a[0].i4())))
		.m("static GetLogicalDrives()", |rt, _, _| Ok(rt.string_array(&["A:\\".into(), "C:\\".into()])))
}

fn operating_system() -> NativeTypeDef {
	nt("System", "OperatingSystem")
		.m("get_Platform()", |_, _, _| ok_i(2))
		.m("get_Version()", |rt, _, _| {
			let t = rt.ty("System.Version")?;
			Ok(rt.new_object_with(t, Host::Version([5, 1, 2600, 0])))
		})
		.m("get_ServicePack()", |rt, _, _| ret_s(rt, "Service Pack 3"))
		.m("get_VersionString()", |rt, _, _| ret_s(rt, "Microsoft Windows NT 5.1.2600.0 Service Pack 3"))
		.m("virtual ToString()", |rt, _, _| ret_s(rt, "Microsoft Windows NT 5.1.2600.0 Service Pack 3"))
}

const ENC_NAMES: [&str; 4] = ["utf-8", "ascii", "utf-16le", "windows-1252"];

fn enc_of(rt: &Runtime, v: Value) -> u8 {
	match rt.host(v) {
		Some(Host::Encoding(e)) => *e,
		_ => 0,
	}
}

pub fn encode(enc: u8, s: &[u16]) -> Vec<u8> {
	match enc {
		2 => s.iter().flat_map(|c| [(*c & 0xff) as u8, (*c >> 8) as u8]).collect(),
		0 => String::from_utf16_lossy(s).into_bytes(),
		_ => s.iter().map(|&c| if c < 0x100 { c as u8 } else { 0x3f }).collect(),
	}
}

const CP1252: [u16; 32] = [
	0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178,
];

pub fn decode(enc: u8, b: &[u8]) -> Vec<u16> {
	match enc {
		1 => b.iter().map(|&c| (c & 0x7f) as u16).collect(),
		3 => b.iter().map(|&c| if (0x80..0xa0).contains(&c) { CP1252[(c - 0x80) as usize] } else { c as u16 }).collect(),
		2 => b.chunks(2).map(|c| if c.len() == 2 { u16::from_le_bytes([c[0], c[1]]) } else { 0xfffd }).collect(),
		_ => String::from_utf8_lossy(b).encode_utf16().collect(),
	}
}

fn enc_obj(rt: &mut Runtime, e: u8) -> NResult {
	let t = rt.ty("System.Text.Encoding")?;
	Ok(rt.new_object_with(t, Host::Encoding(e)))
}

fn bytes_of(rt: &Runtime, v: Value) -> Vec<u8> {
	rt.array_items(v).iter().map(|x| x.i4() as u8).collect()
}

fn encoding_def() -> NativeTypeDef {
	nt("System.Text", "Encoding")
		.lenient()
		.m("static get_UTF8()", |rt, _, _| enc_obj(rt, 0))
		.m("static get_ASCII()", |rt, _, _| enc_obj(rt, 1))
		.m("static get_Unicode()", |rt, _, _| enc_obj(rt, 2))
		.m("static get_Default()", |rt, _, _| enc_obj(rt, 3))
		.m("static GetEncoding(int)", |rt, a, _| {
			let e = match a[0].i4() {
				65001 => 0,
				1200 => 2,
				_ => 3,
			};
			enc_obj(rt, e)
		})
		.m("virtual GetBytes(string)", |rt, a, _| {
			let e = enc_of(rt, a[0]);
			let Some(s) = opt_str(rt, a[1]) else { return Err(arg_null(rt, "s")) };
			let b: Vec<Value> = encode(e, &s).iter().map(|&x| Value::I4(x as i32)).collect();
			let t = rt.wk.byte;
			Ok(rt.array_from(t, &b))
		})
		.m("virtual GetString(byte[])", |rt, a, _| {
			let e = enc_of(rt, a[0]);
			not_null(rt, a[1], "bytes")?;
			let b = bytes_of(rt, a[1]);
			ret_str(rt, decode(e, &b))
		})
		.m("virtual GetString(byte[],int,int)", |rt, a, _| {
			let e = enc_of(rt, a[0]);
			not_null(rt, a[1], "bytes")?;
			let b = bytes_of(rt, a[1]);
			let s = (a[2].i4().max(0) as usize).min(b.len());
			let n = (a[3].i4().max(0) as usize).min(b.len() - s);
			ret_str(rt, decode(e, &b[s..s + n]))
		})
		.m("virtual GetByteCount(string)", |rt, a, _| {
			let e = enc_of(rt, a[0]);
			let s = arg_s(rt, a[1]);
			ok_i(encode(e, &s).len() as i32)
		})
		.m("virtual get_WebName()", |rt, a, _| {
			let e = enc_of(rt, a[0]);
			ret_s(rt, ENC_NAMES[e as usize])
		})
		.m("virtual get_EncodingName()", |rt, a, _| {
			let e = enc_of(rt, a[0]);
			ret_s(rt, ENC_NAMES[e as usize])
		})
}

fn char_enum(rt: &Runtime, v: Value) -> (ObjId, i32) {
	match rt.host(v) {
		Some(Host::CharEnum(s, i)) => (*s, *i),
		_ => (0, 0),
	}
}

pub fn text_types() -> Vec<NativeTypeDef> {
	vec![
		string_methods(nt("System", "String").sealed().ifaces(&["System.IComparable", "System.ICloneable", "System.IConvertible", "System.Collections.Generic.IEnumerable`1<char>", "System.IEquatable`1<string>"]).field("Empty", "string", true, NInit::Str(""))),
		nt("System", "StringComparison").enum_values(&[("CurrentCulture", 0), ("CurrentCultureIgnoreCase", 1), ("InvariantCulture", 2), ("InvariantCultureIgnoreCase", 3), ("Ordinal", 4), ("OrdinalIgnoreCase", 5)]),
		nt("System", "StringSplitOptions").enum_values(&[("None", 0), ("RemoveEmptyEntries", 1)]),
		nt("System", "MidpointRounding").enum_values(&[("ToEven", 0), ("AwayFromZero", 1)]),
		nt("System", "ConsoleColor").enum_values(&[
			("Black", 0),
			("DarkBlue", 1),
			("DarkGreen", 2),
			("DarkCyan", 3),
			("DarkRed", 4),
			("DarkMagenta", 5),
			("DarkYellow", 6),
			("Gray", 7),
			("DarkGray", 8),
			("Blue", 9),
			("Green", 10),
			("Cyan", 11),
			("Red", 12),
			("Magenta", 13),
			("Yellow", 14),
			("White", 15),
		]),
		nt("System", "ConsoleKey").enum_values(&[("Enter", 13), ("Escape", 27), ("Spacebar", 32)]),
		nt("System", "Environment+SpecialFolder").enum_values(&[
			("Desktop", 0),
			("Programs", 2),
			("Personal", 5),
			("MyDocuments", 5),
			("Favorites", 6),
			("DesktopDirectory", 16),
			("ApplicationData", 26),
			("LocalApplicationData", 28),
			("CommonApplicationData", 35),
			("Windows", 36),
			("System", 37),
			("ProgramFiles", 38),
			("MyPictures", 39),
			("CommonProgramFiles", 43),
		]),
		nt("System", "EnvironmentVariableTarget").enum_values(&[("Process", 0), ("User", 1), ("Machine", 2)]),
		nt("System", "PlatformID").enum_values(&[("Win32S", 0), ("Win32Windows", 1), ("Win32NT", 2), ("WinCE", 3), ("Unix", 4)]),
		nt("System.Globalization", "NumberStyles").enum_values(&[("None", 0), ("Integer", 7), ("HexNumber", 0x203), ("Number", 111), ("Float", 167), ("Any", 511), ("AllowHexSpecifier", 0x200)]).flags_enum(),
		nt("System.Globalization", "CultureInfo")
			.ifaces(&["System.IFormatProvider"])
			.lenient()
			.m("static get_InvariantCulture()", |rt, _, _| {
				let t = rt.ty("System.Globalization.CultureInfo")?;
				Ok(Value::Obj(rt.new_object(t)))
			})
			.m("static get_CurrentCulture()", |rt, _, _| {
				let t = rt.ty("System.Globalization.CultureInfo")?;
				Ok(Value::Obj(rt.new_object(t)))
			})
			.m("static get_CurrentUICulture()", |rt, _, _| {
				let t = rt.ty("System.Globalization.CultureInfo")?;
				Ok(Value::Obj(rt.new_object(t)))
			})
			.m("virtual get_Name()", |rt, _, _| ret_s(rt, "en-US"))
			.m("virtual ToString()", |rt, _, _| ret_s(rt, "en-US")),
		encoding_def(),
		nt("System", "CharEnumerator")
			.ifaces(&["System.Collections.Generic.IEnumerator`1<char>", "System.IDisposable"])
			.m("MoveNext()", |rt, a, _| {
				let (s, i) = char_enum(rt, a[0]);
				let len = rt.str_of(Value::Obj(s)).map(|x| x.len()).unwrap_or(0) as i32;
				rt.set_host(a[0], Host::CharEnum(s, i + 1));
				ok_b(i + 1 < len)
			})
			.m("get_Current()", |rt, a, _| {
				let (s, i) = char_enum(rt, a[0]);
				ok_i(rt.str_of(Value::Obj(s)).and_then(|x| x.get(i as usize).copied()).unwrap_or(0) as i32)
			})
			.m("Reset()", |rt, a, _| {
				let (s, _) = char_enum(rt, a[0]);
				rt.set_host(a[0], Host::CharEnum(s, -1));
				ok_null()
			})
			.m("Dispose()", |_, _, _| ok_null()),
		string_builder(),
		console_def(),
		nt("System", "ConsoleKeyInfo")
			.kind(TypeKind::ValueType)
			.m("get_KeyChar()", |rt, a, _| {
				let v = rt.val(a[0]);
				ok_i(match rt.host(v) {
					Some(Host::KeyInfo(c, _)) => *c,
					_ => 0,
				})
			})
			.m("get_Key()", |rt, a, _| {
				let v = rt.val(a[0]);
				ok_i(match rt.host(v) {
					Some(Host::KeyInfo(_, k)) => *k,
					_ => 0,
				})
			})
			.m("get_Modifiers()", |_, _, _| ok_i(0)),
		nt("System.IO", "TextWriter")
			.abstract_()
			.methods(console_writers(false, false))
			.methods(console_writers(true, false))
			.m("virtual Flush()", |_, _, _| ok_null())
			.m("virtual Close()", |_, _, _| ok_null())
			.m("virtual Dispose()", |_, _, _| ok_null())
			.m("virtual get_NewLine()", |rt, _, _| ret_s(rt, "\r\n")),
		nt("System.IO", "TextReader")
			.abstract_()
			.m("virtual ReadLine()", |rt, a, _| {
				if matches!(rt.host(a[0]), Some(Host::Reader(true))) {
					if let Some(s) = read_line(rt) {
						return ret_str(rt, s);
					}
				}
				ok_null()
			})
			.m("virtual ReadToEnd()", |rt, _, _| ret_s(rt, ""))
			.m("virtual Dispose()", |_, _, _| ok_null())
			.m("virtual Close()", |_, _, _| ok_null()),
		math_def(),
		convert_def(),
		environment_def(),
		operating_system(),
	]
}
