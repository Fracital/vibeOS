// Smaller JDK and library intrinsics: TimeZone, management, security, the jar-backed
// java.nio.file paths, the in-memory selector, and the jopt-simple shim used when Minecraft
// runs without its libraries.

use std::collections::HashMap;

use crate::heap::{ArrayData, NativeData, Ref, Value, NULL};
use crate::vm::{JResult, Vm};

use super::{arg, int, jstr, reg, stub};

fn path_of(vm: &Vm, r: Option<Ref>) -> String {
	match r.and_then(|r| vm.native(r)) {
		Some(NativeData::Text(p)) => p.clone(),
		_ => String::new(),
	}
}

fn jar_path(vm: &mut Vm, p: &str) -> JResult<Value> {
	let norm = format!("/{}", p.trim_start_matches('/').trim_end_matches('/'));
	Ok(vm.create_object("java/nio/file/Path", Some(NativeData::Text(norm)))?.into())
}

fn raw_path(vm: &mut Vm, p: String) -> JResult<Value> {
	Ok(vm.create_object("java/nio/file/Path", Some(NativeData::Text(p)))?.into())
}

struct Digest {
	algorithm: String,
	data: Vec<u8>,
}

struct OptParser {
	specs: Vec<(String, Ref)>,
}

struct OptSpec {
	name: String,
	default: Option<Ref>,
	typ: String,
}

struct OptSet {
	parsed: HashMap<String, String>,
}

fn fill_random(vm: &mut Vm, r: Option<Ref>) {
	let n = vm.byte_array(r).map(|b| b.len()).unwrap_or(0);
	let bytes: Vec<i8> = (0..n).map(|_| ((super::lang::next_random(vm) * 256.0) as i32 - 128) as i8).collect();
	if let Some(b) = vm.byte_array_mut(r) {
		b.copy_from_slice(&bytes);
	}
}

