// java.lang natives: Object, Class, ClassLoader, System, String and wrappers, Math, Runtime,
// Thread, Throwable, reflection and PrintStream.

use crate::classfile::{parse_method_descriptor, Kind, ACC_INTERFACE, ACC_PUBLIC, ACC_STATIC};
use crate::heap::{ArrayData, Body, NativeData, Ref, Value, NULL};
use crate::vm::{java_name, ClassId, JResult, Throw, Vm};

use super::{arg, class_arg, int, jstr, reg, stub};

fn this(a: &[Value]) -> Ref {
	a[0].r().expect("native receiver")
}

fn cls_this(vm: &Vm, a: &[Value]) -> ClassId {
	class_arg(vm, arg(a, 0)).unwrap_or(ClassId(0))
}

pub(super) fn fix_system_streams(vm: &mut Vm, id: ClassId) -> JResult<()> {
	if vm.get_static_raw(id, "out", "Ljava/io/PrintStream;").is_null() {
		let o = vm.create_object("java/io/PrintStream", Some(NativeData::PrintStream { err: false }))?;
		vm.set_static_raw(id, "out", "Ljava/io/PrintStream;", o.into());
	}
	if vm.get_static_raw(id, "err", "Ljava/io/PrintStream;").is_null() {
		let o = vm.create_object("java/io/PrintStream", Some(NativeData::PrintStream { err: true }))?;
		vm.set_static_raw(id, "err", "Ljava/io/PrintStream;", o.into());
	}
	if vm.get_static_raw(id, "in", "Ljava/io/InputStream;").is_null() {
		let o = vm.create_object("java/io/InputStream", None)?;
		vm.set_static_raw(id, "in", "Ljava/io/InputStream;", o.into());
	}
	if vm.get_static_raw(id, "lineSeparator", "Ljava/lang/String;").is_null() {
		let s = vm.new_string("\n")?;
		vm.set_static_raw(id, "lineSeparator", "Ljava/lang/String;", s.into());
	}
	Ok(())
}

// field/type descriptor (I, Ljava/lang/String;, [B) to its java.lang.Class object
pub(crate) fn desc_to_class(vm: &mut Vm, desc: &str) -> JResult<Value> {
	let name = if desc.starts_with('L') && desc.ends_with(';') { &desc[1..desc.len() - 1] } else { desc };
	let c = vm.load_class(name);
	Ok(vm.class_object(c)?.into())
}

pub(crate) fn default_class_loader(vm: &mut Vm) -> JResult<Value> {
	if let Some(r) = vm.st.default_class_loader {
		return Ok(r.into());
	}
	let r = vm.create_object("java/lang/ClassLoader", None)?;
	vm.pinned.push(r);
	vm.st.default_class_loader = Some(r);
	Ok(r.into())
}

pub(crate) fn make_bais(vm: &mut Vm, data: std::sync::Arc<[u8]>) -> JResult<Value> {
	let bais = vm.create_object("java/io/ByteArrayInputStream", Some(NativeData::Bytes { bytes: data.clone(), pos: 0 }))?;
	let buf = vm.new_byte_array(&data);
	vm.set_field(bais, "buf", "[B", buf.into());
	vm.set_field(bais, "pos", "I", Value::Int(0));
	vm.set_field(bais, "mark", "I", Value::Int(0));
	vm.set_field(bais, "count", "I", Value::Int(data.len() as i32));
	Ok(bais.into())
}

fn make_resource_url(vm: &mut Vm, path: &str) -> JResult<Value> {
	let clean = path.strip_prefix('/').unwrap_or(path).to_string();
	let url_str = format!("jar:file:/1.12.2.jar!/{clean}");
	let u = vm.create_object(
		"java/net/URL",
		Some(NativeData::MethodMeta { cls: "url".into(), name: clean.clone(), desc: url_str }),
	)?;
	let set = |vm: &mut Vm, k: &str, v: &str| -> JResult<()> {
		let s = vm.new_string(v)?;
		vm.set_field(u, k, "Ljava/lang/String;", s.into());
		Ok(())
	};
	set(vm, "protocol", "jar")?;
	set(vm, "host", "")?;
	vm.set_field(u, "port", "I", Value::Int(-1));
	set(vm, "file", &format!("file:/1.12.2.jar!/{clean}"))?;
	set(vm, "path", &format!("file:/1.12.2.jar!/{clean}"))?;
	set(vm, "authority", "")?;
	Ok(u.into())
}

pub(crate) fn url_resource_path(vm: &Vm, r: Ref) -> Option<(String, String)> {
	match vm.native(r) {
		Some(NativeData::MethodMeta { cls, name, desc }) if cls == "url" => Some((name.clone(), desc.clone())),
		_ => None,
	}
}

fn resolve_res_path(vm: &Vm, cls: ClassId, p: &str) -> String {
	if p.starts_with('/') {
		return p.to_string();
	}
	let n = &vm.class(cls).name;
	let pkg = match n.rfind('/') {
		Some(i) => &n[..=i],
		None => "",
	};
	format!("{pkg}{p}")
}

fn reflect_members(vm: &mut Vm, a: &[Value], kind: u8) -> JResult<Value> {
	// kind 0 fields, 1 methods, 2 constructors
	let cls = cls_this(vm, a);
	let public_only = arg(a, 1).i() != 0;
	let cf = vm.class(cls).cf.clone();
	let (elem, items): (&str, Vec<(usize, u16, String, String, Option<String>)>) = match (&cf, kind) {
		(Some(cf), 0) => (
			"java/lang/reflect/Field",
			cf.fields
				.iter()
				.enumerate()
				.map(|(i, f)| (i, f.access_flags, f.name.to_string(), f.descriptor.to_string(), f.signature.as_ref().map(|s| s.to_string())))
				.collect(),
		),
		(Some(cf), 1) => (
			"java/lang/reflect/Method",
			cf.methods
				.iter()
				.filter(|m| &*m.name != "<init>" && &*m.name != "<clinit>")
				.enumerate()
				.map(|(i, m)| (i, m.access_flags, m.name.to_string(), m.descriptor.to_string(), m.signature.as_ref().map(|s| s.to_string())))
				.collect(),
		),
		(Some(cf), _) => (
			"java/lang/reflect/Constructor",
			cf.methods
				.iter()
				.filter(|m| &*m.name == "<init>")
				.enumerate()
				.map(|(i, m)| (i, m.access_flags, m.name.to_string(), m.descriptor.to_string(), m.signature.as_ref().map(|s| s.to_string())))
				.collect(),
		),
		(None, 0) => ("java/lang/reflect/Field", Vec::new()),
		(None, 1) => ("java/lang/reflect/Method", Vec::new()),
		(None, _) => ("java/lang/reflect/Constructor", Vec::new()),
	};
	let items: Vec<_> = items.into_iter().filter(|it| !public_only || it.1 & ACC_PUBLIC != 0).collect();
	let cname = vm.class(cls).name.to_string();
	let class_obj = vm.class_object(cls)?;
	let mut out = Vec::with_capacity(items.len());
	for (slot, flags, name, desc, sig) in items {
		let o = if kind == 0 {
			let o = vm.create_object(
				elem,
				Some(NativeData::FieldMeta {
					cls: cname.clone(),
					field: format!("{name}:{desc}"),
					name: name.clone(),
					desc: desc.clone(),
					is_static: flags & ACC_STATIC != 0,
				}),
			)?;
			let n = vm.intern_string(&name)?;
			vm.set_field(o, "name", "Ljava/lang/String;", n.into());
			let t = desc_to_class(vm, &desc)?;
			vm.set_field(o, "type", "Ljava/lang/Class;", t);
			o
		} else {
			let o = vm.create_object(elem, Some(NativeData::MethodMeta { cls: cname.clone(), name: name.clone(), desc: desc.clone() }))?;
			let md = parse_method_descriptor(&desc).map_err(|e| Throw::Fatal(e.0))?;
			let mut ps = Vec::new();
			for p in md.params.iter() {
				ps.push(desc_to_class(vm, p)?.r());
			}
			let pa = vm.new_ref_array_from("java/lang/Class", &ps)?;
			if kind == 1 {
				let n = vm.intern_string(&name)?;
				vm.set_field(o, "name", "Ljava/lang/String;", n.into());
				let rt = desc_to_class(vm, &md.ret)?;
				vm.set_field(o, "returnType", "Ljava/lang/Class;", rt);
			}
			vm.set_field(o, "parameterTypes", "[Ljava/lang/Class;", pa.into());
			let ex = vm.new_obj_array("java/lang/Class", 0)?;
			vm.set_field(o, "exceptionTypes", "[Ljava/lang/Class;", ex.into());
			o
		};
		vm.set_field(o, "clazz", "Ljava/lang/Class;", class_obj.into());
		vm.set_field(o, "modifiers", "I", Value::Int(flags as i32));
		vm.set_field(o, "slot", "I", Value::Int(slot as i32));
		if let Some(s) = sig {
			let sv = vm.new_string(&s)?;
			vm.set_field(o, "signature", "Ljava/lang/String;", sv.into());
		}
		out.push(Some(o));
	}
	Ok(vm.new_ref_array_from(elem, &out)?.into())
}

