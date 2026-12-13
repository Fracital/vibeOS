// CLI entry point for vibe-ntvdm, supporting ntvdm flags:
// -b, -c, -C[:rows], -d, -e:k=v, -f, -h, -i, -l, -m, -p, -r:root, -s:Hz, -t, -u, -x, -v, -?

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    use std::path::PathBuf;
    use std::time::Instant;
    use vibe_ntvdm::bios::StdioConsole;
    use vibe_ntvdm::vfs::HostVfs;
    use vibe_ntvdm::Machine;

    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut boot_sector = false;
    let mut force_console = false;
    let mut rows: u8 = 25;
    let mut fill_mem = false;
    let mut load_high = false;
    let mut trace_insns = false;
    let mut trace_syscalls = false;
    let mut print_vram = false;
    let mut show_perf = false;
    let mut virtual_clock = false;
    let mut clock_hz: Option<u64> = None;
    let mut force_upper = false;
    let mut force_lower = false;
    let mut root_dir: Option<PathBuf> = None;
    let mut extra_env: Vec<String> = Vec::new();
    let mut app_path: Option<String> = None;
    let mut app_args: Vec<String> = Vec::new();

    for arg in &args {
        if app_path.is_none() && arg.starts_with('-') && arg.len() >= 2 {
            let mut chars = arg.chars().skip(1);
            let flag = chars.next().unwrap();
            let rest: String = chars.collect();
            match flag {
                'b' | 'B' => boot_sector = true,
                'c' => force_console = true,
                'C' => {
                    force_console = true;
                    if let Some(r) = rest.strip_prefix(':') {
                        if let Ok(n) = r.parse::<u8>() {
                            if (25..=50).contains(&n) {
                                rows = n;
                            }
                        }
                    }
                }
                'd' | 'D' => {}
                'e' | 'E' => {
                    if let Some(v) = rest.strip_prefix(':') {
                        for kv in v.split(';') {
                            if !kv.is_empty() {
                                extra_env.push(kv.to_string());
                            }
                        }
                    } else {
                        eprintln!("vibe-ntvdm: colon required after -e");
                        std::process::exit(1);
                    }
                }
                'f' | 'F' => fill_mem = true,
                'h' | 'H' => load_high = true,
                'i' | 'I' => trace_insns = true,
                'l' | 'L' => force_lower = true,
                'm' | 'M' => print_vram = true,
                'p' | 'P' => show_perf = true,
                'r' | 'R' => {
                    if let Some(p) = rest.strip_prefix(':') {
                        root_dir = Some(PathBuf::from(p));
                    } else {
                        eprintln!("vibe-ntvdm: colon required after -r");
                        std::process::exit(1);
                    }
                }
                's' | 'S' => {
                    if let Some(hz) = rest.strip_prefix(':') {
                        clock_hz = hz.parse::<u64>().ok();
                    } else {
                        eprintln!("vibe-ntvdm: colon required after -s");
                        std::process::exit(1);
                    }
                }
                't' | 'T' => trace_syscalls = true,
                'u' | 'U' => force_upper = true,
                'x' | 'X' => virtual_clock = true,
                'v' | 'V' => {
                    println!("vibe-ntvdm 0.1.0 (8086/186/286 MS-DOS 6.22 + XMS 3.0 + EMS 4.0)");
                    return;
                }
                '?' => {
                    print_usage();
                    return;
                }
                _ => {
                    eprintln!("vibe-ntvdm: unknown flag -{flag}");
                    print_usage();
                    std::process::exit(1);
                }
            }
        } else if app_path.is_none() {
            app_path = Some(arg.clone());
        } else {
            app_args.push(arg.clone());
        }
    }

    let Some(app) = app_path else {
        print_usage();
        std::process::exit(1);
    };

    let binary = match std::fs::read(&app) {
        Ok(b) => b,
        Err(e) => {
            eprintln!("vibe-ntvdm: cannot open {app}: {e}");
            std::process::exit(1);
        }
    };

    let root = root_dir.unwrap_or_else(|| {
        std::path::Path::new(&app)
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
    });

    let mut vfs = HostVfs::new(root);
    vfs.set_case_mode(force_upper, force_lower);

    let mut vm = Machine::new(vfs, StdioConsole::default());
    vm.dos.load_high = load_high;
    vm.dos.fill_memory_blocks = fill_mem;
    vm.dos.env_vars.extend(extra_env);
    vm.bios.rows = rows;
    vm.bios.use_direct_vram_console = force_console;
    vm.cpu.trace_enabled = trace_insns;
    vm.trace_syscalls = trace_syscalls;
    vm.trace_to_stderr = true;
    vm.speed_hz = clock_hz;
    if virtual_clock {
        vm.bios.virtual_clock_hz = Some(clock_hz.unwrap_or(4_770_000));
    }
    vm.reinit_memory();

    let cmd_tail = if app_args.is_empty() {
        String::new()
    } else {
        format!(" {}", app_args.join(" "))
    };

    if boot_sector {
        vm.load_boot_sector(&binary);
    } else if let Err(e) = vm.load_program(&binary, &format!("C:\\{}", app), &cmd_tail) {
        eprintln!("vibe-ntvdm: load failed: {e}");
        std::process::exit(1);
    }

    let t0 = Instant::now();
    let exit_code = vm.run_until_exit(u64::MAX);
    let dt = t0.elapsed().as_secs_f64();

    if print_vram {
        print!("{}", vm.bios.dump_vram_text(&vm.cpu));
    }
    if show_perf {
        let mips = if dt > 0.0 {
            (vm.cpu.instructions as f64) / dt / 1_000_000.0
        } else {
            0.0
        };
        eprintln!(
            "vibe-ntvdm: {} instructions, {} cycles in {:.4}s ({:.2} MIPS), exit={}",
            vm.cpu.instructions, vm.cpu.cycles, dt, mips, exit_code
        );
    }
    std::process::exit(exit_code as i32);
}

#[cfg(not(target_arch = "wasm32"))]
fn print_usage() {
    println!(
        "Usage: vibe-ntvdm [options] <program.com|program.exe> [args...]\n\
         Options:\n\
         \x20 -b          Load 512-byte boot sector at 0000:7C00\n\
         \x20 -c          Force direct console mode\n\
         \x20 -C[:rows]   Force 80x25/43/50 console mode\n\
         \x20 -d          Do not clear display on exit\n\
         \x20 -e:K=V;...  Add environment variables\n\
         \x20 -f          Fill DOS memory blocks\n\
         \x20 -h          Load above 64 KiB (EXEPACK workaround)\n\
         \x20 -i          Trace executed instructions\n\
         \x20 -l / -u     Force created filenames lowercase / uppercase\n\
         \x20 -m          Dump text video memory on exit\n\
         \x20 -p          Show performance (instructions, cycles, MIPS)\n\
         \x20 -r:dir      Set virtual C:\\ root directory\n\
         \x20 -s:Hz       Set target CPU clock rate\n\
         \x20 -t          Trace DOS/BIOS interrupt calls\n\
         \x20 -x          Use emulated cycle-accurate virtual clock\n\
         \x20 -v          Show version\n\
         \x20 -?          Show this help"
    );
}

#[cfg(target_arch = "wasm32")]
fn main() {}
