use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const STATIC_LIBS: [&str; 8] = [
    "holywisp-client",
    "hw_wt",
    "hw_quic",
    "hw_quic_wire",
    "hw_tls",
    "hw_crypto_asym",
    "hw_crypto_sym",
    "holywisp",
];

fn main() {
    println!("cargo:rustc-check-cfg=cfg(has_holywisp)");
    println!("cargo:rerun-if-env-changed=HOLYWISP_DIR");

    let target_arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    if target_arch == "wasm32" {
        return;
    }

    let holywisp_dir = env::var("HOLYWISP_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("/home/dev/src/holyWisp"));

    let lib_dir = holywisp_dir.join("build").join("release");
    let client_lib = lib_dir.join("libholywisp-client.a");
    let core_lib = lib_dir.join("libholywisp.a");

    if !client_lib.exists() || !core_lib.exists() {
        return;
    }

    let mut archive_paths = Vec::with_capacity(STATIC_LIBS.len());
    for name in STATIC_LIBS {
        let path = lib_dir.join(format!("lib{name}.a"));
        if !path.exists() {
            return;
        }
        println!("cargo:rerun-if-changed={}", path.display());
        archive_paths.push(path);
    }

    println!("cargo:rustc-cfg=has_holywisp");

    if is_gcc_slim_lto(&client_lib) {
        materialize_gcc_lto(&archive_paths);
    } else {
        println!("cargo:rustc-link-search=native={}", lib_dir.display());
        for name in STATIC_LIBS {
            println!("cargo:rustc-link-lib=static={name}");
        }
    }

    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "linux" {
        println!("cargo:rustc-link-lib=util");
        println!("cargo:rustc-link-lib=pthread");
        println!("cargo:rustc-link-lib=m");
    }
}

/// holyWisp's release CMake build uses GCC slim LTO (`.gnu.lto_*` sections only), which rust-lld
/// cannot read directly. Detect it so we can materialize standard ELF object code into OUT_DIR.
fn is_gcc_slim_lto(archive: &Path) -> bool {
    let Ok(bytes) = fs::read(archive) else {
        return false;
    };
    bytes.windows(9).any(|w| w == b".gnu.lto_")
}

fn materialize_gcc_lto(archives: &[PathBuf]) {
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR not set"));
    let obj_path = out_dir.join("holywisp_nolto.o");
    let bundle_lib = out_dir.join("libholywisp_native.a");

    let cc = env::var("CC").unwrap_or_else(|_| "cc".to_string());
    let mut cmd = Command::new(&cc);
    cmd.args([
        "-flto=auto",
        "-flinker-output=nolto-rel",
        "-r",
        "-nostdlib",
        "-Wl,--whole-archive",
    ]);
    for archive in archives {
        cmd.arg(archive);
    }
    cmd.arg("-Wl,--no-whole-archive").arg("-o").arg(&obj_path);

    let status = cmd
        .status()
        .unwrap_or_else(|e| panic!("failed to run `{cc}` to materialize holyWisp LTO libs: {e}"));
    assert!(
        status.success(),
        "`{cc}` failed to materialize holyWisp GCC LTO archives (exit {status})"
    );

    if bundle_lib.exists() {
        let _ = fs::remove_file(&bundle_lib);
    }
    let ar = env::var("AR").unwrap_or_else(|_| "ar".to_string());
    let ar_status = Command::new(&ar)
        .arg("rcs")
        .arg(&bundle_lib)
        .arg(&obj_path)
        .status()
        .unwrap_or_else(|e| panic!("failed to run `{ar}`: {e}"));
    assert!(
        ar_status.success(),
        "`{ar}` failed to create {} (exit {ar_status})",
        bundle_lib.display()
    );

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=holywisp_native");
}
