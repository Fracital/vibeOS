//! Clang + wasm-ld + wasm-opt compiler/linker driver with max-opt flags and size/time metrics.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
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
    "-DVIBE_CHECKED_MEM",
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

pub const CLANG_SPLIT_FLAGS: &[&str] = &[
    "--target=wasm32-unknown-unknown",
    "-std=c99",
    "-O2",
    "-ffreestanding",
    "-fno-builtin",
    "-fmerge-all-constants",
    "-fomit-frame-pointer",
    "-fno-exceptions",
    "-fno-stack-protector",
    "-fno-math-errno",
    "-DVIBE_CHECKED_MEM",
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

pub const WASM_LD_SPLIT_FLAGS: &[&str] = &[
    "--gc-sections",
    "--merge-data-segments",
    "--strip-debug",
    "--import-memory",
    "--no-entry",
    "--export-dynamic",
];

pub const WASM_OPT_SPLIT_FLAGS: &[&str] = &[
    "-O2",
    "--enable-simd",
    "--enable-bulk-memory",
    "--enable-mutable-globals",
    "--enable-nontrapping-float-to-int",
    "--enable-sign-ext",
    "--enable-tail-call",
    "--enable-extended-const",
    "--strip-debug",
    "--strip-producers",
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

fn filter_clang_flags(flags: &[&'static str], no_tail_call: bool) -> Vec<&'static str> {
    let mut out = Vec::with_capacity(flags.len() + 1);
    for &f in flags {
        if no_tail_call && f == "-mtail-call" {
            out.push("-mno-tail-call");
        } else {
            out.push(f);
        }
    }
    out
}

fn filter_wasm_opt_flags(flags: &[&'static str], no_tail_call: bool) -> Vec<&'static str> {
    let mut out = Vec::with_capacity(flags.len());
    for &f in flags {
        if no_tail_call && f == "--enable-tail-call" {
            continue;
        }
        out.push(f);
    }
    out
}

fn no_tail_call_requested() -> bool {
    std::env::args().any(|a| a == "--no-tail-call")
}

pub fn compile_c_to_wasm(
    c_path: &Path,
    out_wasm: &Path,
    keep_intermediates: bool,
    no_baseline: bool,
) -> Result<CompileReport, String> {
    compile_c_to_wasm_with_options(
        c_path,
        out_wasm,
        keep_intermediates,
        no_baseline,
        no_tail_call_requested(),
    )
}

pub fn compile_c_to_wasm_with_options(
    c_path: &Path,
    out_wasm: &Path,
    keep_intermediates: bool,
    no_baseline: bool,
    no_tail_call: bool,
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
    let eff_clang_flags = filter_clang_flags(CLANG_FLAGS, no_tail_call);
    let mut clang_args: Vec<&str> = Vec::with_capacity(eff_clang_flags.len() + 4);
    clang_args.extend_from_slice(&eff_clang_flags);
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
    let eff_opt_flags = filter_wasm_opt_flags(WASM_OPT_FLAGS, no_tail_call);
    let mut opt_args: Vec<&str> = Vec::with_capacity(eff_opt_flags.len() + 3);
    opt_args.extend_from_slice(&eff_opt_flags);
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

/// Compile multiple C99 translation units sharing `common.h` in parallel across host CPU cores,
/// link them with `wasm-ld`, and optimize with `wasm-opt -O2`.
pub fn compile_split_c_to_wasm(
    split_dir: &Path,
    c_files: &[PathBuf],
    out_wasm: &Path,
    keep_intermediates: bool,
) -> Result<CompileReport, String> {
    compile_split_c_to_wasm_with_options(
        split_dir,
        c_files,
        out_wasm,
        keep_intermediates,
        no_tail_call_requested(),
    )
}

/// Same as `compile_split_c_to_wasm` with explicit `no_tail_call` toggle for default
/// `wabt` `wasm-validate` compatibility.
pub fn compile_split_c_to_wasm_with_options(
    split_dir: &Path,
    c_files: &[PathBuf],
    out_wasm: &Path,
    keep_intermediates: bool,
    no_tail_call: bool,
) -> Result<CompileReport, String> {
    let clang_path = find_clang()?;
    let wasm_ld_path = find_wasm_ld()?;
    let wasm_opt_path = find_wasm_opt()?;

    if let Some(parent) = out_wasm.parent() {
        if !parent.as_os_str().is_empty() {
            let _ = std::fs::create_dir_all(parent);
        }
    }

    let t_total = Instant::now();
    let obj_paths: Vec<PathBuf> = c_files.iter().map(|c| c.with_extension("o")).collect();
    let include_arg = split_dir.to_string_lossy().to_string();

    // 1. Parallel clang compile across available CPU cores.
    let t_clang = Instant::now();
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(c_files.len().max(1));
    let next_idx = AtomicUsize::new(0);
    let first_err: Mutex<Option<String>> = Mutex::new(None);
    let eff_clang_flags = filter_clang_flags(CLANG_SPLIT_FLAGS, no_tail_call);

    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                if first_err.lock().unwrap().is_some() {
                    break;
                }
                let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                if idx >= c_files.len() {
                    break;
                }
                let c_str = c_files[idx].to_string_lossy().to_string();
                let o_str = obj_paths[idx].to_string_lossy().to_string();
                let mut args: Vec<&str> = Vec::with_capacity(eff_clang_flags.len() + 6);
                args.extend_from_slice(&eff_clang_flags);
                args.extend_from_slice(&["-I", &include_arg, "-c", &c_str, "-o", &o_str]);
                if let Err(e) = run_cmd(&clang_path, &args) {
                    let mut guard = first_err.lock().unwrap();
                    if guard.is_none() {
                        *guard = Some(format!("failed compiling {}: {}", c_str, e));
                    }
                    break;
                }
            });
        }
    });
    if let Some(err) = first_err.into_inner().unwrap() {
        if !keep_intermediates {
            for o in &obj_paths {
                let _ = std::fs::remove_file(o);
            }
        }
        return Err(err);
    }
    let clang_ms = t_clang.elapsed().as_secs_f64() * 1000.0;

    // 2. Link all .o files using a response file to avoid argv length limits.
    let rsp_path = split_dir.join("objs.rsp");
    let mut rsp_body = String::with_capacity(obj_paths.len() * 64);
    for o in &obj_paths {
        rsp_body.push('"');
        rsp_body.push_str(&o.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\""));
        rsp_body.push_str("\"\n");
    }
    std::fs::write(&rsp_path, &rsp_body)
        .map_err(|e| format!("failed to write {}: {}", rsp_path.display(), e))?;

    let stem = out_wasm.with_extension("");
    let linked_wasm = stem.with_extension("linked.wasm");
    let linked_w_str = linked_wasm.to_string_lossy().to_string();
    let rsp_arg = format!("@{}", rsp_path.to_string_lossy());

    let t_link = Instant::now();
    let mut ld_args: Vec<&str> = Vec::with_capacity(WASM_LD_SPLIT_FLAGS.len() + 3);
    ld_args.extend_from_slice(WASM_LD_SPLIT_FLAGS);
    ld_args.extend_from_slice(&[&rsp_arg, "-o", &linked_w_str]);
    let ld_res = run_cmd(&wasm_ld_path, &ld_args);
    let link_ms = t_link.elapsed().as_secs_f64() * 1000.0;
    if let Err(e) = ld_res {
        if !keep_intermediates {
            for o in &obj_paths {
                let _ = std::fs::remove_file(o);
            }
            let _ = std::fs::remove_file(&rsp_path);
            let _ = std::fs::remove_file(&linked_wasm);
        }
        return Err(e);
    }
    let lto_wasm_bytes = std::fs::metadata(&linked_wasm).map(|m| m.len()).unwrap_or(0);

    // 3. Optimize with wasm-opt -O2.
    let out_str = out_wasm.to_string_lossy().to_string();
    let t_opt = Instant::now();
    let eff_opt_flags = filter_wasm_opt_flags(WASM_OPT_SPLIT_FLAGS, no_tail_call);
    let mut opt_args: Vec<&str> = Vec::with_capacity(eff_opt_flags.len() + 3);
    opt_args.extend_from_slice(&eff_opt_flags);
    opt_args.extend_from_slice(&[&linked_w_str, "-o", &out_str]);
    let opt_res = run_cmd(&wasm_opt_path, &opt_args);
    let opt_ms = t_opt.elapsed().as_secs_f64() * 1000.0;
    if !keep_intermediates {
        for o in &obj_paths {
            let _ = std::fs::remove_file(o);
        }
        let _ = std::fs::remove_file(&rsp_path);
        let _ = std::fs::remove_file(&linked_wasm);
    }
    opt_res?;
    let opt_wasm_bytes = std::fs::metadata(out_wasm).map(|m| m.len()).unwrap_or(0);
    let total_ms = t_total.elapsed().as_secs_f64() * 1000.0;

    Ok(CompileReport {
        clang_path,
        wasm_ld_path,
        wasm_opt_path,
        raw_wasm_bytes: 0,
        lto_wasm_bytes,
        opt_wasm_bytes,
        clang_ms,
        link_ms,
        opt_ms,
        total_ms,
    })
}