fn register_object_class(vm: &mut Vm) {
	reg(vm, "java/lang/Object", "<init>", "()V", |_, _| Ok(Value::Void));
	reg(vm, "java/lang/Object", "getClass", "()Ljava/lang/Class;", |vm, a| {
		let c = vm.obj_class(this(a));
		Ok(vm.class_object(c)?.into())
	});
	reg(vm, "java/lang/Object", "hashCode", "()I", |vm, a| Ok(Value::Int(vm.heap.get(this(a)).id as i32)));
	reg(vm, "java/lang/Object", "equals", "(Ljava/lang/Object;)Z", |_, a| Ok(int(arg(a, 0).r() == arg(a, 1).r())));
	reg(vm, "java/lang/Object", "toString", "()Ljava/lang/String;", |vm, a| {
		let r = this(a);
		let s = format!("{}@{:x}", java_name(&vm.class_name_of(r)), vm.heap.get(r).id);
		jstr(vm, &s)
	});
	reg(vm, "java/lang/Object", "clone", "()Ljava/lang/Object;", |vm, a| {
		let src = this(a);
		let o = vm.heap.get(src);
		let class = o.class;
		let body = match &o.body {
			Body::Fields(f) => Body::Fields(f.clone()),
			Body::Array(arr) => Body::Array(arr.clone_data()),
			Body::Free => Body::Fields(Box::new([])),
		};
		let extra = o.extra.clone();
		let native = match o.native.as_deref() {
			Some(NativeData::Class(c)) => Some(Box::new(NativeData::Class(*c))),
			Some(NativeData::Value(v)) => Some(Box::new(NativeData::Value(*v))),
			Some(NativeData::Text(t)) => Some(Box::new(NativeData::Text(t.clone()))),
			Some(NativeData::PrintStream { err }) => Some(Box::new(NativeData::PrintStream { err: *err })),
			Some(NativeData::Bytes { bytes, pos }) => Some(Box::new(NativeData::Bytes { bytes: bytes.clone(), pos: *pos })),
			Some(NativeData::Frames(f)) => Some(Box::new(NativeData::Frames(f.clone()))),
			_ => None,
		};
		let r = vm.heap.alloc(class, body, native);
		vm.heap.get_mut(r).extra = extra;
		Ok(r.into())
	});
	reg(vm, "java/lang/Object", "notify", "()V", |_, _| Ok(Value::Void));
	reg(vm, "java/lang/Object", "notifyAll", "()V", |_, _| Ok(Value::Void));
	reg(vm, "java/lang/Object", "wait", "*", |vm, _| {
		vm.pump_coop_threads();
		Ok(Value::Void)
	});
	reg(vm, "java/lang/Object", "registerNatives", "()V", |_, _| Ok(Value::Void));

	let c = "java/lang/Class";
	reg(vm, c, "registerNatives", "()V", |_, _| Ok(Value::Void));
	reg(vm, c, "forName", "*", |vm, a| {
		// GraphicsEnvironment.createGE passes an unset property straight in
		if arg(a, 0).is_null() {
			return Err(vm.npe("forName"));
		}
		let name = vm.extract_string(arg(a, 0)).replace('.', "/");
		let cls = vm.load_class(&name);
		if a.len() < 2 || arg(a, 1).i() != 0 {
			vm.ensure_initialized(cls)?;
		}
		Ok(vm.class_object(cls)?.into())
	});
	reg(vm, c, "forName0", "(Ljava/lang/String;ZLjava/lang/ClassLoader;Ljava/lang/Class;)Ljava/lang/Class;", |vm, a| {
		let name = vm.extract_string(arg(a, 0)).replace('.', "/");
		let cls = vm.load_class(&name);
		if arg(a, 1).i() != 0 {
			vm.ensure_initialized(cls)?;
		}
		Ok(vm.class_object(cls)?.into())
	});
	for n in ["getName", "getName0"] {
		reg(vm, c, n, "()Ljava/lang/String;", |vm, a| {
			let s = java_name(&vm.class(cls_this(vm, a)).name);
			jstr(vm, &s)
		});
	}
	reg(vm, c, "getSimpleName", "()Ljava/lang/String;", |vm, a| {
		let n = vm.class(cls_this(vm, a)).name.clone();
		let s = match n.rfind('/') {
			Some(i) => n[i + 1..].to_string(),
			None => n.to_string(),
		};
		jstr(vm, &s)
	});
	reg(vm, c, "getModifiers", "()I", |vm, a| Ok(Value::Int(vm.class(cls_this(vm, a)).access_flags as i32)));
	reg(vm, c, "isInterface", "()Z", |vm, a| Ok(int(vm.class(cls_this(vm, a)).access_flags & ACC_INTERFACE != 0)));
	reg(vm, c, "isArray", "()Z", |vm, a| Ok(int(vm.class(cls_this(vm, a)).is_array)));
	reg(vm, c, "isPrimitive", "()Z", |vm, a| Ok(int(vm.class(cls_this(vm, a)).is_primitive)));
	reg(vm, c, "getSuperclass", "()Ljava/lang/Class;", |vm, a| match vm.class(cls_this(vm, a)).super_class {
		Some(s) => Ok(vm.class_object(s)?.into()),
		None => Ok(NULL),
	});
	reg(vm, c, "getInterfaces0", "()[Ljava/lang/Class;", |vm, a| {
		let ifs = vm.class(cls_this(vm, a)).interfaces.clone();
		let mut v = Vec::new();
		for i in ifs {
			v.push(Some(vm.class_object(i)?));
		}
		Ok(vm.new_ref_array_from("java/lang/Class", &v)?.into())
	});
	reg(vm, c, "getComponentType", "()Ljava/lang/Class;", |vm, a| match vm.class(cls_this(vm, a)).component.clone() {
		Some(comp) => desc_to_class(vm, &comp),
		None => Ok(NULL),
	});
	reg(vm, c, "isAssignableFrom", "(Ljava/lang/Class;)Z", |vm, a| {
		let t = cls_this(vm, a);
		let s = class_arg(vm, arg(a, 1)).unwrap_or(ClassId(0));
		let ts = vm.class(t).name_sym;
		Ok(int(vm.is_assignable(ts, s)))
	});
	reg(vm, c, "isInstance", "(Ljava/lang/Object;)Z", |vm, a| {
		let t = vm.class(cls_this(vm, a)).name.clone();
		Ok(int(vm.instance_of(arg(a, 1).r(), &t)))
	});
	reg(vm, c, "newInstance", "()Ljava/lang/Object;", |vm, a| {
		let n = vm.class(cls_this(vm, a)).name.to_string();
		let o = vm.create_object(&n, None)?;
		vm.invoke_special(&n, "<init>", "()V", &[o.into()])?;
		Ok(o.into())
	});
	reg(vm, c, "desiredAssertionStatus", "()Z", |_, _| Ok(Value::Int(0)));
	reg(vm, c, "desiredAssertionStatus0", "(Ljava/lang/Class;)Z", |_, _| Ok(Value::Int(0)));
	reg(vm, c, "getDeclaringClass0", "()Ljava/lang/Class;", |_, _| Ok(NULL));
	reg(vm, c, "getEnclosingMethod0", "()[Ljava/lang/Object;", |_, _| Ok(NULL));
	reg(vm, c, "getGenericSignature0", "()Ljava/lang/String;", |vm, a| {
		let sig = vm.class(cls_this(vm, a)).cf.as_ref().and_then(|cf| cf.signature.clone());
		match sig {
			Some(s) => jstr(vm, &s),
			None => Ok(NULL),
		}
	});
	reg(vm, c, "getRawAnnotations", "()[B", |_, _| Ok(NULL));
	reg(vm, c, "getRawTypeAnnotations", "()[B", |_, _| Ok(NULL));
	reg(vm, c, "getDeclaredFields0", "(Z)[Ljava/lang/reflect/Field;", |vm, a| reflect_members(vm, a, 0));
	reg(vm, c, "getDeclaredMethods0", "(Z)[Ljava/lang/reflect/Method;", |vm, a| reflect_members(vm, a, 1));
	reg(vm, c, "getDeclaredConstructors0", "(Z)[Ljava/lang/reflect/Constructor;", |vm, a| reflect_members(vm, a, 2));
	reg(vm, c, "getPrimitiveClass", "(Ljava/lang/String;)Ljava/lang/Class;", |vm, a| {
		let code = match vm.extract_string(arg(a, 0)).as_str() {
			"boolean" => "Z",
			"byte" => "B",
			"char" => "C",
			"short" => "S",
			"int" => "I",
			"long" => "J",
			"float" => "F",
			"double" => "D",
			_ => "V",
		};
		let id = vm.load_class(code);
		Ok(vm.class_object(id)?.into())
	});
	reg(vm, c, "getResource", "(Ljava/lang/String;)Ljava/net/URL;", |vm, a| {
		let p = vm.extract_string(arg(a, 1));
		let path = resolve_res_path(vm, cls_this(vm, a), &p);
		if !vm.classpath.has_resource_or_dir(&path) {
			return Ok(NULL);
		}
		make_resource_url(vm, &path)
	});
	reg(vm, c, "getResourceAsStream", "(Ljava/lang/String;)Ljava/io/InputStream;", |vm, a| {
		let p = vm.extract_string(arg(a, 1));
		let path = resolve_res_path(vm, cls_this(vm, a), &p);
		match vm.classpath.get_resource(&path) {
			Some(d) => make_bais(vm, d),
			None => Ok(NULL),
		}
	});
	reg(vm, c, "getClassLoader", "()Ljava/lang/ClassLoader;", |vm, _| default_class_loader(vm));
	reg(vm, c, "getClassLoader0", "()Ljava/lang/ClassLoader;", |vm, _| default_class_loader(vm));

	let cl = "java/lang/ClassLoader";
	reg(vm, cl, "registerNatives", "()V", |_, _| Ok(Value::Void));
	reg(vm, cl, "findLoadedClass0", "(Ljava/lang/String;)Ljava/lang/Class;", |vm, a| {
		if arg(a, 1).is_null() {
			return Ok(NULL);
		}
		let n = vm.extract_string(arg(a, 1)).replace('.', "/");
		match vm.find_loaded(&n) {
			Some(id) => Ok(vm.class_object(id)?.into()),
			None => Ok(NULL),
		}
	});
	reg(vm, cl, "findBootstrapClass", "(Ljava/lang/String;)Ljava/lang/Class;", |vm, a| {
		if arg(a, 1).is_null() {
			return Ok(NULL);
		}
		let n = vm.extract_string(arg(a, 1)).replace('.', "/");
		if vm.find_loaded(&n).is_some() || vm.classpath.has_class(&n) {
			let id = vm.load_class(&n);
			return Ok(vm.class_object(id)?.into());
		}
		Ok(NULL)
	});
	reg(vm, cl, "getResource", "(Ljava/lang/String;)Ljava/net/URL;", |vm, a| {
		let p = vm.extract_string(arg(a, 1));
		if !vm.classpath.has_resource_or_dir(&p) {
			return Ok(NULL);
		}
		make_resource_url(vm, &p)
	});
	reg(vm, cl, "getResourceAsStream", "(Ljava/lang/String;)Ljava/io/InputStream;", |vm, a| {
		let p = vm.extract_string(arg(a, 1));
		match vm.classpath.get_resource(&p) {
			Some(d) => make_bais(vm, d),
			None => Ok(NULL),
		}
	});
	reg(vm, "java/net/URL", "toExternalForm", "()Ljava/lang/String;", |vm, a| {
		let r = this(a);
		if let Some((_, s)) = url_resource_path(vm, r) {
			return jstr(vm, &s);
		}
		let proto = vm.get_field(r, "protocol", "Ljava/lang/String;");
		let auth = vm.get_field(r, "authority", "Ljava/lang/String;");
		let file = vm.get_field(r, "file", "Ljava/lang/String;");
		let (p, au, f) = (vm.extract_string(proto), vm.extract_string(auth), vm.extract_string(file));
		let au = if auth.is_null() { String::new() } else { au };
		let s = if !au.is_empty() { format!("{p}://{au}{f}") } else { format!("{p}:{f}") };
		jstr(vm, &s)
	});
	reg(vm, "java/net/URL", "toURI", "()Ljava/net/URI;", |vm, a| {
		let ext = vm.invoke_virtual("java/net/URL", "toExternalForm", "()Ljava/lang/String;", &[arg(a, 0)])?;
		let uri = vm.create_object("java/net/URI", None)?;
		vm.invoke_special("java/net/URI", "<init>", "(Ljava/lang/String;)V", &[uri.into(), ext])?;
		Ok(uri.into())
	});
	reg(vm, "java/net/URL", "openStream", "()Ljava/io/InputStream;", |vm, a| {
		let r = this(a);
		if let Some((p, _)) = url_resource_path(vm, r) {
			if let Some(d) = vm.classpath.get_resource(&p) {
				return make_bais(vm, d);
			}
		}
		let f = vm.get_field(r, "file", "Ljava/lang/String;");
		if !f.is_null() {
			let fs = vm.extract_string(f);
			if let Some(i) = fs.find("!/") {
				if let Some(d) = vm.classpath.get_resource(&fs[i + 2..]) {
					return make_bais(vm, d);
				}
			}
		}
		Err(vm.throwable("java/io/FileNotFoundException", Some("URL.openStream")))
	});
}

