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
}