pub(super) fn register(vm: &mut Vm) {
	reg(vm, "java/util/TimeZone", "getSystemTimeZoneID", "*", |vm, _| jstr(vm, "UTC"));
	reg(vm, "java/util/TimeZone", "getSystemGMTOffsetID", "()Ljava/lang/String;", |vm, _| jstr(vm, "GMT+00:00"));
	reg(vm, "sun/util/calendar/ZoneInfo", "getTimeZone", "(Ljava/lang/String;)Ljava/util/TimeZone;", |vm, a| {
		let id = if arg(a, 0).is_null() { "UTC".to_string() } else { vm.extract_string(arg(a, 0)) };
		if id == "UTC" {
			if let Some(z) = vm.st.utc_zone {
				return Ok(z.into());
			}
		}
		let tz = vm.create_object("java/util/SimpleTimeZone", None)?;
		let ids = jstr(vm, &id)?;
		vm.invoke_special("java/util/SimpleTimeZone", "<init>", "(ILjava/lang/String;)V", &[tz.into(), Value::Int(0), ids])?;
		if id == "UTC" {
			vm.pinned.push(tz);
			vm.st.utc_zone = Some(tz);
		}
		Ok(tz.into())
	});
	let m = "sun/management/VMManagementImpl";
	reg(vm, m, "getVersion0", "()Ljava/lang/String;", |vm, _| jstr(vm, "1.2"));
	reg(vm, m, "initOptionalSupportFields", "()V", |_, _| Ok(Value::Void));
	reg(vm, m, "getStartupTime", "()J", |_, _| Ok(Value::Long(super::now_millis_pub())));
	reg(vm, m, "getVmArguments0", "()[Ljava/lang/String;", |vm, _| Ok(vm.new_obj_array("java/lang/String", 0)?.into()));
	reg(vm, m, "getAvailableProcessors", "()I", |_, _| Ok(Value::Int(4)));

	reg(vm, "java/security/SecureRandom", "<init>", "()V", |_, _| Ok(Value::Void));
	reg(vm, "java/security/SecureRandom", "<init>", "([B)V", |_, _| Ok(Value::Void));
	reg(vm, "java/security/SecureRandom", "nextBytes", "([B)V", |vm, a| {
		fill_random(vm, arg(a, 1).r());
		Ok(Value::Void)
	});
	reg(vm, "java/security/SecureRandom", "generateSeed", "(I)[B", |vm, a| {
		let r = vm.new_prim_array(8, arg(a, 1).i().max(0))?;
		fill_random(vm, Some(r));
		Ok(r.into())
	});
	reg(vm, "java/security/KeyFactory", "getInstance", "*", |vm, a| {
		let alg = vm.extract_string(arg(a, 0));
		Ok(vm.create_object("java/security/KeyFactory", Some(NativeData::Text(alg)))?.into())
	});
	reg(vm, "java/security/KeyFactory", "generatePublic", "(Ljava/security/spec/KeySpec;)Ljava/security/PublicKey;", |vm, a| {
		let k = vm.create_object("java/security/PublicKey", None)?;
		vm.set_field(k, "spec", "Ljava/lang/Object;", arg(a, 1));
		Ok(k.into())
	});
	reg(vm, "java/security/MessageDigest", "getInstance", "*", |vm, a| {
		let alg = vm.extract_string(arg(a, 0));
		Ok(vm.create_object("java/security/MessageDigest", Some(NativeData::Any(Box::new(Digest { algorithm: alg, data: Vec::new() }))))?.into())
	});
	reg(vm, "java/security/MessageDigest", "update", "([B)V", |vm, a| {
		let b: Vec<u8> = vm.byte_array(arg(a, 1).r()).map(|b| b.iter().map(|&x| x as u8).collect()).unwrap_or_default();
		if let Some(d) = vm.native_any_mut::<Digest>(a[0].r().unwrap()) {
			d.data.extend(b);
		}
		Ok(Value::Void)
	});
	reg(vm, "java/security/MessageDigest", "update", "([BII)V", |vm, a| {
		let (off, len) = (arg(a, 2).i().max(0) as usize, arg(a, 3).i().max(0) as usize);
		let b: Vec<u8> = vm.byte_array(arg(a, 1).r()).map(|b| b.iter().skip(off).take(len).map(|&x| x as u8).collect()).unwrap_or_default();
		if let Some(d) = vm.native_any_mut::<Digest>(a[0].r().unwrap()) {
			d.data.extend(b);
		}
		Ok(Value::Void)
	});
	// the TS digest is an FNV-1a based placeholder, not a real SHA/MD5; kept identical for parity
	reg(vm, "java/security/MessageDigest", "digest", "*", |vm, a| {
		let extra: Vec<u8> = if a.len() > 1 { vm.byte_array(arg(a, 1).r()).map(|b| b.iter().map(|&x| x as u8).collect()).unwrap_or_default() } else { Vec::new() };
		let (alg, data) = match vm.native_any_mut::<Digest>(a[0].r().unwrap()) {
			Some(d) => {
				d.data.extend(extra);
				(d.algorithm.to_uppercase(), std::mem::take(&mut d.data))
			}
			None => ("SHA-1".into(), extra),
		};
		let n = if alg.contains("256") { 32 } else if alg.contains("MD5") { 16 } else { 20 };
		let mut h: u32 = 0x811c9dc5;
		for b in &data {
			h = (h ^ *b as u32).wrapping_mul(0x01000193);
		}
		let mut out = vec![0u8; n];
		for (i, o) in out.iter_mut().enumerate() {
			h = (h ^ (i as u32 * 31 + 17)).wrapping_mul(0x01000193);
			*o = (h >> ((i & 3) * 8)) as u8;
		}
		Ok(vm.new_byte_array(&out).into())
	});

	// jar-backed java.nio.file (CraftingManager, AdvancementManager walk the client jar)
	reg(vm, "java/nio/file/FileSystems", "newFileSystem", "(Ljava/net/URI;Ljava/util/Map;Ljava/lang/ClassLoader;)Ljava/nio/file/FileSystem;", |vm, a| {
		let u = vm.invoke_virtual("java/net/URI", "toString", "()Ljava/lang/String;", &[arg(a, 0)])?;
		let us = vm.extract_string(u);
		if us.starts_with("jar:") {
			return Ok(vm.create_object("java/nio/file/FileSystem", Some(NativeData::Text(us)))?.into());
		}
		Err(vm.throwable("java/nio/file/ProviderNotFoundException", Some(&format!("Provider not found for {us}"))))
	});
	reg(vm, "java/nio/file/FileSystem", "getPath", "(Ljava/lang/String;[Ljava/lang/String;)Ljava/nio/file/Path;", |vm, a| {
		let mut p = vm.extract_string(arg(a, 1));
		let more: Vec<Option<Ref>> = vm.ref_array(arg(a, 2).r()).map(|x| x.to_vec()).unwrap_or_default();
		for s in more {
			let s = vm.str_of(s);
			if !s.is_empty() {
				p = if p.ends_with('/') { p + &s } else { format!("{p}/{s}") };
			}
		}
		jar_path(vm, &p)
	});
	reg(vm, "java/nio/file/FileSystem", "close", "()V", |_, _| Ok(Value::Void));
	reg(vm, "java/nio/file/Path", "toString", "()Ljava/lang/String;", |vm, a| {
		let p = path_of(vm, arg(a, 0).r());
		jstr(vm, &p)
	});
	reg(vm, "java/nio/file/Path", "relativize", "(Ljava/nio/file/Path;)Ljava/nio/file/Path;", |vm, a| {
		let base = path_of(vm, arg(a, 0).r());
		let other = path_of(vm, arg(a, 1).r());
		let prefix = if base.ends_with('/') { base } else { format!("{base}/") };
		let rel = match other.strip_prefix(&prefix) {
			Some(r) => r.to_string(),
			None => other.trim_start_matches('/').to_string(),
		};
		raw_path(vm, rel)
	});
	reg(vm, "java/nio/file/Path", "getFileName", "()Ljava/nio/file/Path;", |vm, a| {
		let p = path_of(vm, arg(a, 0).r());
		let f = p.rsplit('/').next().unwrap_or(&p).to_string();
		raw_path(vm, f)
	});
	fn walk(vm: &mut Vm, p: Value) -> JResult<Value> {
		let start = path_of(vm, p.r());
		let entries = vm.classpath.list_resources(&start);
		let list = vm.create_object("java/util/ArrayList", None)?;
		vm.invoke_special("java/util/ArrayList", "<init>", "(I)V", &[list.into(), Value::Int(entries.len() as i32)])?;
		for e in entries {
			let jp = jar_path(vm, &e)?;
			vm.invoke_virtual("java/util/ArrayList", "add", "(Ljava/lang/Object;)Z", &[list.into(), jp])?;
		}
		vm.invoke_virtual("java/util/Collection", "stream", "()Ljava/util/stream/Stream;", &[list.into()])
	}
	reg(vm, "java/nio/file/Files", "walk", "(Ljava/nio/file/Path;[Ljava/nio/file/FileVisitOption;)Ljava/util/stream/Stream;", |vm, a| walk(vm, arg(a, 0)));
	reg(vm, "java/nio/file/Files", "walk", "(Ljava/nio/file/Path;I[Ljava/nio/file/FileVisitOption;)Ljava/util/stream/Stream;", |vm, a| walk(vm, arg(a, 0)));
	fn open(vm: &mut Vm, p: Value) -> JResult<Value> {
		let clean = path_of(vm, p.r()).trim_start_matches('/').to_string();
		match vm.classpath.get_resource(&clean) {
			Some(d) => super::lang::make_bais(vm, d),
			None => Err(vm.throwable("java/nio/file/NoSuchFileException", Some(&clean))),
		}
	}
	fn reader(vm: &mut Vm, p: Value) -> JResult<Value> {
		let bis = open(vm, p)?;
		let isr = vm.create_object("java/io/InputStreamReader", None)?;
		let enc = jstr(vm, "UTF-8")?;
		vm.invoke_special("java/io/InputStreamReader", "<init>", "(Ljava/io/InputStream;Ljava/lang/String;)V", &[isr.into(), bis, enc])?;
		let br = vm.create_object("java/io/BufferedReader", None)?;
		vm.invoke_special("java/io/BufferedReader", "<init>", "(Ljava/io/Reader;)V", &[br.into(), isr.into()])?;
		Ok(br.into())
	}
	reg(vm, "java/nio/file/Files", "newInputStream", "(Ljava/nio/file/Path;[Ljava/nio/file/OpenOption;)Ljava/io/InputStream;", |vm, a| open(vm, arg(a, 0)));
	reg(vm, "java/nio/file/Files", "newBufferedReader", "(Ljava/nio/file/Path;)Ljava/io/BufferedReader;", |vm, a| reader(vm, arg(a, 0)));
	reg(vm, "java/nio/file/Files", "newBufferedReader", "(Ljava/nio/file/Path;Ljava/nio/charset/Charset;)Ljava/io/BufferedReader;", |vm, a| reader(vm, arg(a, 0)));
	reg(vm, "java/nio/file/Files", "exists", "(Ljava/nio/file/Path;[Ljava/nio/file/LinkOption;)Z", |vm, a| {
		match arg(a, 0).r().and_then(|r| vm.native(r)) {
			Some(NativeData::Text(p)) => {
				let p = p.clone();
				Ok(int(vm.classpath.has_resource_or_dir(&p)))
			}
			_ => Ok(int(false)),
		}
	});

	// in-memory selector for Netty NioEventLoopGroup with local channels
	reg(vm, "sun/nio/ch/WindowsSelectorProvider", "openSelector", "()Ljava/nio/channels/spi/AbstractSelector;", |vm, a| {
		let sel = vm.create_object("java/nio/channels/spi/AbstractSelector", None)?;
		vm.set_field(sel, "provider", "Ljava/nio/channels/spi/SelectorProvider;", arg(a, 0));
		let open = vm.create_object("java/util/concurrent/atomic/AtomicBoolean", None)?;
		vm.set_field(open, "value", "I", Value::Int(1));
		vm.set_field(sel, "selectorOpen", "Ljava/util/concurrent/atomic/AtomicBoolean;", open.into());
		Ok(sel.into())
	});
	let sel = "java/nio/channels/spi/AbstractSelector";
	for n in ["selectedKeys", "keys"] {
		reg(vm, sel, n, "()Ljava/util/Set;", |vm, _| {
			let s = vm.create_object("java/util/HashSet", None)?;
			vm.invoke_special("java/util/HashSet", "<init>", "()V", &[s.into()])?;
			Ok(s.into())
		});
	}
	reg(vm, sel, "select", "()I", |_, _| Ok(Value::Int(0)));
	reg(vm, sel, "select", "(J)I", |_, _| Ok(Value::Int(0)));
	reg(vm, sel, "selectNow", "()I", |_, _| Ok(Value::Int(0)));
	reg(vm, sel, "wakeup", "()Ljava/nio/channels/Selector;", |_, a| Ok(arg(a, 0)));
	reg(vm, sel, "implCloseSelector", "()V", |_, _| Ok(Value::Void));

	stub(vm, "java/util/Arrays", "copyOf", "*", |vm, a| {
		let src = arg(a, 0).r().ok_or_else(|| vm.npe("copyOf"))?;
		let n = arg(a, 1).i();
		let is_ref = matches!(vm.array(src), Some(ArrayData::Ref(_)));
		let out = if is_ref { vm.new_obj_array("java/lang/Object", n)? } else { vm.new_prim_array(10, n)? };
		let len = vm.array(src).map(|x| x.len()).unwrap_or(0).min(n.max(0) as usize);
		for i in 0..len {
			let v = vm.array(src).unwrap().get(i);
			vm.array_mut(out).unwrap().set(i, v);
		}
		Ok(out.into())
	});

	register_jopt(vm);
}