fn register_system(vm: &mut Vm) {
	let s = "java/lang/System";
	reg(vm, s, "registerNatives", "()V", |vm, _| {
		let id = vm.load_class("java/lang/System");
		fix_system_streams(vm, id)?;
		let ls = vm.new_string("\n")?;
		vm.set_static_raw(id, "lineSeparator", "Ljava/lang/String;", ls.into());
		Ok(Value::Void)
	});
	reg(vm, s, "initProperties", "(Ljava/util/Properties;)Ljava/util/Properties;", |vm, a| {
		let keys = vm.sysprop_keys.clone();
		for k in keys {
			let v = vm.sysprops.get(&k).cloned().unwrap_or_default();
			let ks = jstr(vm, &k)?;
			let vs = jstr(vm, &v)?;
			vm.invoke_virtual("java/util/Properties", "setProperty", "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/Object;", &[arg(a, 0), ks, vs])?;
		}
		Ok(arg(a, 0))
	});
	reg(vm, s, "getProperties", "()Ljava/util/Properties;", |vm, _| {
		if let Some(p) = vm.st.sys_props_obj {
			return Ok(p.into());
		}
		let p = vm.create_object("java/util/Properties", None)?;
		vm.pinned.push(p);
		vm.st.sys_props_obj = Some(p);
		vm.invoke_special("java/util/Properties", "<init>", "()V", &[p.into()])?;
		let keys = vm.sysprop_keys.clone();
		for k in keys {
			let v = vm.sysprops.get(&k).cloned().unwrap_or_default();
			let ks = jstr(vm, &k)?;
			let vs = jstr(vm, &v)?;
			vm.invoke_virtual("java/util/Properties", "setProperty", "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/Object;", &[p.into(), ks, vs])?;
		}
		Ok(p.into())
	});
	reg(vm, "sun/misc/SharedSecrets", "getJavaLangAccess", "()Lsun/misc/JavaLangAccess;", |vm, _| {
		if !vm.st.java_lang_access_init {
			vm.st.java_lang_access_init = true;
			let sc = vm.load_class("java/lang/System");
			let key = vm.method_key("setJavaLangAccess", "()V");
			if let Some(&m) = vm.class(sc).methods.get(&key) {
				vm.execute_method(m, &[])?;
			}
		}
		let ss = vm.load_class("sun/misc/SharedSecrets");
		Ok(vm.get_static_raw(ss, "javaLangAccess", "Lsun/misc/JavaLangAccess;"))
	});
	reg(vm, "sun/misc/VM", "getSavedProperty", "(Ljava/lang/String;)Ljava/lang/String;", |vm, a| {
		let k = vm.extract_string(arg(a, 0));
		match vm.sysprops.get(&k).cloned() {
			Some(v) => jstr(vm, &v),
			None => Ok(NULL),
		}
	});
	reg(vm, "sun/misc/VM", "isBooted", "()Z", |_, _| Ok(Value::Int(1)));
	reg(vm, "sun/misc/VM", "maxDirectMemory", "()J", |_, _| Ok(Value::Long(536870912)));
	reg(vm, "sun/misc/VM", "initialize", "()V", |_, _| Ok(Value::Void));
	reg(vm, "sun/misc/URLClassPath", "getLookupCacheURLs", "(Ljava/lang/ClassLoader;)[Ljava/net/URL;", |_, _| Ok(NULL));
	reg(vm, s, "lineSeparator", "()Ljava/lang/String;", |vm, _| jstr(vm, "\n"));
	for (n, f, d) in [("setIn0", "in", "Ljava/io/InputStream;"), ("setOut0", "out", "Ljava/io/PrintStream;"), ("setErr0", "err", "Ljava/io/PrintStream;")] {
		let desc = format!("({d})V");
		reg(vm, s, n, &desc, move |vm, a| {
			let id = vm.load_class("java/lang/System");
			vm.set_static_raw(id, f, d, arg(a, 0));
			Ok(Value::Void)
		});
	}
	reg(vm, s, "mapLibraryName", "(Ljava/lang/String;)Ljava/lang/String;", |vm, a| {
		let n = format!("{}.dll", vm.extract_string(arg(a, 0)));
		jstr(vm, &n)
	});
	reg(vm, s, "currentTimeMillis", "()J", |_, _| Ok(Value::Long(now_millis())));
	reg(vm, s, "nanoTime", "()J", |vm, _| Ok(Value::Long((crate::clock::nanos() - vm.st.start_nanos) as i64)));
	reg(vm, s, "identityHashCode", "(Ljava/lang/Object;)I", |vm, a| Ok(Value::Int(arg(a, 0).r().map(|r| vm.heap.get(r).id as i32).unwrap_or(0))));
	reg(vm, s, "arraycopy", "(Ljava/lang/Object;ILjava/lang/Object;II)V", |vm, a| arraycopy(vm, a));
	reg(vm, s, "getProperty", "*", |vm, a| {
		let k = vm.extract_string(arg(a, 0));
		match vm.sysprops.get(&k).cloned() {
			Some(v) => jstr(vm, &v),
			None => Ok(if a.len() > 1 { a[1] } else { NULL }),
		}
	});
	reg(vm, s, "setProperty", "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;", |vm, a| {
		let k = vm.extract_string(arg(a, 0));
		let v = vm.extract_string(arg(a, 1));
		match vm.set_sysprop(&k, &v) {
			Some(p) => jstr(vm, &p),
			None => Ok(NULL),
		}
	});
	reg(vm, s, "getenv", "(Ljava/lang/String;)Ljava/lang/String;", |_, _| Ok(NULL));
	reg(vm, s, "gc", "()V", |vm, _| {
		vm.gc();
		Ok(Value::Void)
	});
	reg(vm, s, "loadLibrary", "(Ljava/lang/String;)V", |_, _| Ok(Value::Void));
	reg(vm, s, "load", "(Ljava/lang/String;)V", |_, _| Ok(Value::Void));
	reg(vm, s, "exit", "(I)V", |_, a| Err(Throw::Fatal(format!("System.exit({})", arg(a, 0).i()))));
}

