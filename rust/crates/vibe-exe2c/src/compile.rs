//! Clang + wasm-ld + wasm-opt compiler/linker driver with max-opt flags and size/time metrics.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

pub const CLANG_FLAGS: &[&str] = &[
    "--target=wasm32-unknown-unknown",
    "-std=c99",
    "-O3",
    "-ffreestanding",
    "-fno-builtin",
    "-flto=full",
    "-fmerge-all-constants",
    "-fomit-frame-pointer",
    "-fno-exceptions",
    "-fno-stack-protector",
    "-fno-math-errno",
    "-msimd128",
    "-mbulk-memory",
    "-mmutable-globals",
    "-mnontrapping-fptoint",
    "-msign-ext",
    "-mtail-call",
    "-mextended-const",
    "-Wno-unused-label",
    "-Wno-unused-variable",
    "-Wno-unused-function",
];

pub const WASM_LD_FLAGS: &[&str] = &[
    "--lto-O3",
    "--lto-CGO3",
    "--gc-sections",
    "--merge-data-segments",
    "--strip-debug",
    "--import-memory",
    "--no-entry",
    "--export-dynamic",
];

/// Note: `--icf=all` is rejected by lld's wasm-ld port in LLVM 24; Binaryen `wasm-opt -O4 --converge`
/// handles code folding/merging at the WASM level.
pub const WASM_OPT_FLAGS: &[&str] = &[
    "-O4",
    "--enable-simd",
    "--enable-bulk-memory",
    "--enable-mutable-globals",
    "--enable-nontrapping-float-to-int",
    "--enable-sign-ext",
    "--enable-tail-call",
    "--enable-extended-const",
    "--converge",
    "--strip-debug",
    "--strip-producers",
    "--vacuum",
    "--dce",
    "--inlining-optimizing",
    "--merge-blocks",
    "--simplify-locals",
];

#[derive(Debug, Clone)]
pub struct CompileReport {
    pub clang_path: String,
    pub wasm_ld_path: String,
    pub wasm_opt_path: String,
    pub raw_wasm_bytes: u64,
    pub lto_wasm_bytes: u64,
    pub opt_wasm_bytes: u64,
    pub clang_ms: f64,
    pub link_ms: f64,
    pub opt_ms: f64,
    pub total_ms: f64,
}

fn find_clang() -> Result<String, String> {
    for p in &[
        "/home/dev/emsdk/upstream/bin/clang",
        "/usr/bin/clang-19",
        "clang",
    ] {
        if Path::new(p).exists() || *p == "clang" {
            return Ok((*p).to_string());
        }
    }
    Err("clang not found".to_string())
}

fn find_wasm_ld() -> Result<String, String> {
    for p in &["/home/dev/emsdk/upstream/bin/wasm-ld", "wasm-ld"] {
        if Path::new(p).exists() || *p == "wasm-ld" {
            return Ok((*p).to_string());
        }
    }
    Err("wasm-ld not found".to_string())
}

fn find_wasm_opt() -> Result<String, String> {
    for p in &["/home/dev/.local/bin/wasm-opt", "wasm-opt"] {
        if Path::new(p).exists() || *p == "wasm-opt" {
            return Ok((*p).to_string());
        }
    }
    Err("wasm-opt not found".to_string())
}

fn run_cmd(prog: &str, args: &[&str]) -> Result<(), String> {
    let out = Command::new(prog)
        .args(args)
        .output()
        .map_err(|e| format!("failed to spawn {}: {}", prog, e))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let stdout = String::from_utf8_lossy(&out.stdout);
        return Err(format!(
            "{} failed ({}):\n{}{}",
            prog, out.status, stdout, stderr
        ));
    }
    Ok(())
}

