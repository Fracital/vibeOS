// Builds vibe-html (native/vibe-html, the KrunkNative HTML/CSS engine) with its own CMake build
// and links it statically: vibeBox Native draws its UI (src/ui) through it. The CMake build
// tree lives in OUT_DIR, so cargo's incremental rules decide when it reruns.

use std::path::PathBuf;
use std::process::Command;

fn run(cmd: &mut Command) {
	let status = cmd.status().unwrap_or_else(|e| panic!("cannot run {cmd:?}: {e}"));
	assert!(status.success(), "{cmd:?} failed with {status}");
}

fn main() {
	let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
	let src = manifest.join("../../../native/vibe-html").canonicalize().expect("native/vibe-html");
	let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("vibe-html");
	for d in ["src", "include", "third_party/lexbor", "CMakeLists.txt"] {
		println!("cargo:rerun-if-changed={}", src.join(d).display());
	}
	if !out.join("build.ninja").exists() {
		run(Command::new("cmake").arg("-S").arg(&src).arg("-B").arg(&out).args(["-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_POSITION_INDEPENDENT_CODE=ON"]));
	}
	let jobs = std::env::var("NUM_JOBS").unwrap_or_else(|_| "8".into());
	run(Command::new("cmake").arg("--build").arg(&out).args(["--target", "vibe_html", "-j", &jobs]));
	println!("cargo:rustc-link-search=native={}", out.display());
	println!("cargo:rustc-link-search=native={}", out.join("third_party/lexbor").display());
	println!("cargo:rustc-link-search=native={}", out.join("third_party/freetype").display());
	println!("cargo:rustc-link-lib=static=vibe_html");
	println!("cargo:rustc-link-lib=static=lexbor");
	println!("cargo:rustc-link-lib=static=freetype");
	// FreeType decodes the WOFF2 web fonts with the system Brotli when CMake found it
	let cache = std::fs::read_to_string(out.join("CMakeCache.txt")).unwrap_or_default();
	if cache.contains("FT_DISABLE_BROTLI:BOOL=FALSE") {
		println!("cargo:rustc-link-lib=brotlidec");
	}
	println!("cargo:rustc-link-lib=m");
	// Fedora 45's libm exports cosh/sinh at GLIBC_2.44 and atan2f/sqrtf/acosf at GLIBC_2.43.
	// Bind them to GLIBC_2.2.5 via --wrap so published linux-x86_64 binaries run on older glibc hosts.
	if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux")
		&& std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("x86_64")
	{
		let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
		let shim_c = out_dir.join("glibc_compat.c");
		let shim_o = out_dir.join("glibc_compat.o");
		let shim_a = out_dir.join("libglibc_compat.a");
		let c_src = r#"
double __old_cosh(double x);
double __old_sinh(double x);
float __old_atan2f(float y, float x);
float __old_sqrtf(float x);
float __old_acosf(float x);

__asm__(".symver __old_cosh,cosh@GLIBC_2.2.5");
__asm__(".symver __old_sinh,sinh@GLIBC_2.2.5");
__asm__(".symver __old_atan2f,atan2f@GLIBC_2.2.5");
__asm__(".symver __old_sqrtf,sqrtf@GLIBC_2.2.5");
__asm__(".symver __old_acosf,acosf@GLIBC_2.2.5");

double __wrap_cosh(double x) { return __old_cosh(x); }
double __wrap_sinh(double x) { return __old_sinh(x); }
float __wrap_atan2f(float y, float x) { return __old_atan2f(y, x); }
float __wrap_sqrtf(float x) { return __old_sqrtf(x); }
float __wrap_acosf(float x) { return __old_acosf(x); }
"#;
		std::fs::write(&shim_c, c_src).expect("write glibc_compat.c");
		run(Command::new("cc").args(["-O2", "-c", "-fPIC"]).arg(&shim_c).arg("-o").arg(&shim_o));
		run(Command::new("ar").args(["crs"]).arg(&shim_a).arg(&shim_o));
		println!("cargo:rustc-link-search=native={}", out_dir.display());
		println!("cargo:rustc-link-lib=static=glibc_compat");
		for sym in ["cosh", "sinh", "atan2f", "sqrtf", "acosf"] {
			println!("cargo:rustc-link-arg=-Wl,--wrap={sym}");
		}
	}
	println!("cargo::rustc-check-cfg=cfg(has_knwp2)");
	let knwp2_dir = std::path::Path::new("/home/dev/src/krunkbots/c/knwp2");
	let knwp2_lib = knwp2_dir.join("libknwp2.a");
	if knwp2_lib.is_file() {
		println!("cargo:rerun-if-changed={}", knwp2_lib.display());
		println!("cargo:rustc-link-search=native={}", knwp2_dir.display());
		println!("cargo:rustc-link-lib=static=knwp2");
		println!("cargo:rustc-cfg=has_knwp2");
	}

	let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
	let repo_root = manifest.join("../../..").canonicalize().ok();
	let ui_dir = out_dir.join("embedded-ui");
	let desktop_dir = out_dir.join("embedded-desktop");
	let _ = std::fs::create_dir_all(&ui_dir);
	let _ = std::fs::create_dir_all(&desktop_dir);

	let ui_js_path = ui_dir.join("vibebox-ui.mjs");
	let ui_css_path = ui_dir.join("vibebox-ui.css");
	let desktop_js_path = desktop_dir.join("desktop.js");
	let desktop_css_path = desktop_dir.join("desktop.css");

	for rel in [
		"ui-js/bundle.mjs",
		"ui-js/entry.ts",
		"ui-js/css-entry.ts",
		"ui-js/shell.html",
		"ui-js/shims",
		"../../../src/dom/vibebox",
		"../../../src/dom/xfceSettings.ts",
		"native/bundle.mjs",
		"native/desktop/entry.ts",
	] {
		let p = manifest.join(rel);
		if p.exists() {
			println!("cargo:rerun-if-changed={}", p.display());
		}
	}

	let build_time_ms = std::time::SystemTime::now()
		.duration_since(std::time::UNIX_EPOCH)
		.unwrap_or_default()
		.as_millis();
	println!("cargo:rustc-env=VIBEOS_BUILD_TIME_MS={build_time_ms}");

	if let Some(root) = repo_root {
		let ui_bundle_script = manifest.join("ui-js/bundle.mjs");
		if ui_bundle_script.is_file() && root.join("src/dom").is_dir() {
			let status = Command::new("node")
				.arg(&ui_bundle_script)
				.arg(&ui_dir)
				.env("VIBEOS_BUILD_TIME_MS", build_time_ms.to_string())
				.current_dir(&root)
				.status();
			if !matches!(status, Ok(s) if s.success()) {
				panic!("ui-js/bundle.mjs failed during build.rs: {status:?}");
			}
		}

		let desktop_bundle_script = manifest.join("native/bundle.mjs");
		let desktop_entry = manifest.join("native/desktop/entry.ts");
		if desktop_bundle_script.is_file() && desktop_entry.is_file() && root.join("src/dom").is_dir() {
			let status = Command::new("node")
				.arg(&desktop_bundle_script)
				.arg(&desktop_entry)
				.arg(&desktop_js_path)
				.env("VIBEOS_BUILD_TIME_MS", build_time_ms.to_string())
				.args([
					"--define",
					"__VIBEOS_NATIVE__=true",
					"--define",
					"import.meta.env.PUBLIC_VIBEOS_VARIANT=\"full\"",
				])
				.current_dir(&root)
				.status();
			if !matches!(status, Ok(s) if s.success()) {
				panic!("native/bundle.mjs failed during build.rs: {status:?}");
			}
		}
	}

	for p in [&ui_js_path, &ui_css_path, &desktop_js_path, &desktop_css_path] {
		if !p.exists() {
			let _ = std::fs::write(p, "");
		}
	}

	// Embed standalone UI icons and web fonts so installed vibebox binaries outside a repo
	// checkout still render all icons and Noto Sans / Open Sans faces cleanly.
	let assets_rs_path = ui_dir.join("public_assets.rs");
	let mut assets_code = String::from("pub const EMBEDDED_PUBLIC_ASSETS: &[(&str, &[u8])] = &[\n");
	if let Some(root) = manifest.join("../../..").canonicalize().ok() {
		let public_dir = root.join("public");
		fn collect_assets(public_dir: &std::path::Path, dir: &std::path::Path, out: &mut Vec<(String, PathBuf)>) {
			let Ok(entries) = std::fs::read_dir(dir) else { return };
			let mut items: Vec<_> = entries.flatten().collect();
			items.sort_by_key(|e| e.path());
			for entry in items {
				let p = entry.path();
				if p.is_dir() {
					collect_assets(public_dir, &p, out);
				} else if p.is_file() {
					if let Ok(rel) = p.strip_prefix(public_dir) {
						let rel_str = rel.to_string_lossy().replace('\\', "/");
						out.push((rel_str, p));
					}
				}
			}
		}
		let mut collected = Vec::new();
		for sub in [
			"vibebox-icons",
			"fonts/open-sans",
			"fonts/noto-sans",
			"vibedos-boot/cursors-win31",
			"vibedos-boot/cursors-win9x",
			"vibedos-boot/cursors-nt4",
			"vibedos-boot/cursors-win2k",
			"vibedos-boot/cursors-xp",
			"vibedos-boot/cursors-win7",
			"vibedos-boot/cursors-win81",
			"vibedos-boot/cursors-win10",
			"vibedos-boot/cursors-win11",
		] {
			let d = public_dir.join(sub);
			if d.is_dir() {
				println!("cargo:rerun-if-changed={}", d.display());
				collect_assets(&public_dir, &d, &mut collected);
			}
		}
		for (rel, path) in collected {
			let path_str = path.to_string_lossy().replace('\\', "/");
			assets_code.push_str(&format!("\t({rel:?}, include_bytes!({path_str:?})),\n"));
		}
	}
	assets_code.push_str("];\n");
	let needs_write = std::fs::read_to_string(&assets_rs_path).map(|s| s != assets_code).unwrap_or(true);
	if needs_write {
		let _ = std::fs::write(&assets_rs_path, assets_code);
	}
}