pub(crate) fn now_millis() -> i64 {
	#[cfg(not(target_arch = "wasm32"))]
	{
		std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
	}
	#[cfg(target_arch = "wasm32")]
	{
		crate::wasm::now_millis()
	}
}

fn arraycopy(vm: &mut Vm, a: &[Value]) -> JResult<Value> {
	let (src, sp, dst, dp, len) = (arg(a, 0).r(), arg(a, 1).i(), arg(a, 2).r(), arg(a, 3).i(), arg(a, 4).i());
	let (Some(src), Some(dst)) = (src, dst) else { return Err(vm.npe("arraycopy")) };
	if vm.array(src).is_none() || vm.array(dst).is_none() {
		return Err(vm.npe("arraycopy"));
	}
	if len <= 0 {
		return Ok(Value::Void);
	}
	let slen = vm.array(src).unwrap().len() as i64;
	let dlen = vm.array(dst).unwrap().len() as i64;
	if sp < 0 || dp < 0 || sp as i64 + len as i64 > slen || dp as i64 + len as i64 > dlen {
		return Err(vm.throwable("java/lang/ArrayIndexOutOfBoundsException", Some("arraycopy: last source index out of bounds")));
	}
	let (sp, dp, len) = (sp as usize, dp as usize, len as usize);
	if src == dst {
		let arr = vm.array_mut(src).unwrap();
		macro_rules! within {
			($($v:ident),*) => {
				match arr {
					$(ArrayData::$v(x) => x.copy_within(sp..sp + len, dp),)*
				}
			};
		}
		within!(Byte, Char, Short, Int, Long, Float, Double, Ref);
		return Ok(Value::Void);
	}
	let same = vm.array(src).unwrap().same_kind(vm.array(dst).unwrap());
	if same {
		// take the source out briefly so both arrays can be borrowed
		let sdata = std::mem::replace(&mut vm.heap.get_mut(src).body, Body::Free);
		if let (Body::Array(s), Some(d)) = (&sdata, vm.array_mut(dst)) {
			macro_rules! cp {
				($($v:ident),*) => {
					match (s, d) {
						$((ArrayData::$v(s), ArrayData::$v(d)) => d[dp..dp + len].copy_from_slice(&s[sp..sp + len]),)*
						_ => {}
					}
				};
			}
			cp!(Byte, Char, Short, Int, Long, Float, Double, Ref);
		}
		vm.heap.get_mut(src).body = sdata;
	} else {
		for i in 0..len {
			let v = vm.array(src).unwrap().get(sp + i);
			vm.array_mut(dst).unwrap().set(dp + i, v);
		}
	}
	Ok(Value::Void)
}

