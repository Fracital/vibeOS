use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process;
use vibe_exe2c::cfg::{cfg64_to_cfg32, discover_cfg_64, seed_from_ida_json, CfgOptions64};
use vibe_exe2c::compile::{
    compile_c_to_wasm_with_options, compile_split_c_to_wasm_with_options, CLANG_FLAGS,
    CLANG_SPLIT_FLAGS, WASM_LD_FLAGS, WASM_LD_SPLIT_FLAGS, WASM_OPT_FLAGS, WASM_OPT_SPLIT_FLAGS,
};
use vibe_exe2c::lift::{
    lift_program_to_c, lift_program_to_c_64, lift_program_to_c_64_split, lift_program_to_c_split,
};
use vibe_exe2c::pe_loader::LoadedPe;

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
           --exports                 Seed all executable PE export VAs into CFG discovery\n\
           --max-funcs <N>           Max lifted functions (default: 256)\n\
           --max-insns <N>           Max decoded instructions (default: 100000)\n\
           --unlimited               Remove default func/insn/block CFG limits\n\
           --ida-json <path>         Optional IDA oracle JSON path (functions/hot_pcs/jump_tables)\n\
           --split-funcs <N>         Split lifted C99 into N-func translation units + parallel clang\n\
           --no-compile              Only emit C99 (skip clang/wasm-ld/wasm-opt)\n\
           --no-baseline             Skip redundant -O0 raw.o/raw.wasm baseline compile\n\
           --no-tail-call            Disable WASM tail-call proposal flags for wabt compatibility\n\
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
    let mut seed_exports = false;
    let mut max_funcs: usize = 256;
    let mut max_insns: usize = 100_000;
    let mut unlimited = false;
    let mut ida_json: Option<PathBuf> = None;
    let mut split_funcs: Option<usize> = None;
    let mut no_compile = false;
    let mut no_baseline = false;
    let mut no_tail_call = false;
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
            "--exports" => seed_exports = true,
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
            "--unlimited" => unlimited = true,
            "--ida-json" => {
                i += 1;
                if i >= args.len() {
                    eprintln!("error: missing value for --ida-json");
                    process::exit(1);
                }
                ida_json = Some(PathBuf::from(&args[i]));
            }
            "--split-funcs" => {
                i += 1;
                if i >= args.len() {
                    eprintln!("error: missing value for --split-funcs");
                    process::exit(1);
                }
                let n: usize = args[i].parse().unwrap_or_else(|e| {
                    eprintln!("error: invalid --split-funcs: {}", e);
                    process::exit(1);
                });
                if n == 0 {
                    eprintln!("error: --split-funcs must be >= 1");
                    process::exit(1);
                }
                split_funcs = Some(n);
            }
            "--no-compile" => no_compile = true,
            "--no-baseline" => no_baseline = true,
            "--no-tail-call" => no_tail_call = true,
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
    let pe64 = LoadedPe::from_file(&input_path).unwrap_or_else(|e| {
        eprintln!("error: {}", e);
        process::exit(1);
    });
    let load_ms = t_load.elapsed().as_secs_f64() * 1000.0;

    let mut opts = CfgOptions64 {
        entry_va: entry_va as u64,
        hot_pcs: hot_pcs.iter().map(|&pc| pc as u64).collect(),
        jump_tables: BTreeMap::new(),
        max_funcs: if unlimited { usize::MAX } else { max_funcs },
        max_insns: if unlimited { usize::MAX } else { max_insns },
        max_blocks_per_func: if unlimited { usize::MAX } else { 1024 },
    };

    let mut exports_seeded = 0usize;
    if seed_exports {
        let export_vas = pe64.exec_export_vas();
        exports_seeded = export_vas.len();
        opts.hot_pcs.extend(export_vas);
    }

    let mut ida_seeds_count = 0usize;
    if let Some(ref ida_path) = ida_json {
        let raw = std::fs::read_to_string(ida_path).unwrap_or_else(|e| {
            eprintln!("error: failed to read --ida-json {}: {}", ida_path.display(), e);
            process::exit(1);
        });
        let seeds = seed_from_ida_json(&raw).unwrap_or_else(|e| {
            eprintln!("error: failed to parse --ida-json {}: {}", ida_path.display(), e);
            process::exit(1);
        });
        ida_seeds_count = seeds.entry_points.len() + seeds.jump_tables.len();
        opts.apply_ida_seeds(&seeds);
    }

    let total_exports = pe64.exports.len();

    let t_cfg = std::time::Instant::now();
    let cfg64 = discover_cfg_64(&pe64, &opts);
    let cfg_ms = t_cfg.elapsed().as_secs_f64() * 1000.0;

    let machine = pe64.machine;
    let mut split_compile_inputs: Option<(PathBuf, Vec<PathBuf>)> = None;
    let mut manifest = if machine == 0x8664 {
        let t_lift = std::time::Instant::now();
        let (c_bytes, c_lines, lifted_insns, fallback_insns, fallback_mnemonics, c_display) =
            if let Some(n) = split_funcs {
                let split = lift_program_to_c_64_split(&pe64, &cfg64, n);
                let split_dir = c_path.with_extension("split");
                std::fs::create_dir_all(&split_dir).unwrap_or_else(|e| {
                    eprintln!("error: failed to create {}: {}", split_dir.display(), e);
                    process::exit(1);
                });
                let hdr_path = split_dir.join("common.h");
                std::fs::write(&hdr_path, &split.header).unwrap_or_else(|e| {
                    eprintln!("error: failed to write {}: {}", hdr_path.display(), e);
                    process::exit(1);
                });
                let mut total_bytes = split.header.len();
                let mut c_files = Vec::with_capacity(split.chunks.len() + 1);
                for (name, src) in &split.chunks {
                    let p = split_dir.join(name);
                    std::fs::write(&p, src).unwrap_or_else(|e| {
                        eprintln!("error: failed to write {}: {}", p.display(), e);
                        process::exit(1);
                    });
                    total_bytes += src.len();
                    c_files.push(p);
                }
                let disp_path = split_dir.join("dispatch.c");
                std::fs::write(&disp_path, &split.dispatch_c).unwrap_or_else(|e| {
                    eprintln!("error: failed to write {}: {}", disp_path.display(), e);
                    process::exit(1);
                });
                total_bytes += split.dispatch_c.len();
                c_files.push(disp_path);
                let display = format!("{} ({} TUs)", split_dir.display(), c_files.len());
                split_compile_inputs = Some((split_dir, c_files));
                (
                    total_bytes,
                    split.stats.c_lines,
                    split.stats.lifted_insns,
                    split.stats.fallback_insns,
                    split.stats.fallback_mnemonics,
                    display,
                )
            } else {
                let lifted = lift_program_to_c_64(&pe64, &cfg64);
                if let Some(parent) = c_path.parent() {
                    if !parent.as_os_str().is_empty() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                }
                std::fs::write(&c_path, &lifted.c_source).unwrap_or_else(|e| {
                    eprintln!("error: failed to write {}: {}", c_path.display(), e);
                    process::exit(1);
                });
                (
                    lifted.c_source.len(),
                    lifted.stats.c_lines,
                    lifted.stats.lifted_insns,
                    lifted.stats.fallback_insns,
                    lifted.stats.fallback_mnemonics,
                    c_path.display().to_string(),
                )
            };
        let lift_ms = t_lift.elapsed().as_secs_f64() * 1000.0;

        println!(
            "vibe-exe2c: {} (machine=0x{:04X}, image_base=0x{:016X}, entry_va=0x{:016X}, total_iat={})",
            pe64.path,
            pe64.machine,
            pe64.image_base,
            cfg64.entry_va,
            pe64.thunks.len()
        );
        println!(
            "  cfg: funcs={} blocks={} insns={} lifted_insns={} fallbacks={} used_thunks={} truncated={}",
            cfg64.functions.len(),
            cfg64.total_blocks,
            cfg64.total_insns,
            lifted_insns,
            fallback_insns,
            cfg64.used_thunks.len(),
            cfg64.truncated_by_limit
        );
        println!(
            "  c99: {} ({} bytes, {} lines) load={:.1}ms cfg={:.1}ms lift={:.1}ms",
            c_display,
            c_bytes,
            c_lines,
            load_ms,
            cfg_ms,
            lift_ms
        );

        let manifest = serde_json::json!({
            "input": pe64.path,
            "machine": format!("0x{:04X}", machine),
            "is_64bit": true,
            "image_base": format!("0x{:016X}", pe64.image_base),
            "entry_va": format!("0x{:016X}", cfg64.entry_va),
            "total_iat_entries": pe64.thunks.len(),
            "total_exports": total_exports,
            "exports_seeded": exports_seeded,
            "ida_seeds": ida_seeds_count,
            "lifted_funcs": cfg64.functions.keys().map(|v| format!("0x{:016X}", v)).collect::<Vec<_>>(),
            "blocks": cfg64.total_blocks,
            "insns": cfg64.total_insns,
            "lifted_insns": lifted_insns,
            "fallback_insns": fallback_insns,
            "fallback_mnemonics": fallback_mnemonics,
            "truncated_by_limit": cfg64.truncated_by_limit,
            "unlimited": unlimited,
            "split_funcs": split_funcs,
            "tu_count": split_compile_inputs.as_ref().map(|(_, v)| v.len()).unwrap_or(1),
            "ida_json": ida_json.as_ref().map(|p| p.display().to_string()),
            "c_path": c_display,
            "c_bytes": c_bytes,
            "c_lines": c_lines,
            "thunks": cfg64.used_thunks.values().map(|t| serde_json::json!({
                "thunk_id": t.thunk_id,
                "iat_va": format!("0x{:016X}", t.iat_va),
                "dll": t.dll,
                "name": t.name,
                "delay_load": t.delay_load,
            })).collect::<Vec<_>>(),
        });
        manifest
    } else {
        let pe = pe64.try_to_pe32().unwrap_or_else(|e| {
            eprintln!(
                "error: {} (CFG discovery completed: funcs={} blocks={} insns={})",
                e,
                cfg64.functions.len(),
                cfg64.total_blocks,
                cfg64.total_insns
            );
            process::exit(1);
        });
        let cfg = cfg64_to_cfg32(cfg64);

        let t_lift = std::time::Instant::now();
        let (c_bytes, c_lines, lifted_insns, fallback_insns, fallback_mnemonics, c_display) =
            if let Some(n) = split_funcs {
                let split = lift_program_to_c_split(&pe, &cfg, n);
                let split_dir = c_path.with_extension("split");
                std::fs::create_dir_all(&split_dir).unwrap_or_else(|e| {
                    eprintln!("error: failed to create {}: {}", split_dir.display(), e);
                    process::exit(1);
                });
                let hdr_path = split_dir.join("common.h");
                std::fs::write(&hdr_path, &split.header).unwrap_or_else(|e| {
                    eprintln!("error: failed to write {}: {}", hdr_path.display(), e);
                    process::exit(1);
                });
                let mut total_bytes = split.header.len();
                let mut c_files = Vec::with_capacity(split.chunks.len() + 1);
                for (name, src) in &split.chunks {
                    let p = split_dir.join(name);
                    std::fs::write(&p, src).unwrap_or_else(|e| {
                        eprintln!("error: failed to write {}: {}", p.display(), e);
                        process::exit(1);
                    });
                    total_bytes += src.len();
                    c_files.push(p);
                }
                let disp_path = split_dir.join("dispatch.c");
                std::fs::write(&disp_path, &split.dispatch_c).unwrap_or_else(|e| {
                    eprintln!("error: failed to write {}: {}", disp_path.display(), e);
                    process::exit(1);
                });
                total_bytes += split.dispatch_c.len();
                c_files.push(disp_path);
                let display = format!("{} ({} TUs)", split_dir.display(), c_files.len());
                split_compile_inputs = Some((split_dir, c_files));
                (
                    total_bytes,
                    split.stats.c_lines,
                    split.stats.lifted_insns,
                    split.stats.fallback_insns,
                    split.stats.fallback_mnemonics,
                    display,
                )
            } else {
                let lifted = lift_program_to_c(&pe, &cfg);
                if let Some(parent) = c_path.parent() {
                    if !parent.as_os_str().is_empty() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                }
                std::fs::write(&c_path, &lifted.c_source).unwrap_or_else(|e| {
                    eprintln!("error: failed to write {}: {}", c_path.display(), e);
                    process::exit(1);
                });
                (
                    lifted.c_source.len(),
                    lifted.stats.c_lines,
                    lifted.stats.lifted_insns,
                    lifted.stats.fallback_insns,
                    lifted.stats.fallback_mnemonics,
                    c_path.display().to_string(),
                )
            };
        let lift_ms = t_lift.elapsed().as_secs_f64() * 1000.0;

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
            lifted_insns,
            fallback_insns,
            cfg.used_thunks.len(),
            cfg.truncated_by_limit
        );
        println!(
            "  c99: {} ({} bytes, {} lines) load={:.1}ms cfg={:.1}ms lift={:.1}ms",
            c_display,
            c_bytes,
            c_lines,
            load_ms,
            cfg_ms,
            lift_ms
        );

        let manifest = serde_json::json!({
            "input": pe.path,
            "machine": format!("0x{:04X}", machine),
            "is_64bit": false,
            "image_base": format!("0x{:08X}", pe.image_base),
            "entry_va": format!("0x{:08X}", cfg.entry_va),
            "total_iat_entries": pe.thunks.len(),
            "total_exports": total_exports,
            "exports_seeded": exports_seeded,
            "ida_seeds": ida_seeds_count,
            "lifted_funcs": cfg.functions.keys().map(|v| format!("0x{:08X}", v)).collect::<Vec<_>>(),
            "blocks": cfg.total_blocks,
            "insns": cfg.total_insns,
            "lifted_insns": lifted_insns,
            "fallback_insns": fallback_insns,
            "fallback_mnemonics": fallback_mnemonics,
            "truncated_by_limit": cfg.truncated_by_limit,
            "unlimited": unlimited,
            "split_funcs": split_funcs,
            "tu_count": split_compile_inputs.as_ref().map(|(_, v)| v.len()).unwrap_or(1),
            "ida_json": ida_json.as_ref().map(|p| p.display().to_string()),
            "c_path": c_display,
            "c_bytes": c_bytes,
            "c_lines": c_lines,
            "thunks": cfg.used_thunks.values().map(|t| serde_json::json!({
                "thunk_id": t.thunk_id,
                "iat_va": format!("0x{:08X}", t.iat_va),
                "dll": t.dll,
                "name": t.name,
                "delay_load": t.delay_load,
            })).collect::<Vec<_>>(),
        });
        manifest
    };

    if !no_compile {
        let compile_res = if let Some((ref split_dir, ref c_files)) = split_compile_inputs {
            compile_split_c_to_wasm_with_options(
                split_dir,
                c_files,
                &wasm_path,
                keep_intermediates,
                no_tail_call,
            )
        } else {
            compile_c_to_wasm_with_options(
                &c_path,
                &wasm_path,
                keep_intermediates,
                no_baseline,
                no_tail_call,
            )
        };
        let (c_flags, ld_flags, opt_flags) = if split_compile_inputs.is_some() {
            (CLANG_SPLIT_FLAGS, WASM_LD_SPLIT_FLAGS, WASM_OPT_SPLIT_FLAGS)
        } else {
            (CLANG_FLAGS, WASM_LD_FLAGS, WASM_OPT_FLAGS)
        };
        match compile_res {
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
                    "no_baseline": no_baseline,
                    "no_tail_call": no_tail_call,
                    "split_funcs": split_funcs,
                    "clang": rep.clang_path,
                    "clang_flags": c_flags,
                    "wasm_ld": rep.wasm_ld_path,
                    "wasm_ld_flags": ld_flags,
                    "wasm_opt": rep.wasm_opt_path,
                    "wasm_opt_flags": opt_flags,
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
