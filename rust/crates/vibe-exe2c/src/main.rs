use std::path::{Path, PathBuf};
use std::process;
use vibe_exe2c::cfg::{discover_cfg, CfgOptions};
use vibe_exe2c::compile::{compile_c_to_wasm, CLANG_FLAGS, WASM_LD_FLAGS, WASM_OPT_FLAGS};
use vibe_exe2c::lift::lift_program_to_c;
use vibe_exe2c::pe_loader::LoadedPe32;

fn parse_hex_u32(s: &str) -> Result<u32, String> {
    let trimmed = s.trim();
    let hex = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
        .unwrap_or(trimmed);
    u32::from_str_radix(hex, 16).map_err(|e| format!("invalid hex u32 '{}': {}", s, e))
}

fn usage() {
    eprintln!(
        "Usage: vibe-exe2c <input.exe> [options]\n\
         \n\
         Options:\n\
           --out-c <path>            Output C99 file (default: <stem>.c)\n\
           --out-wasm <path>         Output optimized .wasm file\n\
           --out-manifest <path>     Output JSON manifest (IAT thunks, lifted funcs, stats)\n\
           --entry <hex>             Seed entry VA (default: PE AddressOfEntryPoint + ImageBase)\n\
           --hot-pcs <hex,hex,...>   Comma-separated additional hot PC seed VAs\n\
           --max-funcs <N>           Max lifted functions (default: 256)\n\
           --max-insns <N>           Max decoded instructions (default: 100000)\n\
           --no-compile              Only emit C99 (skip clang/wasm-ld/wasm-opt)\n\
           --keep-intermediates      Keep .raw.o/.raw.wasm/.lto.o/.lto.wasm files"
    );
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 2 {
        usage();
        process::exit(1);
    }

    let mut input: Option<String> = None;
    let mut out_c: Option<PathBuf> = None;
    let mut out_wasm: Option<PathBuf> = None;
    let mut out_manifest: Option<PathBuf> = None;
    let mut entry_va: u32 = 0;
    let mut hot_pcs: Vec<u32> = Vec::new();
    let mut max_funcs: usize = 256;
    let mut max_insns: usize = 100_000;
    let mut no_compile = false;
    let mut keep_intermediates = false;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => {
                usage();
                return;
            }
            "--out-c" => {
                i += 1;
                out_c = Some(PathBuf::from(&args[i]));
            }
            "--out-wasm" => {
                i += 1;
                out_wasm = Some(PathBuf::from(&args[i]));
            }
            "--out-manifest" => {
                i += 1;
                out_manifest = Some(PathBuf::from(&args[i]));
            }
            "--entry" => {
                i += 1;
                entry_va = parse_hex_u32(&args[i]).unwrap_or_else(|e| {
                    eprintln!("error: {}", e);
                    process::exit(1);
                });
            }
            "--hot-pcs" => {
                i += 1;
                for part in args[i].split(',') {
                    if !part.trim().is_empty() {
                        hot_pcs.push(parse_hex_u32(part).unwrap_or_else(|e| {
                            eprintln!("error: {}", e);
                            process::exit(1);
                        }));
                    }
                }
            }
            "--max-funcs" => {
                i += 1;
                max_funcs = args[i].parse().unwrap_or_else(|e| {
                    eprintln!("error: invalid --max-funcs: {}", e);
                    process::exit(1);
                });
            }
            "--max-insns" => {
                i += 1;
                max_insns = args[i].parse().unwrap_or_else(|e| {
                    eprintln!("error: invalid --max-insns: {}", e);
                    process::exit(1);
                });
            }
            "--no-compile" => no_compile = true,
            "--keep-intermediates" => keep_intermediates = true,
            other => {
                if other.starts_with('-') {
                    eprintln!("error: unknown option {}", other);
                    usage();
                    process::exit(1);
                }
                if input.is_none() {
                    input = Some(other.to_string());
                } else {
                    eprintln!("error: unexpected positional arg {}", other);
                    process::exit(1);
                }
            }
        }
        i += 1;
    }

    let Some(input_path) = input else {
        eprintln!("error: missing <input.exe>");
        usage();
        process::exit(1);
    };

    let stem = Path::new(&input_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("out");
    let c_path = out_c.unwrap_or_else(|| PathBuf::from(format!("{}.c", stem)));
    let wasm_path = out_wasm.unwrap_or_else(|| c_path.with_extension("wasm"));

    let t_load = std::time::Instant::now();
    let pe = LoadedPe32::from_file(&input_path).unwrap_or_else(|e| {
        eprintln!("error: {}", e);
        process::exit(1);
    });
    let load_ms = t_load.elapsed().as_secs_f64() * 1000.0;

    let opts = CfgOptions {
        entry_va,
        hot_pcs,
        max_funcs,
        max_insns,
        max_blocks_per_func: 1024,
    };

    let t_cfg = std::time::Instant::now();
    let cfg = discover_cfg(&pe, &opts);
    let cfg_ms = t_cfg.elapsed().as_secs_f64() * 1000.0;

    let t_lift = std::time::Instant::now();
    let lifted = lift_program_to_c(&pe, &cfg);
    let lift_ms = t_lift.elapsed().as_secs_f64() * 1000.0;

    if let Some(parent) = c_path.parent() {
        if !parent.as_os_str().is_empty() {
            let _ = std::fs::create_dir_all(parent);
        }
    }
    std::fs::write(&c_path, &lifted.c_source).unwrap_or_else(|e| {
        eprintln!("error: failed to write {}: {}", c_path.display(), e);
        process::exit(1);
    });

    println!(
        "vibe-exe2c: {} (image_base=0x{:08X}, entry_va=0x{:08X}, total_iat={})",
        pe.path,
        pe.image_base,
        cfg.entry_va,
        pe.thunks.len()
    );
    println!(
        "  cfg: funcs={} blocks={} insns={} lifted_insns={} fallbacks={} used_thunks={} truncated={}",
        cfg.functions.len(),
        cfg.total_blocks,
        cfg.total_insns,
        lifted.stats.lifted_insns,
        lifted.stats.fallback_insns,
        cfg.used_thunks.len(),
        cfg.truncated_by_limit
    );
    println!(
        "  c99: {} ({} bytes, {} lines) load={:.1}ms cfg={:.1}ms lift={:.1}ms",
        c_path.display(),
        lifted.c_source.len(),
        lifted.stats.c_lines,
        load_ms,
        cfg_ms,
        lift_ms
    );

    let mut manifest = serde_json::json!({
        "input": pe.path,
        "image_base": format!("0x{:08X}", pe.image_base),
        "entry_va": format!("0x{:08X}", cfg.entry_va),
        "total_iat_entries": pe.thunks.len(),
        "lifted_funcs": cfg.functions.keys().map(|v| format!("0x{:08X}", v)).collect::<Vec<_>>(),
        "blocks": cfg.total_blocks,
        "insns": cfg.total_insns,
        "lifted_insns": lifted.stats.lifted_insns,
        "fallback_insns": lifted.stats.fallback_insns,
        "truncated_by_limit": cfg.truncated_by_limit,
        "c_path": c_path.display().to_string(),
        "c_bytes": lifted.c_source.len(),
        "c_lines": lifted.stats.c_lines,
        "thunks": cfg.used_thunks.values().map(|t| serde_json::json!({
            "thunk_id": t.thunk_id,
            "iat_va": format!("0x{:08X}", t.iat_va),
            "dll": t.dll,
            "name": t.name,
            "delay_load": t.delay_load,
        })).collect::<Vec<_>>(),
    });

    if !no_compile {
        match compile_c_to_wasm(&c_path, &wasm_path, keep_intermediates) {
            Ok(rep) => {
                println!(
                    "  wasm: {} raw={}B lto={}B opt={}B clang={:.1}ms ld={:.1}ms opt={:.1}ms total={:.1}ms",
                    wasm_path.display(),
                    rep.raw_wasm_bytes,
                    rep.lto_wasm_bytes,
                    rep.opt_wasm_bytes,
                    rep.clang_ms,
                    rep.link_ms,
                    rep.opt_ms,
                    rep.total_ms
                );
                manifest["compile"] = serde_json::json!({
                    "wasm_path": wasm_path.display().to_string(),
                    "clang": rep.clang_path,
                    "clang_flags": CLANG_FLAGS,
                    "wasm_ld": rep.wasm_ld_path,
                    "wasm_ld_flags": WASM_LD_FLAGS,
                    "wasm_opt": rep.wasm_opt_path,
                    "wasm_opt_flags": WASM_OPT_FLAGS,
                    "raw_wasm_bytes": rep.raw_wasm_bytes,
                    "lto_wasm_bytes": rep.lto_wasm_bytes,
                    "opt_wasm_bytes": rep.opt_wasm_bytes,
                    "clang_ms": rep.clang_ms,
                    "link_ms": rep.link_ms,
                    "opt_ms": rep.opt_ms,
                    "total_ms": rep.total_ms,
                });
            }
            Err(e) => {
                eprintln!("error: compile failed: {}", e);
                process::exit(1);
            }
        }
    }

    if let Some(mp) = out_manifest {
        if let Some(parent) = mp.parent() {
            if !parent.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(parent);
            }
        }
        std::fs::write(&mp, serde_json::to_string_pretty(&manifest).unwrap()).unwrap_or_else(|e| {
            eprintln!("error: failed to write manifest {}: {}", mp.display(), e);
            process::exit(1);
        });
    }
}