fn register_strings(vm: &mut Vm) {
	let s = "java/lang/String";
	reg(vm, s, "intern", "()Ljava/lang/String;", |vm, a| {
		let u = vm.string_units(this(a)).unwrap_or_else(|| vm.extract_string(arg(a, 0)).encode_utf16().collect());
		Ok(vm.intern_utf16(&u)?.into())
	});
	if vm.classpath.has_class(s) {
		return register_wrappers(vm, false);
	}
	// rt.jar absent: a minimal String/StringBuilder in host code
	let set_text = |vm: &mut Vm, r: Ref, t: &str| -> JResult<()> {
		let u: Vec<u16> = t.encode_utf16().collect();
		let chars = vm.new_array("[C", ArrayData::Char(u.into()));
		vm.set_field(r, "value", "[C", chars.into());
		Ok(())
	};
	stub(vm, s, "<init>", "()V", move |vm, a| {
		set_text(vm, this(a), "")?;
		Ok(Value::Void)
	});
	stub(vm, s, "<init>", "([C)V", move |vm, a| {
		let u = match arg(a, 1).r().and_then(|r| vm.array(r)) {
			Some(ArrayData::Char(c)) => c.to_vec(),
			_ => Vec::new(),
		};
		let chars = vm.new_array("[C", ArrayData::Char(u.into()));
		vm.set_field(this(a), "value", "[C", chars.into());
		Ok(Value::Void)
	});
	stub(vm, s, "<init>", "([B)V", move |vm, a| {
		let b: Vec<u8> = vm.byte_array(arg(a, 1).r()).map(|b| b.iter().map(|&x| x as u8).collect()).unwrap_or_default();
		set_text(vm, this(a), &String::from_utf8_lossy(&b))?;
		Ok(Value::Void)
	});
	let text = |vm: &Vm, v: Value| -> Vec<u16> { vm.extract_string(v).encode_utf16().collect() };
	stub(vm, s, "length", "()I", move |vm, a| Ok(Value::Int(text(vm, arg(a, 0)).len() as i32)));
	stub(vm, s, "isEmpty", "()Z", move |vm, a| Ok(int(text(vm, arg(a, 0)).is_empty())));
	stub(vm, s, "charAt", "(I)C", move |vm, a| Ok(Value::Int(text(vm, arg(a, 0)).get(arg(a, 1).i() as usize).copied().unwrap_or(0) as i32)));
	stub(vm, s, "equals", "(Ljava/lang/Object;)Z", |vm, a| {
		let Some(o) = arg(a, 1).r() else { return Ok(int(false)) };
		if !vm.is_string(o) {
			return Ok(int(false));
		}
		Ok(int(vm.extract_string(arg(a, 0)) == vm.extract_string(arg(a, 1))))
	});
	stub(vm, s, "equalsIgnoreCase", "(Ljava/lang/String;)Z", |vm, a| {
		Ok(int(!arg(a, 1).is_null() && vm.extract_string(arg(a, 0)).to_lowercase() == vm.extract_string(arg(a, 1)).to_lowercase()))
	});
	stub(vm, s, "hashCode", "()I", move |vm, a| {
		let mut h: i32 = 0;
		for c in text(vm, arg(a, 0)) {
			h = h.wrapping_mul(31).wrapping_add(c as i32);
		}
		Ok(Value::Int(h))
	});
	stub(vm, s, "concat", "(Ljava/lang/String;)Ljava/lang/String;", |vm, a| {
		let t = vm.extract_string(arg(a, 0)) + &vm.extract_string(arg(a, 1));
		jstr(vm, &t)
	});
	stub(vm, s, "substring", "(I)Ljava/lang/String;", move |vm, a| {
		let u = text(vm, arg(a, 0));
		let b = (arg(a, 1).i().max(0) as usize).min(u.len());
		Ok(vm.new_string_utf16(&u[b..])?.into())
	});
	stub(vm, s, "substring", "(II)Ljava/lang/String;", move |vm, a| {
		let u = text(vm, arg(a, 0));
		let b = (arg(a, 1).i().max(0) as usize).min(u.len());
		let e = (arg(a, 2).i().max(0) as usize).min(u.len()).max(b);
		Ok(vm.new_string_utf16(&u[b..e])?.into())
	});
	stub(vm, s, "indexOf", "(I)I", move |vm, a| {
		let c = arg(a, 1).i() as u16;
		Ok(Value::Int(text(vm, arg(a, 0)).iter().position(|&x| x == c).map(|p| p as i32).unwrap_or(-1)))
	});
	stub(vm, s, "indexOf", "(Ljava/lang/String;)I", move |vm, a| {
		let h = text(vm, arg(a, 0));
		let n = text(vm, arg(a, 1));
		let p = if n.is_empty() { Some(0) } else { h.windows(n.len()).position(|w| w == n.as_slice()) };
		Ok(Value::Int(p.map(|p| p as i32).unwrap_or(-1)))
	});
	stub(vm, s, "startsWith", "(Ljava/lang/String;)Z", |vm, a| Ok(int(vm.extract_string(arg(a, 0)).starts_with(&vm.extract_string(arg(a, 1))))));
	stub(vm, s, "endsWith", "(Ljava/lang/String;)Z", |vm, a| Ok(int(vm.extract_string(arg(a, 0)).ends_with(&vm.extract_string(arg(a, 1))))));
	stub(vm, s, "toLowerCase", "*", |vm, a| {
		let t = vm.extract_string(arg(a, 0)).to_lowercase();
		jstr(vm, &t)
	});
	stub(vm, s, "toUpperCase", "*", |vm, a| {
		let t = vm.extract_string(arg(a, 0)).to_uppercase();
		jstr(vm, &t)
	});
	stub(vm, s, "trim", "()Ljava/lang/String;", |vm, a| {
		let t = vm.extract_string(arg(a, 0)).trim().to_string();
		jstr(vm, &t)
	});
	stub(vm, s, "replace", "(CC)Ljava/lang/String;", move |vm, a| {
		let (f, t) = (arg(a, 1).i() as u16, arg(a, 2).i() as u16);
		let u: Vec<u16> = text(vm, arg(a, 0)).into_iter().map(|c| if c == f { t } else { c }).collect();
		Ok(vm.new_string_utf16(&u)?.into())
	});
	stub(vm, s, "toCharArray", "()[C", move |vm, a| {
		let u = text(vm, arg(a, 0));
		Ok(vm.new_array("[C", ArrayData::Char(u.into())).into())
	});
	stub(vm, s, "getBytes", "*", |vm, a| {
		let t = vm.extract_string(arg(a, 0));
		Ok(vm.new_byte_array(t.as_bytes()).into())
	});
	stub(vm, s, "toString", "()Ljava/lang/String;", |_, a| Ok(arg(a, 0)));
	stub(vm, s, "valueOf", "*", |vm, a| {
		let v = arg(a, 0);
		if let Some(r) = v.r() {
			if vm.is_string(r) {
				return Ok(v);
			}
		}
		let t = vm.extract_string(v);
		jstr(vm, &t)
	});
	stub(vm, s, "format", "*", |vm, a| {
		let fmt = vm.extract_string(arg(a, 0));
		let args: Vec<Option<Ref>> = vm.ref_array(arg(a, 1).r()).map(|x| x.to_vec()).unwrap_or_default();
		let mut out = String::new();
		let mut it = args.into_iter();
		let mut chars = fmt.chars().peekable();
		while let Some(c) = chars.next() {
			if c == '%' && matches!(chars.peek(), Some('s' | 'd' | 'i' | 'f')) {
				chars.next();
				let v = it.next().flatten();
				out.push_str(&vm.str_of(v));
			} else {
				out.push(c);
			}
		}
		jstr(vm, &out)
	});
	for sb in ["java/lang/StringBuilder", "java/lang/StringBuffer"] {
		stub(vm, sb, "<init>", "*", |vm, a| {
			let t = if a.len() > 1 && matches!(a[1], Value::Ref(_)) { vm.extract_string(a[1]) } else { String::new() };
			vm.set_native(this(a), NativeData::Text(t));
			Ok(Value::Void)
		});
		let sbtext = |vm: &Vm, r: Ref| -> String {
			match vm.native(r) {
				Some(NativeData::Text(t)) => t.clone(),
				_ => String::new(),
			}
		};
		stub(vm, sb, "append", "*", move |vm, a| {
			let v = arg(a, 1);
			let piece = vm.extract_string(v);
			let t = sbtext(vm, this(a)) + &piece;
			vm.set_native(this(a), NativeData::Text(t));
			Ok(arg(a, 0))
		});
		stub(vm, sb, "append", "(C)Ljava/lang/StringBuilder;", move |vm, a| {
			let mut t = sbtext(vm, this(a));
			t.push_str(&String::from_utf16_lossy(&[arg(a, 1).i() as u16]));
			vm.set_native(this(a), NativeData::Text(t));
			Ok(arg(a, 0))
		});
		stub(vm, sb, "append", "(Z)Ljava/lang/StringBuilder;", move |vm, a| {
			let t = sbtext(vm, this(a)) + if arg(a, 1).i() != 0 { "true" } else { "false" };
			vm.set_native(this(a), NativeData::Text(t));
			Ok(arg(a, 0))
		});
		stub(vm, sb, "length", "()I", move |vm, a| Ok(Value::Int(sbtext(vm, this(a)).encode_utf16().count() as i32)));
		stub(vm, sb, "toString", "()Ljava/lang/String;", move |vm, a| {
			let t = sbtext(vm, this(a));
			jstr(vm, &t)
		});
	}
	register_wrappers(vm, true);
}