fn register_jopt(vm: &mut Vm) {
	let p = "joptsimple/OptionParser";
	stub(vm, p, "<init>", "*", |vm, a| {
		vm.set_native(a[0].r().unwrap(), NativeData::Any(Box::new(OptParser { specs: Vec::new() })));
		Ok(Value::Void)
	});
	stub(vm, p, "allowsUnrecognizedOptions", "()V", |_, _| Ok(Value::Void));
	stub(vm, p, "accepts", "(Ljava/lang/String;)Ljoptsimple/OptionSpecBuilder;", |vm, a| {
		let name = vm.extract_string(arg(a, 1));
		let spec = vm.create_object("joptsimple/OptionSpecBuilder", Some(NativeData::Any(Box::new(OptSpec { name: name.clone(), default: None, typ: "string".into() }))))?;
		vm.pinned.push(spec);
		if let Some(op) = vm.native_any_mut::<OptParser>(a[0].r().unwrap()) {
			op.specs.push((name, spec));
		}
		Ok(spec.into())
	});
	stub(vm, p, "nonOptions", "()Ljoptsimple/NonOptionArgumentSpec;", |vm, _| Ok(vm.create_object("joptsimple/NonOptionArgumentSpec", None)?.into()));
	stub(vm, p, "parse", "([Ljava/lang/String;)Ljoptsimple/OptionSet;", |vm, a| {
		let toks: Vec<String> = vm.ref_array(arg(a, 1).r()).map(|x| x.to_vec()).unwrap_or_default().into_iter().map(|r| vm.str_of(r)).collect();
		let mut parsed = HashMap::new();
		let mut i = 0;
		while i < toks.len() {
			if let Some(k) = toks[i].strip_prefix("--") {
				if i + 1 < toks.len() && !toks[i + 1].starts_with("--") {
					parsed.insert(k.to_string(), toks[i + 1].clone());
					i += 1;
				} else {
					parsed.insert(k.to_string(), "true".into());
				}
			}
			i += 1;
		}
		Ok(vm.create_object("joptsimple/OptionSet", Some(NativeData::Any(Box::new(OptSet { parsed }))))?.into())
	});
	for sc in ["joptsimple/OptionSpecBuilder", "joptsimple/ArgumentAcceptingOptionSpec"] {
		stub(vm, sc, "withRequiredArg", "()Ljoptsimple/ArgumentAcceptingOptionSpec;", |_, a| Ok(arg(a, 0)));
		stub(vm, sc, "withOptionalArg", "()Ljoptsimple/ArgumentAcceptingOptionSpec;", |_, a| Ok(arg(a, 0)));
		stub(vm, sc, "ofType", "(Ljava/lang/Class;)Ljoptsimple/ArgumentAcceptingOptionSpec;", |vm, a| {
			if let Some(c) = super::class_arg(vm, arg(a, 1)) {
				let n = vm.class(c).name.to_string();
				if let Some(s) = vm.native_any_mut::<OptSpec>(a[0].r().unwrap()) {
					s.typ = n;
				}
			}
			Ok(arg(a, 0))
		});
		stub(vm, sc, "defaultsTo", "*", |vm, a| {
			let d = arg(a, 1).r();
			if let Some(s) = vm.native_any_mut::<OptSpec>(a[0].r().unwrap()) {
				s.default = d;
			}
			if let Some(d) = d {
				vm.pinned.push(d);
			}
			Ok(arg(a, 0))
		});
		stub(vm, sc, "value", "(Ljoptsimple/OptionSet;)Ljava/lang/Object;", |vm, a| opt_value(vm, arg(a, 1), arg(a, 0), false));
	}
	stub(vm, "joptsimple/OptionSet", "has", "*", |vm, a| {
		let key = opt_key(vm, arg(a, 1));
		let has = arg(a, 0).r().and_then(|r| vm.native_any::<OptSet>(r)).is_some_and(|s| s.parsed.contains_key(&key));
		Ok(int(has))
	});
	stub(vm, "joptsimple/OptionSet", "valueOf", "*", |vm, a| opt_value(vm, arg(a, 0), arg(a, 1), true));
	stub(vm, "joptsimple/OptionSet", "valuesOf", "*", |vm, _| Ok(vm.create_object("java/util/ArrayList", None)?.into()));
	for c in ["java/util/List", "java/util/ArrayList"] {
		stub(vm, c, "isEmpty", "()Z", |vm, a| {
			let r = a[0].r().unwrap();
			Ok(int(vm.get_field(r, "size", "I").i() == 0))
		});
	}
}