pub fn compile_c_to_wasm(
    c_path: &Path,
    out_wasm: &Path,
    keep_intermediates: bool,
    no_baseline: bool,
) -> Result<CompileReport, String> {
    let clang_path = find_clang()?;
    let wasm_ld_path = find_wasm_ld()?;
    let wasm_opt_path = find_wasm_opt()?;

    let stem = out_wasm.with_extension("");
    let raw_obj: PathBuf = stem.with_extension("raw.o");
    let raw_wasm: PathBuf = stem.with_extension("raw.wasm");
    let lto_obj: PathBuf = stem.with_extension("lto.o");
    let lto_wasm: PathBuf = stem.with_extension("lto.wasm");

    let t_total = Instant::now();
    let c_str = c_path.to_string_lossy().to_string();

    // 1. Optional raw baseline (-O0, no LTO) for size comparison.
    let raw_wasm_bytes = if no_baseline {
        0
    } else {
        let raw_o_str = raw_obj.to_string_lossy().to_string();
        let raw_w_str = raw_wasm.to_string_lossy().to_string();
        run_cmd(
            &clang_path,
            &[
                "--target=wasm32-unknown-unknown",
                "-std=c99",
                "-O0",
                "-Wno-unused-label",
                "-Wno-unused-variable",
                "-Wno-unused-function",
                "-c",
                &c_str,
                "-o",
                &raw_o_str,
            ],
        )?;
        run_cmd(
            &wasm_ld_path,
            &[
                "--import-memory",
                "--no-entry",
                "--export-dynamic",
                &raw_o_str,
                "-o",
                &raw_w_str,
            ],
        )?;
        std::fs::metadata(&raw_wasm).map(|m| m.len()).unwrap_or(0)
    };

    // 2. Max-opt Clang compile with full LTO bitcode output.
    let lto_o_str = lto_obj.to_string_lossy().to_string();
    let t_clang = Instant::now();
    let mut clang_args: Vec<&str> = Vec::with_capacity(CLANG_FLAGS.len() + 4);
    clang_args.extend_from_slice(CLANG_FLAGS);
    clang_args.extend_from_slice(&["-c", &c_str, "-o", &lto_o_str]);
    run_cmd(&clang_path, &clang_args)?;
    let clang_ms = t_clang.elapsed().as_secs_f64() * 1000.0;

    // 3. wasm-ld --lto-O3 --gc-sections --merge-data-segments ...
    let lto_w_str = lto_wasm.to_string_lossy().to_string();
    let t_link = Instant::now();
    let mut ld_args: Vec<&str> = Vec::with_capacity(WASM_LD_FLAGS.len() + 3);
    ld_args.extend_from_slice(WASM_LD_FLAGS);
    ld_args.extend_from_slice(&[&lto_o_str, "-o", &lto_w_str]);
    run_cmd(&wasm_ld_path, &ld_args)?;
    let link_ms = t_link.elapsed().as_secs_f64() * 1000.0;
    let lto_wasm_bytes = std::fs::metadata(&lto_wasm).map(|m| m.len()).unwrap_or(0);

    // 4. wasm-opt -O4 --converge ...
    let out_str = out_wasm.to_string_lossy().to_string();
    let t_opt = Instant::now();
    let mut opt_args: Vec<&str> = Vec::with_capacity(WASM_OPT_FLAGS.len() + 3);
    opt_args.extend_from_slice(WASM_OPT_FLAGS);
    opt_args.extend_from_slice(&[&lto_w_str, "-o", &out_str]);
    run_cmd(&wasm_opt_path, &opt_args)?;
    let opt_ms = t_opt.elapsed().as_secs_f64() * 1000.0;
    let opt_wasm_bytes = std::fs::metadata(out_wasm).map(|m| m.len()).unwrap_or(0);

    let total_ms = t_total.elapsed().as_secs_f64() * 1000.0;

    if !keep_intermediates {
        if !no_baseline {
            let _ = std::fs::remove_file(&raw_obj);
            let _ = std::fs::remove_file(&raw_wasm);
        }
        let _ = std::fs::remove_file(&lto_obj);
        let _ = std::fs::remove_file(&lto_wasm);
    }

    Ok(CompileReport {
        clang_path,
        wasm_ld_path,
        wasm_opt_path,
        raw_wasm_bytes,
        lto_wasm_bytes,
        opt_wasm_bytes,
        clang_ms,
        link_ms,
        opt_ms,
        total_ms,
    })
}