fn register_wrappers(vm: &mut Vm, stubs: bool) {
	if stubs {
		let boxer = |cls: &'static str, desc: &'static str, field: &'static str, k: Kind| {
			move |vm: &mut Vm, a: &[Value]| -> JResult<Value> {
				let v = vm.adapt_value(arg(a, 0), k)?;
				let o = vm.create_object(cls, Some(NativeData::Value(v)))?;
				vm.set_field(o, field, desc, v);
				Ok(o.into())
			}
		};
		stub(vm, "java/lang/Integer", "valueOf", "(I)Ljava/lang/Integer;", boxer("java/lang/Integer", "I", "value", Kind::Int));
		stub(vm, "java/lang/Long", "valueOf", "(J)Ljava/lang/Long;", boxer("java/lang/Long", "J", "value", Kind::Long));
		stub(vm, "java/lang/Float", "valueOf", "(F)Ljava/lang/Float;", boxer("java/lang/Float", "F", "value", Kind::Float));
		stub(vm, "java/lang/Double", "valueOf", "(D)Ljava/lang/Double;", boxer("java/lang/Double", "D", "value", Kind::Double));
		stub(vm, "java/lang/Boolean", "valueOf", "(Z)Ljava/lang/Boolean;", boxer("java/lang/Boolean", "Z", "value", Kind::Boolean));
		stub(vm, "java/lang/Integer", "intValue", "()I", |vm, a| Ok(super::unbox(vm, this(a), Kind::Int)));
		stub(vm, "java/lang/Long", "longValue", "()J", |vm, a| Ok(super::unbox(vm, this(a), Kind::Long)));
		stub(vm, "java/lang/Float", "floatValue", "()F", |vm, a| Ok(super::unbox(vm, this(a), Kind::Float)));
		stub(vm, "java/lang/Double", "doubleValue", "()D", |vm, a| Ok(super::unbox(vm, this(a), Kind::Double)));
		stub(vm, "java/lang/Boolean", "booleanValue", "()Z", |vm, a| Ok(super::unbox(vm, this(a), Kind::Boolean)));
		stub(vm, "java/lang/Integer", "parseInt", "(Ljava/lang/String;)I", |vm, a| {
			let t = vm.extract_string(arg(a, 0));
			Ok(Value::Int(parse_int_prefix(&t)))
		});
		stub(vm, "java/lang/Integer", "toString", "(I)Ljava/lang/String;", |vm, a| {
			let t = arg(a, 0).i().to_string();
			jstr(vm, &t)
		});
		stub(vm, "java/lang/Integer", "toHexString", "(I)Ljava/lang/String;", |vm, a| {
			let t = format!("{:x}", arg(a, 0).i() as u32);
			jstr(vm, &t)
		});
	}
	reg(vm, "java/lang/Float", "floatToRawIntBits", "(F)I", |_, a| Ok(Value::Int(arg(a, 0).f().to_bits() as i32)));
	reg(vm, "java/lang/Float", "floatToIntBits", "(F)I", |_, a| {
		let f = arg(a, 0).f();
		Ok(Value::Int(if f.is_nan() { 0x7fc00000 } else { f.to_bits() as i32 }))
	});
	reg(vm, "java/lang/Float", "intBitsToFloat", "(I)F", |_, a| Ok(Value::Float(f32::from_bits(arg(a, 0).i() as u32))));
	reg(vm, "java/lang/Double", "doubleToRawLongBits", "(D)J", |_, a| Ok(Value::Long(arg(a, 0).d().to_bits() as i64)));
	reg(vm, "java/lang/Double", "doubleToLongBits", "(D)J", |_, a| {
		let d = arg(a, 0).d();
		Ok(Value::Long(if d.is_nan() { 0x7ff8000000000000 } else { d.to_bits() as i64 }))
	});
	reg(vm, "java/lang/Double", "longBitsToDouble", "(J)D", |_, a| Ok(Value::Double(f64::from_bits(arg(a, 0).j() as u64))));
}

// JS Number.parseInt(s, 10) | 0
fn parse_int_prefix(s: &str) -> i32 {
	let t = s.trim_start();
	let (neg, rest) = match t.as_bytes().first() {
		Some(b'-') => (true, &t[1..]),
		Some(b'+') => (false, &t[1..]),
		_ => (false, t),
	};
	let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
	if digits.is_empty() {
		return 0;
	}
	let v: f64 = digits.parse().unwrap_or(0.0);
	let v = if neg { -v } else { v };
	(v as i64 as i32) as i32
}

fn register_math(vm: &mut Vm) {
	for m in ["java/lang/Math", "java/lang/StrictMath"] {
		macro_rules! d1 {
			($n:expr, $f:expr) => {
				reg(vm, m, $n, "(D)D", |_, a| Ok(Value::Double($f(arg(a, 0).d()))));
			};
		}
		d1!("sin", f64::sin);
		d1!("cos", f64::cos);
		d1!("tan", f64::tan);
		d1!("asin", f64::asin);
		d1!("acos", f64::acos);
		d1!("atan", f64::atan);
		d1!("sinh", f64::sinh);
		d1!("cosh", f64::cosh);
		d1!("tanh", f64::tanh);
		d1!("sqrt", f64::sqrt);
		d1!("cbrt", f64::cbrt);
		d1!("floor", f64::floor);
		d1!("ceil", f64::ceil);
		d1!("log", f64::ln);
		d1!("log10", f64::log10);
		d1!("log1p", f64::ln_1p);
		d1!("exp", f64::exp);
		d1!("expm1", f64::exp_m1);
		reg(vm, m, "abs", "(D)D", |_, a| Ok(Value::Double(arg(a, 0).d().abs())));
		reg(vm, m, "pow", "(DD)D", |_, a| Ok(Value::Double(js_pow(arg(a, 0).d(), arg(a, 1).d()))));
		reg(vm, m, "abs", "(I)I", |_, a| Ok(Value::Int(arg(a, 0).i().wrapping_abs())));
		reg(vm, m, "abs", "(J)J", |_, a| Ok(Value::Long(arg(a, 0).j().wrapping_abs())));
		reg(vm, m, "abs", "(F)F", |_, a| Ok(Value::Float(arg(a, 0).f().abs())));
		reg(vm, m, "max", "(II)I", |_, a| Ok(Value::Int(arg(a, 0).i().max(arg(a, 1).i()))));
		reg(vm, m, "min", "(II)I", |_, a| Ok(Value::Int(arg(a, 0).i().min(arg(a, 1).i()))));
		reg(vm, m, "max", "(DD)D", |_, a| Ok(Value::Double(js_max(arg(a, 0).d(), arg(a, 1).d()))));
		reg(vm, m, "min", "(DD)D", |_, a| Ok(Value::Double(js_min(arg(a, 0).d(), arg(a, 1).d()))));
		reg(vm, m, "max", "(FF)F", |_, a| Ok(Value::Float(js_max(arg(a, 0).d(), arg(a, 1).d()) as f32)));
		reg(vm, m, "min", "(FF)F", |_, a| Ok(Value::Float(js_min(arg(a, 0).d(), arg(a, 1).d()) as f32)));
		reg(vm, m, "atan2", "(DD)D", |_, a| Ok(Value::Double(arg(a, 0).d().atan2(arg(a, 1).d()))));
		reg(vm, m, "hypot", "(DD)D", |_, a| Ok(Value::Double(arg(a, 0).d().hypot(arg(a, 1).d()))));
		reg(vm, m, "IEEEremainder", "(DD)D", |_, a| {
			let (x, y) = (arg(a, 0).d(), arg(a, 1).d());
			Ok(Value::Double(x - js_round(x / y) * y))
		});
		reg(vm, m, "random", "()D", |vm, _| Ok(Value::Double(next_random(vm))));
	}
	reg(vm, "java/awt/Toolkit", "initIDs", "()V", |_, _| Ok(Value::Void));
}

fn js_pow(x: f64, y: f64) -> f64 {
	// JS: 1 ** NaN and (+-1) ** +-Infinity are NaN, unlike powf
	if y.is_nan() || (x.abs() == 1.0 && y.is_infinite()) {
		return f64::NAN;
	}
	x.powf(y)
}

fn js_max(a: f64, b: f64) -> f64 {
	if a.is_nan() || b.is_nan() {
		return f64::NAN;
	}
	if a == b {
		return if a.is_sign_positive() { a } else { b };
	}
	a.max(b)
}

fn js_min(a: f64, b: f64) -> f64 {
	if a.is_nan() || b.is_nan() {
		return f64::NAN;
	}
	if a == b {
		return if a.is_sign_negative() { a } else { b };
	}
	a.min(b)
}

fn js_round(x: f64) -> f64 {
	(x + 0.5).floor()
}

pub(crate) fn next_random(vm: &mut Vm) -> f64 {
	// xorshift64*, seeded per VM
	let mut x = vm.st.rng_state;
	x ^= x >> 12;
	x ^= x << 25;
	x ^= x >> 27;
	vm.st.rng_state = x;
	((x.wrapping_mul(0x2545_f491_4f6c_dd1d) >> 11) as f64) / ((1u64 << 53) as f64)
}