fn opt_key(vm: &Vm, spec: Value) -> String {
	match spec.r() {
		Some(r) if vm.is_string(r) => vm.str_of(Some(r)),
		Some(r) => vm.native_any::<OptSpec>(r).map(|s| s.name.clone()).unwrap_or_default(),
		None => String::new(),
	}
}

fn opt_value(vm: &mut Vm, set: Value, spec: Value, set_value_field: bool) -> JResult<Value> {
	let key = opt_key(vm, spec);
	let (typ, default) = spec.r().and_then(|r| vm.native_any::<OptSpec>(r)).map(|s| (s.typ.clone(), s.default)).unwrap_or_default();
	let raw = set.r().and_then(|r| vm.native_any::<OptSet>(r)).and_then(|s| s.parsed.get(&key).cloned());
	let Some(raw) = raw else { return Ok(Value::Ref(default)) };
	if typ == "java/lang/Integer" {
		let v = raw.trim().parse::<i64>().unwrap_or(0) as i32;
		let o = vm.create_object("java/lang/Integer", Some(NativeData::Value(Value::Int(v))))?;
		if set_value_field {
			vm.set_field(o, "value", "I", Value::Int(v));
		}
		return Ok(o.into());
	}
	if typ == "java/io/File" {
		let f = vm.create_object("java/io/File", Some(NativeData::Text(raw.clone())))?;
		if set_value_field {
			let s = vm.new_string(&raw)?;
			vm.set_field(f, "path", "Ljava/lang/String;", s.into());
		}
		return Ok(f.into());
	}
	let _ = NULL;
	jstr(vm, &raw)
}