pub(crate) fn main_thread(vm: &mut Vm) -> JResult<Ref> {
	if let Some(t) = vm.st.main_thread {
		return Ok(t);
	}
	let g = vm.create_object("java/lang/ThreadGroup", Some(NativeData::Thread { name: "main".into() }))?;
	vm.pinned.push(g);
	vm.st.main_thread_group = Some(g);
	let gn = vm.new_string("main")?;
	vm.set_field(g, "name", "Ljava/lang/String;", gn.into());
	vm.set_field(g, "maxPriority", "I", Value::Int(10));
	vm.set_field(g, "parent", "Ljava/lang/ThreadGroup;", NULL);
	vm.set_field(g, "nthreads", "I", Value::Int(1));
	let t = vm.create_object("java/lang/Thread", Some(NativeData::Thread { name: "Client thread".into() }))?;
	vm.pinned.push(t);
	vm.st.main_thread = Some(t);
	let name: Vec<u16> = "Client thread".encode_utf16().collect();
	let chars = vm.new_array("[C", ArrayData::Char(name.into()));
	vm.set_field(t, "name", "[C", chars.into());
	vm.set_field(t, "group", "Ljava/lang/ThreadGroup;", g.into());
	vm.set_field(t, "priority", "I", Value::Int(5));
	vm.set_field(t, "tid", "J", Value::Long(1));
	vm.set_field(t, "threadStatus", "I", Value::Int(5));
	let cl = default_class_loader(vm)?;
	vm.set_field(t, "contextClassLoader", "Ljava/lang/ClassLoader;", cl);
	let arr = vm.new_obj_array("java/lang/Thread", 4)?;
	if let Some(ArrayData::Ref(v)) = vm.array_mut(arr) {
		v[0] = Some(t);
	}
	vm.set_field(g, "threads", "[Ljava/lang/Thread;", arr.into());
	Ok(t)
}

pub(crate) fn thread_name(vm: &mut Vm, t: Ref) -> String {
	if let Some(NativeData::Thread { name }) = vm.native(t) {
		if !name.is_empty() {
			return name.clone();
		}
	}
	// this rt.jar keeps Thread.name as a String (JDK 8u later builds), older ones as char[]
	if let Some(s) = vm.field_ref(t, "name", "Ljava/lang/String;") {
		return vm.str_of(Some(s));
	}
	if let Some(arr) = vm.field_ref(t, "name", "[C") {
		if let Some(ArrayData::Char(c)) = vm.array(arr) {
			return String::from_utf16_lossy(c);
		}
	}
	"Thread".into()
}

fn register_runtime_thread(vm: &mut Vm) {
	reg(vm, "java/lang/Runtime", "getRuntime", "()Ljava/lang/Runtime;", |vm, _| {
		if let Some(r) = vm.st.runtime_obj {
			return Ok(r.into());
		}
		let r = vm.create_object("java/lang/Runtime", None)?;
		vm.pinned.push(r);
		vm.st.runtime_obj = Some(r);
		Ok(r.into())
	});
	reg(vm, "java/lang/Runtime", "availableProcessors", "()I", |_, _| Ok(Value::Int(2)));
	reg(vm, "java/lang/Runtime", "maxMemory", "()J", |_, _| Ok(Value::Long(2147483648)));
	reg(vm, "java/lang/Runtime", "totalMemory", "()J", |_, _| Ok(Value::Long(536870912)));
	reg(vm, "java/lang/Runtime", "freeMemory", "()J", |_, _| Ok(Value::Long(402653184)));
	reg(vm, "java/lang/Runtime", "addShutdownHook", "(Ljava/lang/Thread;)V", |_, _| Ok(Value::Void));

	let t = "java/lang/Thread";
	reg(vm, t, "registerNatives", "()V", |_, _| Ok(Value::Void));
	reg(vm, t, "currentThread", "()Ljava/lang/Thread;", |vm, _| match vm.current_thread {
		Some(r) => Ok(r.into()),
		None => Ok(main_thread(vm)?.into()),
	});
	reg(vm, t, "setName", "(Ljava/lang/String;)V", |vm, a| {
		let s = vm.extract_string(arg(a, 1));
		let r = this(a);
		vm.set_native(r, NativeData::Thread { name: s.clone() });
		let u: Vec<u16> = s.encode_utf16().collect();
		let chars = vm.new_array("[C", ArrayData::Char(u.into()));
		vm.set_field(r, "name", "[C", chars.into());
		Ok(Value::Void)
	});
	reg(vm, t, "getName", "()Ljava/lang/String;", |vm, a| {
		let n = thread_name(vm, this(a));
		jstr(vm, &n)
	});
	reg(vm, t, "sleep", "(J)V", |vm, _| {
		vm.pump_coop_threads();
		Ok(Value::Void)
	});
	// Thread.yield is a scheduling hint the client calls every frame; pumping the cooperative
	// threads here as well ran the server and the chunk workers a second time per frame
	reg(vm, t, "yield", "()V", |_, _| Ok(Value::Void));
	reg(vm, t, "start", "()V", |vm, a| {
		crate::threads::start_java_thread(vm, this(a))?;
		Ok(Value::Void)
	});
	reg(vm, t, "start0", "()V", |vm, a| {
		crate::threads::start_java_thread(vm, this(a))?;
		Ok(Value::Void)
	});
	reg(vm, t, "setPriority0", "(I)V", |_, _| Ok(Value::Void));
	reg(vm, t, "isAlive", "()Z", |vm, a| {
		let r = this(a);
		if Some(r) == vm.st.main_thread {
			return Ok(int(true));
		}
		Ok(int(vm.coop_threads.iter().any(|c| {
			let c = c.borrow();
			c.thread_obj == r && c.alive
		})))
	});
	reg(vm, t, "isInterrupted", "(Z)Z", |_, _| Ok(Value::Int(0)));
	reg(vm, t, "interrupt0", "()V", |_, _| Ok(Value::Void));
	reg(vm, t, "holdsLock", "(Ljava/lang/Object;)Z", |_, _| Ok(Value::Int(1)));
	reg(vm, t, "getThreads", "()[Ljava/lang/Thread;", |vm, _| {
		let mut v = vec![Some(main_thread(vm)?)];
		for c in &vm.coop_threads {
			let c = c.borrow();
			if c.alive {
				v.push(Some(c.thread_obj));
			}
		}
		Ok(vm.new_ref_array_from("java/lang/Thread", &v)?.into())
	});

	let th = "java/lang/Throwable";
	stub(vm, th, "<init>", "*", |vm, a| {
		let r = this(a);
		if let Some(a1) = arg(a, 1).r() {
			if vm.is_string(a1) {
				vm.set_field(r, "detailMessage", "Ljava/lang/String;", a1.into());
			} else {
				vm.set_field(r, "cause", "Ljava/lang/Throwable;", a1.into());
			}
		}
		if let Some(a2) = arg(a, 2).r() {
			vm.set_field(r, "cause", "Ljava/lang/Throwable;", a2.into());
		}
		Ok(Value::Void)
	});
	reg(vm, th, "fillInStackTrace", "*", |vm, a| {
		let r = this(a);
		let frames = vm.frames.iter().rev().copied().collect();
		vm.set_native(r, NativeData::Frames(frames));
		vm.set_field(r, "backtrace", "Ljava/lang/Object;", r.into());
		Ok(r.into())
	});
	reg(vm, th, "getStackTraceDepth", "()I", |vm, a| {
		Ok(Value::Int(match vm.native(this(a)) {
			Some(NativeData::Frames(f)) => f.len() as i32,
			_ => 0,
		}))
	});
	reg(vm, th, "getStackTraceElement", "(I)Ljava/lang/StackTraceElement;", |vm, a| {
		let f = match vm.native(this(a)) {
			Some(NativeData::Frames(f)) => f.get(arg(a, 1).i() as usize).copied(),
			_ => None,
		};
		let ste = vm.create_object("java/lang/StackTraceElement", None)?;
		let (cls, m) = match f {
			Some(m) => {
				let mm = &vm.methods[m.0 as usize];
				(java_name(&vm.class(mm.class).name), mm.name.to_string())
			}
			None => ("Unknown".to_string(), "unknown".to_string()),
		};
		let simple = cls.rsplit('.').next().unwrap_or(&cls).to_string();
		let c = vm.new_string(&cls)?;
		vm.set_field(ste, "declaringClass", "Ljava/lang/String;", c.into());
		let mn = vm.new_string(&m)?;
		vm.set_field(ste, "methodName", "Ljava/lang/String;", mn.into());
		let fname = vm.new_string(&format!("{simple}.java"))?;
		vm.set_field(ste, "fileName", "Ljava/lang/String;", fname.into());
		vm.set_field(ste, "lineNumber", "I", Value::Int(1));
		Ok(ste.into())
	});
	stub(vm, th, "getMessage", "()Ljava/lang/String;", |vm, a| Ok(vm.get_field(this(a), "detailMessage", "Ljava/lang/String;")));
	stub(vm, th, "printStackTrace", "*", |vm, a| {
		let r = this(a);
		let m = vm.get_field(r, "detailMessage", "Ljava/lang/String;");
		let msg = if m.is_null() { String::new() } else { vm.extract_string(m) };
		let line = format!("{}: {msg}", vm.class_name_of(r));
		vm.err(&line);
		Ok(Value::Void)
	});
}

fn register_reflection(vm: &mut Vm) {
	reg(vm, "java/security/AccessController", "doPrivileged", "*", |vm, a| {
		vm.invoke_virtual("java/security/PrivilegedAction", "run", "()Ljava/lang/Object;", &[arg(a, 0)])
	});
	reg(vm, "java/security/AccessController", "getStackAccessControlContext", "()Ljava/security/AccessControlContext;", |_, _| Ok(NULL));
	reg(vm, "java/security/AccessController", "getInheritedAccessControlContext", "()Ljava/security/AccessControlContext;", |_, _| Ok(NULL));
	reg(vm, "sun/reflect/Reflection", "getCallerClass", "()Ljava/lang/Class;", |vm, _| {
		let n = vm.frames.len();
		let c = if n >= 2 { vm.methods[vm.frames[n - 2].0 as usize].class } else { vm.load_class("java/lang/Object") };
		Ok(vm.class_object(c)?.into())
	});
	reg(vm, "sun/reflect/Reflection", "getCallerClass", "(I)Ljava/lang/Class;", |vm, a| {
		let n = vm.frames.len() as i64;
		let idx = n - arg(a, 0).i() as i64;
		let c = if idx >= 0 && idx < n { vm.methods[vm.frames[idx as usize].0 as usize].class } else { vm.load_class("java/lang/Object") };
		Ok(vm.class_object(c)?.into())
	});
	reg(vm, "sun/reflect/Reflection", "getClassAccessFlags", "(Ljava/lang/Class;)I", |vm, a| {
		Ok(Value::Int(class_arg(vm, arg(a, 0)).map(|c| vm.class(c).access_flags as i32).unwrap_or(1)))
	});
	reg(vm, "sun/reflect/NativeMethodAccessorImpl", "invoke0", "(Ljava/lang/reflect/Method;Ljava/lang/Object;[Ljava/lang/Object;)Ljava/lang/Object;", |vm, a| {
		let mo = arg(a, 0).r().ok_or_else(|| vm.npe("invoke0"))?;
		let args: Vec<Option<Ref>> = vm.ref_array(arg(a, 2).r()).map(|x| x.to_vec()).unwrap_or_default();
		let (cls, name, desc) = match vm.native(mo) {
			Some(NativeData::MethodMeta { cls, name, desc }) => (cls.clone(), name.clone(), desc.clone()),
			_ => {
				let c = { let fv = vm.get_field(mo, "clazz", "Ljava/lang/Class;"); class_arg(vm, fv) }.unwrap_or(ClassId(0));
				let name = vm.get_field(mo, "name", "Ljava/lang/String;");
				let name = vm.extract_string(name);
				let slot = vm.get_field(mo, "slot", "I").i() as usize;
				let desc = vm
					.class(c)
					.cf
					.as_ref()
					.and_then(|cf| cf.methods.iter().filter(|m| &*m.name != "<init>" && &*m.name != "<clinit>").nth(slot).map(|m| m.descriptor.to_string()))
					.unwrap_or_else(|| "()Ljava/lang/Object;".into());
				(vm.class(c).name.to_string(), name, desc)
			}
		};
		let md = parse_method_descriptor(&desc).map_err(|e| Throw::Fatal(e.0))?;
		let mut un = Vec::new();
		for (i, k) in md.kinds.iter().enumerate() {
			let v = Value::Ref(args.get(i).copied().flatten());
			un.push(vm.adapt_value(v, *k)?);
		}
		let mods = vm.get_field(mo, "modifiers", "I").i() as u16;
		let res = if mods & ACC_STATIC != 0 {
			vm.invoke_static(&cls, &name, &desc, &un)?
		} else {
			let mut full = vec![arg(a, 1)];
			full.extend(un);
			vm.invoke_virtual(&cls, &name, &desc, &full)?
		};
		if md.ret_kind == Kind::Void {
			return Ok(NULL);
		}
		vm.box_value(res, &md.ret)
	});
	reg(vm, "sun/reflect/NativeConstructorAccessorImpl", "newInstance0", "(Ljava/lang/reflect/Constructor;[Ljava/lang/Object;)Ljava/lang/Object;", |vm, a| {
		let co = arg(a, 0).r().ok_or_else(|| vm.npe("newInstance0"))?;
		let args: Vec<Option<Ref>> = vm.ref_array(arg(a, 1).r()).map(|x| x.to_vec()).unwrap_or_default();
		let (cls, desc) = match vm.native(co) {
			Some(NativeData::MethodMeta { cls, desc, .. }) => (cls.clone(), desc.clone()),
			_ => {
				let c = { let fv = vm.get_field(co, "clazz", "Ljava/lang/Class;"); class_arg(vm, fv) }.unwrap_or(ClassId(0));
				let slot = vm.get_field(co, "slot", "I").i() as usize;
				let desc = vm
					.class(c)
					.cf
					.as_ref()
					.and_then(|cf| cf.methods.iter().filter(|m| &*m.name == "<init>").nth(slot).map(|m| m.descriptor.to_string()))
					.unwrap_or_else(|| "()V".into());
				(vm.class(c).name.to_string(), desc)
			}
		};
		let md = parse_method_descriptor(&desc).map_err(|e| Throw::Fatal(e.0))?;
		let inst = vm.create_object(&cls, None)?;
		let mut full = vec![Value::from(inst)];
		for (i, k) in md.kinds.iter().enumerate() {
			let v = Value::Ref(args.get(i).copied().flatten());
			full.push(vm.adapt_value(v, *k)?);
		}
		vm.invoke_special(&cls, "<init>", &desc, &full)?;
		Ok(inst.into())
	});

	reg(vm, "java/lang/reflect/Array", "newArray", "(Ljava/lang/Class;I)Ljava/lang/Object;", |vm, a| {
		let c = class_arg(vm, arg(a, 0)).unwrap_or(ClassId(0));
		new_reflect_array(vm, c, arg(a, 1).i())
	});
	reg(vm, "java/lang/reflect/Array", "multiNewArray", "(Ljava/lang/Class;[I)Ljava/lang/Object;", |vm, a| {
		let c = class_arg(vm, arg(a, 0)).unwrap_or(ClassId(0));
		let dims: Vec<i32> = match arg(a, 1).r().and_then(|r| vm.array(r)) {
			Some(ArrayData::Int(d)) => d.to_vec(),
			_ => Vec::new(),
		};
		let cc = vm.class(c);
		let mut desc = if cc.is_primitive || cc.is_array { cc.name.to_string() } else { format!("L{};", cc.name) };
		for _ in 0..dims.len() {
			desc.insert(0, '[');
		}
		Ok(vm.new_multi_array(&desc, &dims)?.into())
	});
	reg(vm, "java/lang/reflect/Array", "getLength", "(Ljava/lang/Object;)I", |vm, a| Ok(Value::Int(vm.array_len(arg(a, 0).r())?)));

	reg(vm, "java/io/PrintStream", "println", "*", |vm, a| print_native(vm, a));
	reg(vm, "java/io/PrintStream", "print", "*", |vm, a| print_native(vm, a));
}

fn print_native(vm: &mut Vm, a: &[Value]) -> JResult<Value> {
	let is_err = matches!(vm.native(this(a)), Some(NativeData::PrintStream { err: true }));
	let msg = if a.len() > 1 { vm.extract_string(a[1]) } else { String::new() };
	if is_err {
		vm.err(&msg);
	} else {
		vm.out(&msg);
	}
	Ok(Value::Void)
}

pub(crate) fn new_reflect_array(vm: &mut Vm, comp: ClassId, len: i32) -> JResult<Value> {
	let c = vm.class(comp);
	if c.is_primitive {
		let at = match &*c.name {
			"Z" => 4,
			"C" => 5,
			"F" => 6,
			"D" => 7,
			"B" => 8,
			"S" => 9,
			"J" => 11,
			_ => 10,
		};
		return Ok(vm.new_prim_array(at, len)?.into());
	}
	let n = c.name.to_string();
	Ok(vm.new_obj_array(&n, len)?.into())
}

pub(super) fn register(vm: &mut Vm) {
	register_object_class(vm);
	register_system(vm);
	register_strings(vm);
	register_math(vm);
	register_runtime_thread(vm);
	register_reflection(vm);
}
