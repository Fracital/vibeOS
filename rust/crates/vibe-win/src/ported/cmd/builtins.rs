//! Built-in command implementations for NT 5.1 `cmd.exe`.
//!
//! Ported 1:1 from `NT/base/cmd/dir.c`, `display.c`, `cenv.c`, `cbatch.c`,
//! `cfile.c`, `del.c`, `cinfo.c`, `cother.c`, `cclock.c`, and `cpath.c`.

use super::dispatch::{cmd_table, dispatch, sys_cmd_table};
use super::parser::{
    strip_quotes, CmpOp, IfCond, Node, CMDEXTVERSION, FOR_LOOP, FOR_MATCH_DIRONLY,
    FOR_MATCH_PARSE, FOR_MATCH_RECURSE,
};
use super::{
    format_thousands, wildcard_match, CmdFs, CmdShell, DirEntry, FILE_ATTRIBUTE_ARCHIVE,
    FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_READONLY,
    FILE_ATTRIBUTE_SYSTEM,
};

// ============================================================================
// DIR (dir.c / display.c)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SortKey {
    Name,
    Ext,
    Date,
    Size,
    DirsFirst,
}

#[derive(Debug, Clone, Copy)]
struct SortSpec {
    key: SortKey,
    descending: bool,
}

struct DirOpts {
    wide: bool,
    bare: bool,
    recurse: bool,
    lowercase: bool,
    thousands: bool,
    /// Mask of attribute bits that are constrained.
    attr_mask: u32,
    /// Required values for bits in `attr_mask`.
    attr_val: u32,
    sort_specs: Vec<SortSpec>,
    patterns: Vec<String>,
}

impl Default for DirOpts {
    fn default() -> Self {
        // Default: hide hidden & system files (dir.c:Dir).
        Self {
            wide: false,
            bare: false,
            recurse: false,
            lowercase: false,
            thousands: true,
            attr_mask: FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM,
            attr_val: 0,
            sort_specs: Vec::new(),
            patterns: Vec::new(),
        }
    }
}

fn parse_dir_args(raw: &str, opts: &mut DirOpts) -> Result<(), String> {
    let tokens = split_cmd_tokens(raw);
    for tok in tokens {
        if let Some(sw) = tok.strip_prefix('/') {
            let (neg, body) = if let Some(rest) = sw.strip_prefix('-') {
                (true, rest)
            } else {
                (false, sw)
            };
            let mut chars = body.chars();
            let Some(first) = chars.next() else {
                return Err(format!("Invalid switch - \"{sw}\"."));
            };
            let rest: String = chars.collect();
            let rest_clean = rest.strip_prefix(':').unwrap_or(&rest);
            match first.to_ascii_uppercase() {
                'W' => opts.wide = !neg,
                'B' => opts.bare = !neg,
                'S' => opts.recurse = !neg,
                'L' => opts.lowercase = !neg,
                'C' => opts.thousands = !neg,
                'N' | 'P' | '4' | 'D' | 'Q' | 'X' => {}
                'A' => {
                    if neg {
                        opts.attr_mask = FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM;
                        opts.attr_val = 0;
                    } else {
                        opts.attr_mask = 0;
                        opts.attr_val = 0;
                        let mut invert = false;
                        for ch in rest_clean.chars() {
                            if ch == '-' {
                                invert = true;
                                continue;
                            }
                            let bit = match ch.to_ascii_uppercase() {
                                'D' => FILE_ATTRIBUTE_DIRECTORY,
                                'R' => FILE_ATTRIBUTE_READONLY,
                                'H' => FILE_ATTRIBUTE_HIDDEN,
                                'A' => FILE_ATTRIBUTE_ARCHIVE,
                                'S' => FILE_ATTRIBUTE_SYSTEM,
                                _ => return Err(format!("Parameter format not correct - \"{ch}\".")),
                            };
                            opts.attr_mask |= bit;
                            if !invert {
                                opts.attr_val |= bit;
                            } else {
                                opts.attr_val &= !bit;
                            }
                            invert = false;
                        }
                    }
                }
                'O' => {
                    opts.sort_specs.clear();
                    if !neg {
                        if rest_clean.is_empty() {
                            opts.sort_specs.push(SortSpec {
                                key: SortKey::DirsFirst,
                                descending: false,
                            });
                            opts.sort_specs.push(SortSpec {
                                key: SortKey::Name,
                                descending: false,
                            });
                        } else {
                            let mut desc = false;
                            for ch in rest_clean.chars() {
                                if ch == '-' {
                                    desc = true;
                                    continue;
                                }
                                let key = match ch.to_ascii_uppercase() {
                                    'N' => SortKey::Name,
                                    'E' => SortKey::Ext,
                                    'D' => SortKey::Date,
                                    'S' => SortKey::Size,
                                    'G' => SortKey::DirsFirst,
                                    _ => {
                                        return Err(format!(
                                            "Parameter format not correct - \"{ch}\"."
                                        ));
                                    }
                                };
                                opts.sort_specs.push(SortSpec {
                                    key,
                                    descending: desc,
                                });
                                desc = false;
                            }
                        }
                    }
                }
                _ => return Err(format!("Invalid switch - \"{sw}\".")),
            }
        } else {
            opts.patterns.push(strip_quotes(&tok));
        }
    }
    Ok(())
}

// PORT-REF: cmd.exe:dir.c:eDirectory
pub fn e_directory<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let mut opts = DirOpts::default();

    // Parse DIRCMD environment variable first if set (dir.c:Dir).
    if let Some(dircmd) = shell.get_env_raw("DIRCMD") {
        let _ = parse_dir_args(&dircmd, &mut opts);
    }

    if let Err(msg) = parse_dir_args(args, &mut opts) {
        shell.write_stderr(&format!("{msg}\r\n"));
        return 1;
    }

    if opts.patterns.is_empty() {
        opts.patterns.push("*".to_string());
    }

    let mut total_files: u64 = 0;
    let mut total_dirs: u64 = 0;
    let mut total_bytes: u64 = 0;
    let mut printed_header = false;
    let mut any_match = false;

    for pat in &opts.patterns {
        let resolved = shell.resolve_path(pat);
        let (dir_path, file_pat) = if shell.fs.is_dir(&resolved) {
            (resolved, "*".to_string())
        } else {
            split_dir_and_pattern(&resolved)
        };

        if !opts.bare && !printed_header {
            let drive = dir_path.chars().next().unwrap_or('C').to_ascii_uppercase();
            let (label, serial) = shell.fs.volume_info(drive);
            if label.is_empty() {
                shell.write_stdout(&format!(" Volume in drive {drive} has no label.\r\n"));
            } else {
                shell.write_stdout(&format!(" Volume in drive {drive} is {label}\r\n"));
            }
            shell.write_stdout(&format!(" Volume Serial Number is {serial}\r\n"));
            printed_header = true;
        }

        let rc = dir_enumerate_tree(
            shell,
            &dir_path,
            &file_pat,
            &opts,
            &mut total_files,
            &mut total_dirs,
            &mut total_bytes,
            &mut any_match,
        );
        if rc != 0 && !opts.recurse {
            return rc;
        }
    }

    if !any_match {
        shell.write_stderr("File Not Found\r\n");
        return 1;
    }

    if opts.recurse && !opts.bare {
        shell.write_stdout("\r\n     Total Files Listed:\r\n");
        let size_str = if opts.thousands {
            format_thousands(total_bytes)
        } else {
            total_bytes.to_string()
        };
        shell.write_stdout(&format!(
            "{:>16} File(s) {:>14} bytes\r\n",
            total_files, size_str
        ));
        let free = shell.fs.free_bytes(shell.current_drive());
        let free_str = if opts.thousands {
            format_thousands(free)
        } else {
            free.to_string()
        };
        shell.write_stdout(&format!(
            "{:>16} Dir(s)  {:>14} bytes free\r\n",
            total_dirs, free_str
        ));
    }

    0
}

// PORT-REF: cmd.exe:display.c:NewDisplayFile
#[allow(clippy::too_many_arguments)]
fn dir_enumerate_tree<F: CmdFs>(
    shell: &mut CmdShell<F>,
    dir_path: &str,
    pattern: &str,
    opts: &DirOpts,
    total_files: &mut u64,
    total_dirs: &mut u64,
    total_bytes: &mut u64,
    any_match: &mut bool,
) -> i32 {
    let Ok(mut entries) = shell.fs.list_dir(dir_path) else {
        shell.write_stderr("File Not Found\r\n");
        return 1;
    };

    // Collect subdirectories before filtering if recursing.
    let subdirs: Vec<String> = if opts.recurse {
        let mut subs: Vec<String> = entries
            .iter()
            .filter(|e| (e.attributes & FILE_ATTRIBUTE_DIRECTORY) != 0 && e.name != "." && e.name != "..")
            .map(|e| join_win_path(dir_path, &e.name))
            .collect();
        subs.sort_by(|a, b| a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()));
        subs
    } else {
        Vec::new()
    };

    // Filter by pattern and attributes.
    entries.retain(|e| {
        if !wildcard_match(pattern, &e.name) {
            return false;
        }
        (e.attributes & opts.attr_mask) == opts.attr_val
    });

    // Sort according to `/O` specs.
    if !opts.sort_specs.is_empty() {
        entries.sort_by(|a, b| compare_dir_entries(a, b, &opts.sort_specs));
    }

    if !entries.is_empty() {
        *any_match = true;
        if !opts.bare {
            let disp_dir = if opts.lowercase {
                dir_path.to_ascii_lowercase()
            } else {
                dir_path.to_string()
            };
            shell.write_stdout(&format!("\r\n Directory of {disp_dir}\r\n\r\n"));
        }

        let mut dir_files: u64 = 0;
        let mut dir_dirs: u64 = 0;
        let mut dir_bytes: u64 = 0;

        if opts.bare {
            for e in &entries {
                if e.name == "." || e.name == ".." {
                    continue;
                }
                let mut text = if opts.recurse {
                    join_win_path(dir_path, &e.name)
                } else {
                    e.name.clone()
                };
                if opts.lowercase {
                    text = text.to_ascii_lowercase();
                }
                shell.write_stdout(&format!("{text}\r\n"));
                if (e.attributes & FILE_ATTRIBUTE_DIRECTORY) != 0 {
                    dir_dirs += 1;
                } else {
                    dir_files += 1;
                    dir_bytes += e.size;
                }
            }
        } else if opts.wide {
            let mut col = 0usize;
            for e in &entries {
                let mut name = e.name.clone();
                if opts.lowercase {
                    name = name.to_ascii_lowercase();
                }
                let cell = if (e.attributes & FILE_ATTRIBUTE_DIRECTORY) != 0 {
                    dir_dirs += 1;
                    format!("[{name}]")
                } else {
                    dir_files += 1;
                    dir_bytes += e.size;
                    name
                };
                shell.write_stdout(&format!("{cell:<16}"));
                col += 1;
                if col == 5 {
                    shell.write_stdout("\r\n");
                    col = 0;
                }
            }
            if col != 0 {
                shell.write_stdout("\r\n");
            }
        } else {
            for e in &entries {
                let mut name = e.name.clone();
                if opts.lowercase {
                    name = name.to_ascii_lowercase();
                }
                let dt = format_dir_datetime(e.year, e.month, e.day, e.hour, e.minute);
                if (e.attributes & FILE_ATTRIBUTE_DIRECTORY) != 0 {
                    dir_dirs += 1;
                    shell.write_stdout(&format!("{dt}    <DIR>          {name}\r\n"));
                } else {
                    dir_files += 1;
                    dir_bytes += e.size;
                    let sz = if opts.thousands {
                        format_thousands(e.size)
                    } else {
                        e.size.to_string()
                    };
                    shell.write_stdout(&format!("{dt}    {sz:>14} {name}\r\n"));
                }
            }
        }

        *total_files += dir_files;
        *total_dirs += dir_dirs;
        *total_bytes += dir_bytes;

        if !opts.bare {
            let size_str = if opts.thousands {
                format_thousands(dir_bytes)
            } else {
                dir_bytes.to_string()
            };
            shell.write_stdout(&format!(
                "{:>16} File(s) {:>14} bytes\r\n",
                dir_files, size_str
            ));
            if !opts.recurse {
                let free = shell.fs.free_bytes(shell.current_drive());
                let free_str = if opts.thousands {
                    format_thousands(free)
                } else {
                    free.to_string()
                };
                shell.write_stdout(&format!(
                    "{:>16} Dir(s)  {:>14} bytes free\r\n",
                    dir_dirs, free_str
                ));
            }
        }
    }

    for sub in subdirs {
        let _ = dir_enumerate_tree(
            shell,
            &sub,
            pattern,
            opts,
            total_files,
            total_dirs,
            total_bytes,
            any_match,
        );
    }

    0
}

fn format_dir_datetime(year: u16, month: u8, day: u8, hour24: u8, minute: u8) -> String {
    let (hour12, ampm) = match hour24 {
        0 => (12, "AM"),
        1..=11 => (hour24, "AM"),
        12 => (12, "PM"),
        _ => (hour24 - 12, "PM"),
    };
    format!("{month:02}/{day:02}/{year:04}  {hour12:02}:{minute:02} {ampm}")
}

fn compare_dir_entries(a: &DirEntry, b: &DirEntry, specs: &[SortSpec]) -> std::cmp::Ordering {
    for spec in specs {
        let ord = match spec.key {
            SortKey::DirsFirst => {
                let ad = (a.attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
                let bd = (b.attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
                bd.cmp(&ad)
            }
            SortKey::Name => a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()),
            SortKey::Ext => {
                let ae = file_ext(&a.name).to_ascii_lowercase();
                let be = file_ext(&b.name).to_ascii_lowercase();
                ae.cmp(&be)
            }
            SortKey::Size => a.size.cmp(&b.size),
            SortKey::Date => (a.year, a.month, a.day, a.hour, a.minute)
                .cmp(&(b.year, b.month, b.day, b.hour, b.minute)),
        };
        if ord != std::cmp::Ordering::Equal {
            return if spec.descending { ord.reverse() } else { ord };
        }
    }
    std::cmp::Ordering::Equal
}

fn file_ext(name: &str) -> &str {
    match name.rfind('.') {
        Some(idx) if idx > 0 => &name[idx + 1..],
        _ => "",
    }
}

// ============================================================================
// Filesystem commands (cpath.c, cfile.c, del.c, cinfo.c)
// ============================================================================

// PORT-REF: cmd.exe:cpath.c:eChdir
pub fn e_chdir<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let mut trimmed = args.trim();
    if trimmed.is_empty() {
        let cwd = shell.cwd().to_string();
        shell.write_stdout(&format!("{cwd}\r\n"));
        return 0;
    }

    let mut change_drive = false;
    if let Some(rest) = trimmed.strip_prefix("/D").or_else(|| trimmed.strip_prefix("/d")) {
        change_drive = true;
        trimmed = rest.trim();
    }

    let target_raw = strip_quotes(trimmed);
    if target_raw.is_empty() {
        let cwd = shell.cwd().to_string();
        shell.write_stdout(&format!("{cwd}\r\n"));
        return 0;
    }
    let home = shell
        .get_env_raw("USERPROFILE")
        .unwrap_or_else(|| "C:\\Documents and Settings\\user".to_string());
    let target = if target_raw == "~" {
        home
    } else if let Some(rest) = target_raw
        .strip_prefix("~/")
        .or_else(|| target_raw.strip_prefix("~\\"))
    {
        format!("{home}\\{rest}")
    } else {
        target_raw
    };

    let resolved = shell.resolve_path(&target);
    if !shell.fs.is_dir(&resolved) {
        shell.write_stderr("The system cannot find the path specified.\r\n");
        return 1;
    }

    let target_drive = resolved.chars().next().unwrap_or('C').to_ascii_uppercase();
    if target_drive != shell.current_drive() && !change_drive {
        // Without /D, update that drive's current dir without switching active drive.
        shell.set_drive_dir(target_drive, resolved);
        return 0;
    }

    shell.set_cwd(resolved);
    0
}

// PORT-REF: cmd.exe:cpath.c:eMkdir
pub fn e_mkdir<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let tokens = split_cmd_tokens(args);
    if tokens.is_empty() {
        shell.write_stderr("The syntax of the command is incorrect.\r\n");
        return 1;
    }

    let mut rc = 0;
    for tok in tokens {
        let path = shell.resolve_path(&strip_quotes(&tok));
        if shell.fs.is_dir(&path) {
            shell.write_stderr(&format!(
                "A subdirectory or file {tok} already exists.\r\n"
            ));
            rc = 1;
            continue;
        }
        if shell.fs.create_dir_all(&path).is_err() {
            shell.write_stderr("The system cannot find the path specified.\r\n");
            rc = 1;
        }
    }
    rc
}

// PORT-REF: cmd.exe:cpath.c:eRmdir
pub fn e_rmdir<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let tokens = split_cmd_tokens(args);
    let mut recursive = false;
    let mut targets = Vec::new();
    for tok in tokens {
        if tok.eq_ignore_ascii_case("/S") {
            recursive = true;
        } else if tok.eq_ignore_ascii_case("/Q") {
            // Quiet mode (non-interactive).
        } else {
            targets.push(strip_quotes(&tok));
        }
    }

    if targets.is_empty() {
        shell.write_stderr("The syntax of the command is incorrect.\r\n");
        return 1;
    }

    let mut rc = 0;
    for target in targets {
        let resolved = shell.resolve_path(&target);
        if !shell.fs.is_dir(&resolved) {
            shell.write_stderr("The system cannot find the file specified.\r\n");
            rc = 1;
            continue;
        }
        if shell.fs.remove_dir(&resolved, recursive).is_err() {
            shell.write_stderr("The directory is not empty.\r\n");
            rc = 1;
        }
    }
    rc
}

// PORT-REF: cmd.exe:cpwork.c:eCopy
pub fn e_copy<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let tokens: Vec<String> = split_cmd_tokens(args)
        .into_iter()
        .filter(|t| !t.starts_with('/'))
        .collect();
    if tokens.is_empty() {
        shell.write_stderr("The syntax of the command is incorrect.\r\n");
        return 1;
    }

    let src_spec = strip_quotes(&tokens[0]);
    let dst_spec = if tokens.len() >= 2 {
        strip_quotes(&tokens[1])
    } else {
        shell.cwd().to_string()
    };

    // Handle `COPY a+b dest` concatenation.
    if src_spec.contains('+') {
        let mut combined = Vec::new();
        for part in src_spec.split('+') {
            let p = shell.resolve_path(part.trim());
            match shell.fs.read_file(&p) {
                Ok(data) => combined.extend_from_slice(&data),
                Err(_) => {
                    shell.write_stderr("The system cannot find the file specified.\r\n");
                    return 1;
                }
            }
        }
        let dst = shell.resolve_path(&dst_spec);
        if shell.fs.write_file(&dst, &combined).is_err() {
            shell.write_stderr("The system cannot find the path specified.\r\n");
            return 1;
        }
        shell.write_stdout("        1 file(s) copied.\r\n");
        return 0;
    }

    let src_resolved = shell.resolve_path(&src_spec);
    let dst_resolved = shell.resolve_path(&dst_spec);

    let (src_dir, pat) = split_dir_and_pattern(&src_resolved);
    let Ok(entries) = shell.fs.list_dir(&src_dir) else {
        shell.write_stderr("The system cannot find the file specified.\r\n");
        return 1;
    };

    let matched: Vec<DirEntry> = entries
        .into_iter()
        .filter(|e| (e.attributes & FILE_ATTRIBUTE_DIRECTORY) == 0 && wildcard_match(&pat, &e.name))
        .collect();

    if matched.is_empty() {
        shell.write_stderr("The system cannot find the file specified.\r\n");
        return 1;
    }

    let dst_is_dir = shell.fs.is_dir(&dst_resolved);
    let mut copied = 0u32;
    for entry in matched {
        let full_src = join_win_path(&src_dir, &entry.name);
        let full_dst = if dst_is_dir {
            join_win_path(&dst_resolved, &entry.name)
        } else {
            dst_resolved.clone()
        };
        if let Ok(data) = shell.fs.read_file(&full_src) {
            if shell.fs.write_file(&full_dst, &data).is_ok() {
                copied += 1;
            }
        }
    }

    shell.write_stdout(&format!("{copied:>9} file(s) copied.\r\n"));
    if copied > 0 { 0 } else { 1 }
}

// PORT-REF: cmd.exe:del.c:eDelete
pub fn e_delete<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let tokens = split_cmd_tokens(args);
    let mut recurse = false;
    let mut targets = Vec::new();
    for tok in tokens {
        if tok.eq_ignore_ascii_case("/S") {
            recurse = true;
        } else if tok.starts_with('/') {
            // /F, /Q, /P, /A accepted
        } else {
            targets.push(strip_quotes(&tok));
        }
    }

    if targets.is_empty() {
        shell.write_stderr("The syntax of the command is incorrect.\r\n");
        return 1;
    }

    let mut any_deleted = false;
    for target in targets {
        let resolved = shell.resolve_path(&target);
        let (dir_path, pat) = if shell.fs.is_dir(&resolved) {
            (resolved, "*".to_string())
        } else {
            split_dir_and_pattern(&resolved)
        };
        delete_in_dir(shell, &dir_path, &pat, recurse, &mut any_deleted);
    }

    if !any_deleted {
        shell.write_stderr("Could Not Find file\r\n");
        return 1;
    }
    0
}

fn delete_in_dir<F: CmdFs>(
    shell: &mut CmdShell<F>,
    dir_path: &str,
    pat: &str,
    recurse: bool,
    any_deleted: &mut bool,
) {
    let Ok(entries) = shell.fs.list_dir(dir_path) else {
        return;
    };
    let mut subdirs = Vec::new();
    for e in entries {
        if (e.attributes & FILE_ATTRIBUTE_DIRECTORY) != 0 {
            if recurse && e.name != "." && e.name != ".." {
                subdirs.push(join_win_path(dir_path, &e.name));
            }
        } else if wildcard_match(pat, &e.name) {
            let full = join_win_path(dir_path, &e.name);
            if shell.fs.remove_file(&full).is_ok() {
                *any_deleted = true;
            }
        }
    }
    for sub in subdirs {
        delete_in_dir(shell, &sub, pat, recurse, any_deleted);
    }
}

// PORT-REF: cmd.exe:cfile.c:eRename
pub fn e_rename<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let tokens = split_cmd_tokens(args);
    if tokens.len() < 2 {
        shell.write_stderr("The syntax of the command is incorrect.\r\n");
        return 1;
    }
    let src = shell.resolve_path(&strip_quotes(&tokens[0]));
    let new_name = strip_quotes(&tokens[1]);
    let (dir, _) = split_dir_and_pattern(&src);
    let dst = if new_name.contains('\\') || new_name.contains(':') {
        shell.resolve_path(&new_name)
    } else {
        join_win_path(&dir, &new_name)
    };
    if shell.fs.rename(&src, &dst).is_err() {
        shell.write_stderr("The system cannot find the file specified.\r\n");
        return 1;
    }
    0
}

// PORT-REF: cmd.exe:cfile.c:eMove
pub fn e_move<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let tokens: Vec<String> = split_cmd_tokens(args)
        .into_iter()
        .filter(|t| !t.starts_with('/'))
        .collect();
    if tokens.len() < 2 {
        shell.write_stderr("The syntax of the command is incorrect.\r\n");
        return 1;
    }
    let src = shell.resolve_path(&strip_quotes(&tokens[0]));
    let mut dst = shell.resolve_path(&strip_quotes(&tokens[1]));
    if shell.fs.is_dir(&dst) {
        let (_, name) = split_dir_and_pattern(&src);
        dst = join_win_path(&dst, &name);
    }
    if shell.fs.rename(&src, &dst).is_err() {
        shell.write_stderr("The system cannot find the file specified.\r\n");
        return 1;
    }
    shell.write_stdout("        1 file(s) moved.\r\n");
    0
}

// PORT-REF: cmd.exe:cinfo.c:eType
pub fn e_type<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let tokens = split_cmd_tokens(args);
    if tokens.is_empty() {
        shell.write_stderr("The syntax of the command is incorrect.\r\n");
        return 1;
    }
    let multi = tokens.len() > 1;
    let mut rc = 0;
    for tok in tokens {
        let resolved = shell.resolve_path(&strip_quotes(&tok));
        match shell.fs.read_file(&resolved) {
            Ok(bytes) => {
                if multi {
                    shell.write_stderr(&format!("\r\n{tok}\r\n\r\n\r\n"));
                }
                let text = String::from_utf8_lossy(&bytes);
                shell.write_stdout(&text);
            }
            Err(_) => {
                shell.write_stderr("The system cannot find the file specified.\r\n");
                rc = 1;
            }
        }
    }
    rc
}

// ============================================================================
// Console & informational commands (cbatch.c, cother.c, cinfo.c, cclock.c)
// ============================================================================

// PORT-REF: cmd.exe:cbatch.c:eEcho
pub fn e_echo<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    // Handle `ECHO.` / `ECHO:` / `ECHO/` / `ECHO+` blank-or-literal syntax.
    if let Some(first) = args.chars().next() {
        if matches!(first, '.' | ':' | '/' | '+' | ';' | ',' | '[' | ']' | '\\' | '=') {
            let rest = &args[first.len_utf8()..];
            shell.write_stdout(&format!("{rest}\r\n"));
            return 0;
        }
    }

    let trimmed = args.trim();
    if trimmed.is_empty() {
        let status = if shell.echo_on { "on" } else { "off" };
        shell.write_stdout(&format!("ECHO is {status}.\r\n"));
        return 0;
    }
    if trimmed.eq_ignore_ascii_case("ON") {
        shell.echo_on = true;
        return 0;
    }
    if trimmed.eq_ignore_ascii_case("OFF") {
        shell.echo_on = false;
        return 0;
    }

    // Preserve everything after the single separating space.
    let msg = args.strip_prefix(' ').unwrap_or(args);
    shell.write_stdout(&format!("{msg}\r\n"));
    0
}

// PORT-REF: cmd.exe:cother.c:eCls
pub fn e_cls<F: CmdFs>(shell: &mut CmdShell<F>, _args: &str) -> i32 {
    shell.cleared = true;
    shell.stdout.clear();
    0
}

// PORT-REF: cmd.exe:cother.c:eColor
pub fn e_color<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let trimmed = args.trim();
    if trimmed.is_empty() {
        shell.color = 0x07;
        return 0;
    }
    let bytes = trimmed.as_bytes();
    let attr = if bytes.len() == 1 && bytes[0].is_ascii_hexdigit() {
        u8::from_str_radix(trimmed, 16).unwrap_or(0x07)
    } else if bytes.len() == 2 && bytes[0].is_ascii_hexdigit() && bytes[1].is_ascii_hexdigit() {
        u8::from_str_radix(trimmed, 16).unwrap_or(0x07)
    } else {
        return 1;
    };

    // NT 5.1 rejects identical foreground and background nibbles.
    if (attr & 0x0F) == ((attr >> 4) & 0x0F) {
        return 1;
    }
    shell.color = attr;
    0
}

// PORT-REF: cmd.exe:cother.c:eTitle
pub fn e_title<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    shell.title = args.trim().to_string();
    0
}

// PORT-REF: cmd.exe:cenv.c:ePrompt
pub fn e_prompt<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let val = args.trim();
    if val.is_empty() {
        shell.remove_env("PROMPT");
    } else {
        shell.set_env("PROMPT", val);
    }
    0
}

// PORT-REF: cmd.exe:cinfo.c:eVersion
pub fn e_version<F: CmdFs>(shell: &mut CmdShell<F>, _args: &str) -> i32 {
    shell.write_stdout("\r\nMicrosoft Windows XP [Version 5.1.2600]\r\n");
    0
}

// PORT-REF: cmd.exe:cinfo.c:eVolume
pub fn e_volume<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let trimmed = args.trim();
    let drive = if !trimmed.is_empty() {
        let ch = trimmed.chars().next().unwrap_or('C').to_ascii_uppercase();
        if !ch.is_ascii_alphabetic() {
            shell.write_stderr("The system cannot find the drive specified.\r\n");
            return 1;
        }
        ch
    } else {
        shell.current_drive()
    };

    let (label, serial) = shell.fs.volume_info(drive);
    if label.is_empty() {
        shell.write_stdout(&format!(" Volume in drive {drive} has no label.\r\n"));
    } else {
        shell.write_stdout(&format!(" Volume in drive {drive} is {label}\r\n"));
    }
    shell.write_stdout(&format!(" Volume Serial Number is {serial}\r\n"));
    0
}

// PORT-REF: cmd.exe:cclock.c:eDate
pub fn e_date<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let trimmed = args.trim();
    if trimmed.eq_ignore_ascii_case("/T") {
        let d = shell.date_string();
        shell.write_stdout(&format!("{d}\r\n"));
        return 0;
    }
    if trimmed.is_empty() {
        let d = shell.date_string();
        shell.write_stdout(&format!("The current date is: {d}\r\n"));
        return 0;
    }
    shell.clock_date = trimmed.to_string();
    0
}

// PORT-REF: cmd.exe:cclock.c:eTime
pub fn e_time<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let trimmed = args.trim();
    if trimmed.eq_ignore_ascii_case("/T") {
        let t = shell.time_string_short();
        shell.write_stdout(&format!("{t}\r\n"));
        return 0;
    }
    if trimmed.is_empty() {
        let t = shell.time_string();
        shell.write_stdout(&format!("The current time is: {t}\r\n"));
        return 0;
    }
    shell.clock_time = trimmed.to_string();
    0
}

// ============================================================================
// Environment & SET /A arithmetic evaluator (cenv.c)
// ============================================================================

// PORT-REF: cmd.exe:cenv.c:ePath
pub fn e_path<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let trimmed = args.trim();
    if trimmed.is_empty() {
        let val = shell.get_env_raw("PATH").unwrap_or_default();
        if val.is_empty() {
            shell.write_stdout("PATH=(null)\r\n");
        } else {
            shell.write_stdout(&format!("PATH={val}\r\n"));
        }
        return 0;
    }
    if trimmed == ";" {
        shell.remove_env("PATH");
        return 0;
    }
    let cleaned = trimmed.strip_prefix('=').unwrap_or(trimmed).trim();
    shell.set_env("PATH", cleaned);
    0
}

// PORT-REF: cmd.exe:cenv.c:eSet
pub fn e_set<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let rc = set_work(shell, args);
    if rc != 0 {
        shell.last_ret_code = rc;
    }
    rc
}

// PORT-REF: cmd.exe:cenv.c:SetWork
fn set_work<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let mut s = args.trim_start();
    if s.is_empty() {
        for (k, v) in shell.env_sorted() {
            if !k.starts_with('=') {
                shell.write_stdout(&format!("{k}={v}\r\n"));
            }
        }
        return 0;
    }

    if shell.extensions {
        if s.len() >= 2 && s[..2].eq_ignore_ascii_case("/A") {
            return set_arith_work(shell, &s[2..]);
        }
        if s.len() >= 2 && s[..2].eq_ignore_ascii_case("/P") {
            return set_prompt_user(shell, &s[2..]);
        }
    }

    // Strip outer quotes if leading quote is present (`SET "FOO=bar"`).
    let stripped;
    if let Some(after_q) = s.strip_prefix('"') {
        let trimmed_lead = after_q.trim_start();
        if let Some(last_q) = trimmed_lead.rfind('"') {
            stripped = trimmed_lead[..last_q].to_string();
        } else {
            stripped = trimmed_lead.to_string();
        }
        s = &stripped;
    }

    if s.starts_with('=') {
        shell.write_stderr("The syntax of the command is incorrect.\r\n");
        return 1;
    }

    if let Some(eq_idx) = s.find('=') {
        let name = &s[..eq_idx];
        let val = &s[eq_idx + 1..];
        if val.is_empty() {
            shell.remove_env(name);
        } else {
            shell.set_env(name, val);
        }
        0
    } else {
        // Prefix display (cenv.c:DisplayEnvVariable)
        let prefix = s.trim();
        let prefix_low = prefix.to_ascii_lowercase();
        let mut found = false;
        for (k, v) in shell.env_sorted() {
            if k.to_ascii_lowercase().starts_with(&prefix_low) {
                shell.write_stdout(&format!("{k}={v}\r\n"));
                found = true;
            }
        }
        if !found {
            shell.write_stderr(&format!("Environment variable {prefix} not defined\r\n"));
            return 1;
        }
        0
    }
}

// PORT-REF: cmd.exe:cenv.c:SetPromptUser
fn set_prompt_user<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let mut s = args.trim_start();
    let stripped;
    if let Some(after_q) = s.strip_prefix('"') {
        let trimmed_lead = after_q.trim_start();
        if let Some(last_q) = trimmed_lead.rfind('"') {
            stripped = trimmed_lead[..last_q].to_string();
        } else {
            stripped = trimmed_lead.to_string();
        }
        s = &stripped;
    }

    let Some(eq_idx) = s.find('=') else {
        shell.write_stderr("The syntax of the command is incorrect.\r\n");
        return 1;
    };
    let name = &s[..eq_idx];
    let prompt = &s[eq_idx + 1..];
    shell.write_stdout(prompt);

    if let Some(ref mut buf) = shell.stdin_buf {
        let line = if let Some(nl) = buf.find('\n') {
            let l = buf[..nl].trim_end_matches('\r').to_string();
            *buf = buf[nl + 1..].to_string();
            l
        } else {
            std::mem::take(buf).trim_end_matches('\r').to_string()
        };
        if !line.is_empty() {
            shell.set_env(name, &line);
            return 0;
        }
    }
    1
}

// ============================================================================
// SET /A Arithmetic Evaluator (1:1 port of cenv.c lines 943-1518)
// ============================================================================

const SZ_OPS: &str = "<>+-*/%()|^&=,";
const SZ_UNARY_OPS: &str = "+-~!";

#[derive(Debug, Clone)]
struct ArithState {
    chars: Vec<char>,
    pos: usize,
    value: i32,
    error: Option<&'static str>,
}

impl ArithState {
    fn new(input: &str) -> Self {
        Self {
            chars: input.chars().collect(),
            pos: 0,
            value: 0,
            error: None,
        }
    }

    // PORT-REF: cmd.exe:cenv.c:ASkipWhiteSpace
    fn skip_ws(&mut self) {
        while self.pos < self.chars.len() && (self.chars[self.pos] as u32) <= (' ' as u32) {
            self.pos += 1;
        }
    }

    // PORT-REF: cmd.exe:cenv.c:ANextChar
    fn next_char(&mut self) -> Option<char> {
        self.skip_ws();
        self.chars.get(self.pos).copied()
    }

    // PORT-REF: cmd.exe:cenv.c:AParseVariable
    fn parse_variable(&mut self) -> Option<String> {
        let c = self.next_char()?;
        if c.is_ascii_digit() || SZ_OPS.contains(c) || SZ_UNARY_OPS.contains(c) {
            return None;
        }
        let start = self.pos;
        while self.pos < self.chars.len() {
            let ch = self.chars[self.pos];
            if (ch as u32) <= (' ' as u32) || SZ_UNARY_OPS.contains(ch) || SZ_OPS.contains(ch) {
                break;
            }
            self.pos += 1;
        }
        Some(self.chars[start..self.pos].iter().collect())
    }
}

// PORT-REF: cmd.exe:cenv.c:APerformUnaryOperation
fn a_perform_unary(state: &mut ArithState, op: char, val: i32) {
    match op {
        '+' => state.value = val,
        '-' => state.value = val.wrapping_neg(),
        '~' => state.value = !val,
        '!' => state.value = if val == 0 { 1 } else { 0 },
        _ => {}
    }
}

// PORT-REF: cmd.exe:cenv.c:APerformArithmeticOperation
fn a_perform_arith(state: &mut ArithState, op: char, left: i32, right: i32) {
    match op {
        '<' => {
            if right < 0 || right >= 32 {
                state.value = 0;
            } else {
                state.value = left.wrapping_shl(right as u32);
            }
        }
        '>' => {
            if right < 0 || right >= 32 {
                state.value = if left < 0 { -1 } else { 0 };
            } else {
                state.value = left.wrapping_shr(right as u32);
            }
        }
        '+' => state.value = left.wrapping_add(right),
        '-' => state.value = left.wrapping_sub(right),
        '*' => state.value = left.wrapping_mul(right),
        '/' => {
            if right == 0 {
                state.error = Some("Divide by zero error.");
            } else {
                state.value = left.wrapping_div(right);
            }
        }
        '%' => {
            if right == 0 {
                state.error = Some("Divide by zero error.");
            } else {
                state.value = left.wrapping_rem(right);
            }
        }
        '|' => state.value = left | right,
        '^' => state.value = left ^ right,
        '&' => state.value = left & right,
        '=' => state.value = right,
        _ => {}
    }
}

// PORT-REF: cmd.exe:cenv.c:AGetValue
fn a_get_value<F: CmdFs>(shell: &CmdShell<F>, name: &str) -> i32 {
    let Some(val) = shell.get_env_raw(name) else {
        return 0;
    };
    parse_c_int(&val).unwrap_or(0)
}

// PORT-REF: cmd.exe:cenv.c:ASetValue
fn a_set_value<F: CmdFs>(shell: &mut CmdShell<F>, name: &str, val: i32) {
    shell.set_env(name, &val.to_string());
}

fn parse_c_int(s: &str) -> Option<i32> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    let (neg, rest) = if let Some(r) = t.strip_prefix('-') {
        (true, r)
    } else if let Some(r) = t.strip_prefix('+') {
        (false, r)
    } else {
        (false, t)
    };
    let val = if let Some(hex) = rest.strip_prefix("0x").or_else(|| rest.strip_prefix("0X")) {
        i64::from_str_radix(hex, 16).ok()?
    } else if rest.starts_with('0') && rest.len() > 1 {
        i64::from_str_radix(&rest[1..], 8).ok()?
    } else {
        rest.parse::<i64>().ok()?
    };
    let signed = if neg { -val } else { val };
    Some(signed as i32)
}

// PORT-REF: cmd.exe:cenv.c:AParseExpr
fn a_parse_expr<F: CmdFs>(shell: &mut CmdShell<F>, mut state: ArithState) -> ArithState {
    state = a_parse_assign(shell, state);
    while state.error.is_none() {
        if state.next_char() != Some(',') {
            break;
        }
        state.pos += 1;
        state = a_parse_assign(shell, state);
    }
    state
}

// PORT-REF: cmd.exe:cenv.c:AParseAssign
fn a_parse_assign<F: CmdFs>(shell: &mut CmdShell<F>, mut state: ArithState) -> ArithState {
    let saved = state.clone();
    if state.next_char().is_none() {
        state.error = Some("Missing operand.");
        return state;
    }

    if let Some(var_name) = state.parse_variable() {
        if let Some(op_char) = state.next_char() {
            let mut matched_assign = false;
            if op_char == '=' {
                state.pos += 1;
                matched_assign = true;
            } else if SZ_OPS.contains(op_char) {
                state.pos += 1;
                if op_char == '<' || op_char == '>' {
                    if state.next_char() == Some(op_char) {
                        state.pos += 1;
                        if state.next_char() == Some('=') {
                            state.pos += 1;
                            matched_assign = true;
                        }
                    }
                } else if state.next_char() == Some('=') {
                    state.pos += 1;
                    matched_assign = true;
                }
            }

            if matched_assign {
                state = a_parse_assign(shell, state);
                if state.error.is_some() {
                    return state;
                }
                let old_val = a_get_value(shell, &var_name);
                let rhs = state.value;
                a_perform_arith(&mut state, op_char, old_val, rhs);
                if state.error.is_some() {
                    return state;
                }
                a_set_value(shell, &var_name, state.value);
                return state;
            }
        }
    }

    a_parse_or_log_expr(shell, saved)
}

// PORT-REF: cmd.exe:cenv.c:AParseOrLogExpr
fn a_parse_or_log_expr<F: CmdFs>(shell: &mut CmdShell<F>, mut state: ArithState) -> ArithState {
    state = a_parse_xor_log_expr(shell, state);
    while state.error.is_none() {
        if state.next_char() != Some('|') {
            break;
        }
        let left = state.value;
        state.pos += 1;
        state = a_parse_xor_log_expr(shell, state);
        if state.error.is_none() {
            let right = state.value;
            a_perform_arith(&mut state, '|', left, right);
        }
    }
    state
}

// PORT-REF: cmd.exe:cenv.c:AParseXorLogExpr
fn a_parse_xor_log_expr<F: CmdFs>(shell: &mut CmdShell<F>, mut state: ArithState) -> ArithState {
    state = a_parse_and_log_expr(shell, state);
    while state.error.is_none() {
        if state.next_char() != Some('^') {
            break;
        }
        let left = state.value;
        state.pos += 1;
        state = a_parse_and_log_expr(shell, state);
        if state.error.is_none() {
            let right = state.value;
            a_perform_arith(&mut state, '^', left, right);
        }
    }
    state
}

// PORT-REF: cmd.exe:cenv.c:AParseAndLogExpr
fn a_parse_and_log_expr<F: CmdFs>(shell: &mut CmdShell<F>, mut state: ArithState) -> ArithState {
    state = a_parse_shift_expr(shell, state);
    while state.error.is_none() {
        if state.next_char() != Some('&') {
            break;
        }
        let left = state.value;
        state.pos += 1;
        state = a_parse_shift_expr(shell, state);
        if state.error.is_none() {
            let right = state.value;
            a_perform_arith(&mut state, '&', left, right);
        }
    }
    state
}

// PORT-REF: cmd.exe:cenv.c:AParseShiftExpr
fn a_parse_shift_expr<F: CmdFs>(shell: &mut CmdShell<F>, mut state: ArithState) -> ArithState {
    state = a_parse_add_expr(shell, state);
    while state.error.is_none() {
        let Some(op) = state.next_char() else {
            break;
        };
        if op != '<' && op != '>' {
            break;
        }
        let left = state.value;
        state.pos += 1;
        if state.next_char() != Some(op) {
            state.error = Some("Missing operator.");
            return state;
        }
        state.pos += 1;
        state = a_parse_add_expr(shell, state);
        if state.error.is_none() {
            let right = state.value;
            a_perform_arith(&mut state, op, left, right);
        }
    }
    state
}

// PORT-REF: cmd.exe:cenv.c:AParseAddExpr
fn a_parse_add_expr<F: CmdFs>(shell: &mut CmdShell<F>, mut state: ArithState) -> ArithState {
    state = a_parse_mult_expr(shell, state);
    while state.error.is_none() {
        let Some(op) = state.next_char() else {
            break;
        };
        if op != '+' && op != '-' {
            break;
        }
        let left = state.value;
        state.pos += 1;
        state = a_parse_mult_expr(shell, state);
        if state.error.is_none() {
            let right = state.value;
            a_perform_arith(&mut state, op, left, right);
        }
    }
    state
}

// PORT-REF: cmd.exe:cenv.c:AParseMultExpr
fn a_parse_mult_expr<F: CmdFs>(shell: &mut CmdShell<F>, mut state: ArithState) -> ArithState {
    state = a_parse_unary_expr(shell, state);
    while state.error.is_none() {
        let Some(op) = state.next_char() else {
            break;
        };
        if op != '*' && op != '/' && op != '%' {
            break;
        }
        let left = state.value;
        state.pos += 1;
        state = a_parse_unary_expr(shell, state);
        if state.error.is_none() {
            let right = state.value;
            a_perform_arith(&mut state, op, left, right);
        }
    }
    state
}

// PORT-REF: cmd.exe:cenv.c:AParseUnaryExpr
fn a_parse_unary_expr<F: CmdFs>(shell: &mut CmdShell<F>, mut state: ArithState) -> ArithState {
    let Some(c) = state.next_char() else {
        state.error = Some("Missing operand.");
        return state;
    };

    if c == '(' {
        state.pos += 1;
        state = a_parse_expr(shell, state);
        if state.error.is_some() {
            return state;
        }
        if state.next_char() != Some(')') {
            state.error = Some("Unbalanced parenthesis.");
        } else {
            state.pos += 1;
        }
        return state;
    }

    if SZ_UNARY_OPS.contains(c) {
        state.pos += 1;
        state = a_parse_unary_expr(shell, state);
        if state.error.is_none() {
            let v = state.value;
            a_perform_unary(&mut state, c, v);
        }
        return state;
    }

    if c.is_ascii_digit() {
        let start = state.pos;
        if c == '0'
            && matches!(
                state.chars.get(state.pos + 1).copied(),
                Some('x' | 'X')
            )
        {
            state.pos += 2;
            let hex_start = state.pos;
            while state.pos < state.chars.len() && state.chars[state.pos].is_ascii_hexdigit() {
                state.pos += 1;
            }
            if state.pos == hex_start {
                state.error = Some("Invalid number.  Numeric constants are either decimal (17), hexadecimal (0x11), or octal (021).");
                return state;
            }
            let s: String = state.chars[hex_start..state.pos].iter().collect();
            match u32::from_str_radix(&s, 16) {
                Ok(v) => state.value = v as i32,
                Err(_) => {
                    state.error = Some("Invalid number.  Numbers are limited to 32-bits of precision.");
                    return state;
                }
            }
        } else if c == '0'
            && state
                .chars
                .get(state.pos + 1)
                .map(|ch| ch.is_ascii_digit())
                .unwrap_or(false)
        {
            state.pos += 1;
            let oct_start = state.pos;
            while state.pos < state.chars.len() && ('0'..='7').contains(&state.chars[state.pos]) {
                state.pos += 1;
            }
            if state
                .chars
                .get(state.pos)
                .map(|ch| ch.is_ascii_alphanumeric())
                .unwrap_or(false)
            {
                state.error = Some("Invalid number.  Numeric constants are either decimal (17), hexadecimal (0x11), or octal (021).");
                return state;
            }
            let s: String = state.chars[oct_start..state.pos].iter().collect();
            match u32::from_str_radix(&s, 8) {
                Ok(v) => state.value = v as i32,
                Err(_) => {
                    state.error = Some("Invalid number.  Numbers are limited to 32-bits of precision.");
                    return state;
                }
            }
        } else {
            while state.pos < state.chars.len() && state.chars[state.pos].is_ascii_digit() {
                state.pos += 1;
            }
            if state
                .chars
                .get(state.pos)
                .map(|ch| ch.is_ascii_alphabetic())
                .unwrap_or(false)
            {
                state.error = Some("Invalid number.  Numeric constants are either decimal (17), hexadecimal (0x11), or octal (021).");
                return state;
            }
            let s: String = state.chars[start..state.pos].iter().collect();
            match s.parse::<u32>() {
                Ok(v) => state.value = v as i32,
                Err(_) => {
                    state.error = Some("Invalid number.  Numbers are limited to 32-bits of precision.");
                    return state;
                }
            }
        }
        return state;
    }

    let Some(var_name) = state.parse_variable() else {
        state.error = Some("Missing operand.");
        return state;
    };
    state.value = a_get_value(shell, &var_name);
    state
}

// PORT-REF: cmd.exe:cenv.c:SetArithWork
fn set_arith_work<F: CmdFs>(shell: &mut CmdShell<F>, raw: &str) -> i32 {
    let cleaned = strip_quotes(raw);
    if cleaned.trim().is_empty() {
        shell.write_stderr("The syntax of the command is incorrect.\r\n");
        return 1;
    }

    let mut state = a_parse_expr(shell, ArithState::new(&cleaned));
    if state.error.is_none() && state.next_char().is_some() {
        state.error = Some("Missing operator.");
    }

    if let Some(err) = state.error {
        shell.write_stderr(&format!("{err}\r\n"));
        1
    } else {
        if !shell.in_batch_file {
            shell.write_stdout(&format!("{}", state.value));
        }
        0
    }
}

// ============================================================================
// Control flow: IF, FOR, GOTO, CALL, SETLOCAL, ENDLOCAL, SHIFT (cbatch.c)
// ============================================================================

// PORT-REF: cmd.exe:cbatch.c:eIf
pub fn e_if<F: CmdFs>(
    shell: &mut CmdShell<F>,
    cond: &IfCond,
    ifbody: &Node,
    elsebody: Option<&Node>,
) -> i32 {
    let matched = match eval_if_cond(shell, cond) {
        Ok(b) => b,
        Err(msg) => {
            shell.write_stderr(&format!("{msg}\r\n"));
            return 1;
        }
    };

    if matched {
        dispatch(shell, ifbody)
    } else if let Some(eb) = elsebody {
        dispatch(shell, eb)
    } else {
        0
    }
}

// PORT-REF: cmd.exe:cbatch.c:eErrorLevel
fn eval_if_cond<F: CmdFs>(shell: &CmdShell<F>, cond: &IfCond) -> Result<bool, String> {
    match cond {
        IfCond::Not(inner) => Ok(!eval_if_cond(shell, inner)?),
        IfCond::ErrorLevel(s) => {
            let n = s
                .parse::<i32>()
                .map_err(|_| format!("{s} was unexpected at this time."))?;
            Ok(shell.last_ret_code >= n)
        }
        IfCond::CmdExtVersion(s) => {
            let n = s
                .parse::<i32>()
                .map_err(|_| format!("{s} was unexpected at this time."))?;
            Ok(CMDEXTVERSION >= n)
        }
        IfCond::Defined(name) => Ok(shell.get_env_dynamic(name).is_some()),
        IfCond::Exist(path) => {
            let resolved = shell.resolve_path(&strip_quotes(path));
            if resolved.contains('*') || resolved.contains('?') {
                let (dir, pat) = split_dir_and_pattern(&resolved);
                if let Ok(entries) = shell.fs.list_dir(&dir) {
                    return Ok(entries.iter().any(|e| wildcard_match(&pat, &e.name)));
                }
                Ok(false)
            } else {
                Ok(shell.fs.exists(&resolved))
            }
        }
        IfCond::StrCmp {
            lhs,
            rhs,
            ignore_case,
        } => {
            if *ignore_case {
                Ok(lhs.eq_ignore_ascii_case(rhs))
            } else {
                Ok(lhs == rhs)
            }
        }
        IfCond::GenCmp {
            lhs,
            rhs,
            op,
            ignore_case,
        } => {
            // PORT-REF: cmd.exe:cbatch.c:eGenCmp
            let ord = if let (Some(n1), Some(n2)) = (parse_c_int(lhs), parse_c_int(rhs)) {
                n1.cmp(&n2)
            } else if *ignore_case {
                lhs.to_ascii_lowercase().cmp(&rhs.to_ascii_lowercase())
            } else {
                lhs.cmp(rhs)
            };
            Ok(match op {
                CmpOp::Equ => ord == std::cmp::Ordering::Equal,
                CmpOp::Neq => ord != std::cmp::Ordering::Equal,
                CmpOp::Lss => ord == std::cmp::Ordering::Less,
                CmpOp::Leq => ord != std::cmp::Ordering::Greater,
                CmpOp::Gtr => ord == std::cmp::Ordering::Greater,
                CmpOp::Geq => ord != std::cmp::Ordering::Less,
            })
        }
    }
}

// PORT-REF: cmd.exe:cbatch.c:eFor
pub fn e_for<F: CmdFs>(
    shell: &mut CmdShell<F>,
    var: char,
    flags: u32,
    opts: Option<&str>,
    arglist: &str,
    body: &Node,
) -> i32 {
    if (flags & FOR_LOOP) != 0 {
        // FOR /L %i IN (start,step,end) DO body
        let parts: Vec<i32> = arglist
            .split(|c: char| c == ',' || c == ';' || c.is_whitespace())
            .filter(|s| !s.is_empty())
            .filter_map(parse_c_int)
            .collect();
        let start = parts.first().copied().unwrap_or(0);
        let step = parts.get(1).copied().unwrap_or(0);
        let end = parts.get(2).copied().unwrap_or(0);

        if step == 0 {
            return 0;
        }
        let mut cur = start;
        let mut rc = 0;
        let mut guard = 0usize;
        while (step > 0 && cur <= end) || (step < 0 && cur >= end) {
            if guard > 100_000 || shell.exited || shell.goto_target.is_some() {
                break;
            }
            guard += 1;
            let substituted = substitute_for_var(body, var, &cur.to_string());
            rc = dispatch(shell, &substituted);
            cur = cur.saturating_add(step);
        }
        return rc;
    }

    if (flags & FOR_MATCH_PARSE) != 0 {
        return e_for_parse(shell, var, opts.unwrap_or(""), arglist, body);
    }

    let items = split_cmd_tokens(arglist);
    let mut rc = 0;

    if (flags & FOR_MATCH_RECURSE) != 0 {
        let root = opts
            .map(|o| shell.resolve_path(&strip_quotes(o)))
            .unwrap_or_else(|| shell.cwd().to_string());
        let mut dirs = vec![root];
        let mut idx = 0;
        while idx < dirs.len() {
            let cur_dir = dirs[idx].clone();
            idx += 1;
            if let Ok(entries) = shell.fs.list_dir(&cur_dir) {
                for e in entries {
                    if (e.attributes & FILE_ATTRIBUTE_DIRECTORY) != 0 && e.name != "." && e.name != ".." {
                        dirs.push(join_win_path(&cur_dir, &e.name));
                    }
                }
            }
        }
        for dir in dirs {
            for item in &items {
                if item.contains('*') || item.contains('?') {
                    if let Ok(entries) = shell.fs.list_dir(&dir) {
                        for e in entries {
                            let is_dir = (e.attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
                            if ((flags & FOR_MATCH_DIRONLY) != 0) != is_dir {
                                continue;
                            }
                            if wildcard_match(item, &e.name) {
                                let full = join_win_path(&dir, &e.name);
                                let sub = substitute_for_var(body, var, &full);
                                rc = dispatch(shell, &sub);
                            }
                        }
                    }
                } else {
                    let full = join_win_path(&dir, item);
                    let sub = substitute_for_var(body, var, &full);
                    rc = dispatch(shell, &sub);
                }
            }
        }
        return rc;
    }

    for item in items {
        if shell.exited || shell.goto_target.is_some() {
            break;
        }
        if item.contains('*') || item.contains('?') {
            let resolved = shell.resolve_path(&strip_quotes(&item));
            let (dir, pat) = split_dir_and_pattern(&resolved);
            if let Ok(entries) = shell.fs.list_dir(&dir) {
                for e in entries {
                    let is_dir = (e.attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
                    if (flags & FOR_MATCH_DIRONLY) != 0 && !is_dir {
                        continue;
                    }
                    if (flags & FOR_MATCH_DIRONLY) == 0 && is_dir {
                        continue;
                    }
                    if wildcard_match(&pat, &e.name) {
                        let sub = substitute_for_var(body, var, &e.name);
                        rc = dispatch(shell, &sub);
                    }
                }
            }
        } else {
            let sub = substitute_for_var(body, var, &item);
            rc = dispatch(shell, &sub);
        }
    }
    rc
}

// PORT-REF: cmd.exe:cbatch.c:eFor (FOR /F)
fn e_for_parse<F: CmdFs>(
    shell: &mut CmdShell<F>,
    var: char,
    raw_opts: &str,
    arglist: &str,
    body: &Node,
) -> i32 {
    let opts = strip_quotes(raw_opts);
    let mut delims = " \t".to_string();
    let mut skip = 0usize;
    let mut eol = Some(';');
    let mut usebackq = false;

    for part in opts.split_whitespace() {
        if let Some(d) = part.strip_prefix("delims=").or_else(|| part.strip_prefix("DELIMS=")) {
            delims = d.to_string();
        } else if let Some(s) = part.strip_prefix("skip=").or_else(|| part.strip_prefix("SKIP=")) {
            skip = s.parse().unwrap_or(0);
        } else if let Some(e) = part.strip_prefix("eol=").or_else(|| part.strip_prefix("EOL=")) {
            eol = e.chars().next();
        } else if part.eq_ignore_ascii_case("usebackq") {
            usebackq = true;
        }
    }

    let trimmed = arglist.trim();
    let content = if !usebackq && trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
        trimmed[1..trimmed.len() - 1].to_string()
    } else if usebackq && trimmed.starts_with('\'') && trimmed.ends_with('\'') && trimmed.len() >= 2 {
        trimmed[1..trimmed.len() - 1].to_string()
    } else if (!usebackq && trimmed.starts_with('\'') && trimmed.ends_with('\'') && trimmed.len() >= 2)
        || (usebackq && trimmed.starts_with('`') && trimmed.ends_with('`') && trimmed.len() >= 2)
    {
        let cmd = &trimmed[1..trimmed.len() - 1];
        let out = shell.exec_capture_stdout(cmd);
        out
    } else {
        let mut combined = String::new();
        for tok in split_cmd_tokens(trimmed) {
            let p = shell.resolve_path(&strip_quotes(&tok));
            if let Ok(bytes) = shell.fs.read_file(&p) {
                combined.push_str(&String::from_utf8_lossy(&bytes));
                if !combined.ends_with('\n') {
                    combined.push('\n');
                }
            }
        }
        combined
    };

    let mut rc = 0;
    for line in content.lines().skip(skip) {
        if line.is_empty() {
            continue;
        }
        if let Some(ec) = eol {
            if line.starts_with(ec) {
                continue;
            }
        }
        let val = if delims.is_empty() {
            line.to_string()
        } else {
            line.split(|c: char| delims.contains(c))
                .find(|tok| !tok.is_empty())
                .unwrap_or("")
                .to_string()
        };
        if val.is_empty() {
            continue;
        }
        let sub = substitute_for_var(body, var, &val);
        rc = dispatch(shell, &sub);
    }
    rc
}

// PORT-REF: cmd.exe:cbatch.c:SubFor
fn substitute_for_var(node: &Node, var: char, val: &str) -> Node {
    let needle = format!("%{var}");
    let rep = |s: &str| s.replace(&needle, val);
    match node {
        Node::Cmd {
            cmdline,
            argptr,
            rio,
        } => Node::Cmd {
            cmdline: rep(cmdline),
            argptr: rep(argptr),
            rio: rio
                .iter()
                .map(|r| super::parser::RedirElem {
                    handle: r.handle,
                    op: r.op,
                    target: rep(&r.target),
                })
                .collect(),
        },
        Node::Rem { argptr } => Node::Rem {
            argptr: rep(argptr),
        },
        Node::Help { topic } => Node::Help {
            topic: topic.clone(),
        },
        Node::ComSep { lhs, rhs, is_lf } => Node::ComSep {
            lhs: Box::new(substitute_for_var(lhs, var, val)),
            rhs: Box::new(substitute_for_var(rhs, var, val)),
            is_lf: *is_lf,
        },
        Node::Or { lhs, rhs } => Node::Or {
            lhs: Box::new(substitute_for_var(lhs, var, val)),
            rhs: Box::new(substitute_for_var(rhs, var, val)),
        },
        Node::And { lhs, rhs } => Node::And {
            lhs: Box::new(substitute_for_var(lhs, var, val)),
            rhs: Box::new(substitute_for_var(rhs, var, val)),
        },
        Node::Pipe { lhs, rhs } => Node::Pipe {
            lhs: Box::new(substitute_for_var(lhs, var, val)),
            rhs: Box::new(substitute_for_var(rhs, var, val)),
        },
        Node::Paren { inner, rio } => Node::Paren {
            inner: Box::new(substitute_for_var(inner, var, val)),
            rio: rio.clone(),
        },
        Node::Silent { inner, rio } => Node::Silent {
            inner: Box::new(substitute_for_var(inner, var, val)),
            rio: rio.clone(),
        },
        Node::If {
            cond,
            ifbody,
            elsebody,
        } => Node::If {
            cond: substitute_for_cond(cond, &needle, val),
            ifbody: Box::new(substitute_for_var(ifbody, var, val)),
            elsebody: elsebody
                .as_ref()
                .map(|e| Box::new(substitute_for_var(e, var, val))),
        },
        Node::For {
            var: v2,
            flags,
            opts,
            arglist,
            body,
        } => Node::For {
            var: *v2,
            flags: *flags,
            opts: opts.as_ref().map(|o| rep(o)),
            arglist: rep(arglist),
            body: Box::new(substitute_for_var(body, var, val)),
        },
    }
}

fn substitute_for_cond(cond: &IfCond, needle: &str, val: &str) -> IfCond {
    match cond {
        IfCond::Not(inner) => IfCond::Not(Box::new(substitute_for_cond(inner, needle, val))),
        IfCond::ErrorLevel(s) => IfCond::ErrorLevel(s.replace(needle, val)),
        IfCond::CmdExtVersion(s) => IfCond::CmdExtVersion(s.replace(needle, val)),
        IfCond::Defined(s) => IfCond::Defined(s.replace(needle, val)),
        IfCond::Exist(s) => IfCond::Exist(s.replace(needle, val)),
        IfCond::StrCmp {
            lhs,
            rhs,
            ignore_case,
        } => IfCond::StrCmp {
            lhs: lhs.replace(needle, val),
            rhs: rhs.replace(needle, val),
            ignore_case: *ignore_case,
        },
        IfCond::GenCmp {
            lhs,
            rhs,
            op,
            ignore_case,
        } => IfCond::GenCmp {
            lhs: lhs.replace(needle, val),
            rhs: rhs.replace(needle, val),
            op: *op,
            ignore_case: *ignore_case,
        },
    }
}

// PORT-REF: cmd.exe:cbatch.c:eGoto
pub fn e_goto<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let label = args.trim().trim_start_matches(':');
    if label.is_empty() {
        shell.write_stderr("The system cannot find the batch label specified.\r\n");
        return 1;
    }
    shell.goto_target = Some(label.to_string());
    0
}

// PORT-REF: cmd.exe:cbatch.c:eCall
pub fn e_call<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let trimmed = args.trim();
    if trimmed.is_empty() {
        return 0;
    }
    if let Some(rest) = trimmed.strip_prefix(':') {
        let mut parts = rest.splitn(2, char::is_whitespace);
        let label = parts.next().unwrap_or("");
        let call_args = parts.next().unwrap_or("").trim();
        return shell.call_batch_label(label, call_args);
    }
    // Re-parse and execute command line with one extra expansion pass (cbatch.c:eCall).
    let res = shell.execute_line_internal(trimmed);
    res
}

// PORT-REF: cmd.exe:cbatch.c:eShift
pub fn e_shift<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let start_idx = if let Some(rest) = args.trim().strip_prefix('/') {
        rest.parse::<usize>().unwrap_or(0)
    } else {
        0
    };
    if start_idx < shell.batch_args.len() {
        shell.batch_args.remove(start_idx);
    }
    0
}

// PORT-REF: cmd.exe:cbatch.c:eSetlocal
pub fn e_setlocal<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    shell.push_local_state();
    for tok in args.split_whitespace() {
        if tok.eq_ignore_ascii_case("ENABLEEXTENSIONS") {
            shell.extensions = true;
        } else if tok.eq_ignore_ascii_case("DISABLEEXTENSIONS") {
            shell.extensions = false;
        } else if tok.eq_ignore_ascii_case("ENABLEDELAYEDEXPANSION") {
            shell.delayed_expansion = true;
        } else if tok.eq_ignore_ascii_case("DISABLEDELAYEDEXPANSION") {
            shell.delayed_expansion = false;
        }
    }
    0
}

// PORT-REF: cmd.exe:cbatch.c:eEndlocal
pub fn e_endlocal<F: CmdFs>(shell: &mut CmdShell<F>, _args: &str) -> i32 {
    shell.pop_local_state();
    0
}

// ============================================================================
// Remaining builtins: EXIT, HELP, ASSOC, FTYPE, PUSHD, POPD, VERIFY, PAUSE, BREAK
// ============================================================================

// PORT-REF: cmd.exe:cother.c:eExit
pub fn e_exit<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let mut parts = args.split_whitespace().peekable();
    let mut batch_only = false;
    if parts
        .peek()
        .map(|s| s.eq_ignore_ascii_case("/B"))
        .unwrap_or(false)
    {
        batch_only = true;
        parts.next();
    }
    let code = parts
        .next()
        .and_then(|s| s.parse::<i32>().ok())
        .unwrap_or(shell.last_ret_code);

    if batch_only && shell.in_batch_file {
        shell.goto_target = Some("EOF".to_string());
    } else {
        shell.exited = true;
    }
    shell.exit_code = code;
    code
}

// PORT-REF: cmd.exe:cmd.c:eSpecialHelp
pub fn e_help<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let topic = args.trim();
    if topic.is_empty() {
        shell.write_stdout("For more information on a specific command, type HELP command-name\r\n");
        for entry in cmd_table::<F>() {
            shell.write_stdout(&format!("{:<14}{}\r\n", entry.name, entry.help));
        }
        for entry in sys_cmd_table::<F>() {
            shell.write_stdout(&format!("{:<14}{}\r\n", entry.name, entry.help));
        }
        return 0;
    }

    for entry in cmd_table::<F>() {
        if entry.name.eq_ignore_ascii_case(topic) {
            shell.write_stdout(&format!("{}\r\n", entry.help));
            return 0;
        }
    }
    for entry in sys_cmd_table::<F>() {
        if entry.name.eq_ignore_ascii_case(topic) {
            shell.write_stdout(&format!("{}\r\n", entry.help));
            return 0;
        }
    }
    if topic.eq_ignore_ascii_case("IF") {
        shell.write_stdout("Performs conditional processing in batch programs.\r\n");
        return 0;
    }
    if topic.eq_ignore_ascii_case("FOR") {
        shell.write_stdout("Runs a specified command for each file in a set of files.\r\n");
        return 0;
    }
    if topic.eq_ignore_ascii_case("REM") {
        shell.write_stdout("Records comments (remarks) in a batch file or CONFIG.SYS.\r\n");
        return 0;
    }

    shell.write_stderr(&format!(
        "This command is not supported by the help utility.  Try \"{topic} /?\".\r\n"
    ));
    1
}

// PORT-REF: cmd.exe:cext.c:eAssoc
pub fn e_assoc<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let trimmed = args.trim();
    if trimmed.is_empty() {
        for (ext, ftype) in &shell.assocs {
            shell.stdout.push_str(&format!("{ext}={ftype}\r\n"));
        }
        return 0;
    }
    if let Some(eq) = trimmed.find('=') {
        let ext = trimmed[..eq].trim().to_ascii_lowercase();
        let ftype = trimmed[eq + 1..].trim();
        if ftype.is_empty() {
            shell.assocs.remove(&ext);
        } else {
            shell.assocs.insert(ext.clone(), ftype.to_string());
            shell.write_stdout(&format!("{ext}={ftype}\r\n"));
        }
        return 0;
    }
    let key = trimmed.to_ascii_lowercase();
    if let Some(ftype) = shell.assocs.get(&key).cloned() {
        shell.write_stdout(&format!("{key}={ftype}\r\n"));
        0
    } else {
        shell.write_stderr(&format!(
            "File association not found for extension {trimmed}\r\n"
        ));
        1
    }
}

// PORT-REF: cmd.exe:cext.c:eFType
pub fn e_ftype<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let trimmed = args.trim();
    if trimmed.is_empty() {
        for (ft, cmd) in &shell.ftypes {
            shell.stdout.push_str(&format!("{ft}={cmd}\r\n"));
        }
        return 0;
    }
    if let Some(eq) = trimmed.find('=') {
        let ft = trimmed[..eq].trim().to_string();
        let cmd = trimmed[eq + 1..].trim();
        if cmd.is_empty() {
            shell.ftypes.remove(&ft);
        } else {
            shell.ftypes.insert(ft.clone(), cmd.to_string());
            shell.write_stdout(&format!("{ft}={cmd}\r\n"));
        }
        return 0;
    }
    if let Some((ft, cmd)) = shell
        .ftypes
        .iter()
        .find(|(ft, _)| ft.eq_ignore_ascii_case(trimmed))
        .map(|(ft, cmd)| (ft.clone(), cmd.clone()))
    {
        shell.write_stdout(&format!("{ft}={cmd}\r\n"));
        return 0;
    }
    shell.write_stderr(&format!(
        "File type '{trimmed}' not found or no open command associated with it.\r\n"
    ));
    1
}

// PORT-REF: cmd.exe:cpath.c:ePushDir
pub fn e_pushd<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let trimmed = args.trim();
    if trimmed.is_empty() {
        for dir in shell.dir_stack.iter().rev() {
            shell.stdout.push_str(&format!("{dir}\r\n"));
        }
        return 0;
    }
    let target = shell.resolve_path(&strip_quotes(trimmed));
    if !shell.fs.is_dir(&target) {
        shell.write_stderr("The system cannot find the path specified.\r\n");
        return 1;
    }
    let prev = shell.cwd().to_string();
    shell.dir_stack.push(prev);
    shell.set_cwd(target);
    0
}

// PORT-REF: cmd.exe:cpath.c:ePopDir
pub fn e_popd<F: CmdFs>(shell: &mut CmdShell<F>, _args: &str) -> i32 {
    if let Some(prev) = shell.dir_stack.pop() {
        shell.set_cwd(prev);
    }
    0
}

// PORT-REF: cmd.exe:cother.c:eVerify
pub fn e_verify<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let trimmed = args.trim();
    if trimmed.is_empty() {
        let st = if shell.verify_on { "on" } else { "off" };
        shell.write_stdout(&format!("VERIFY is {st}.\r\n"));
        0
    } else if trimmed.eq_ignore_ascii_case("ON") {
        shell.verify_on = true;
        0
    } else if trimmed.eq_ignore_ascii_case("OFF") {
        shell.verify_on = false;
        0
    } else {
        shell.write_stderr("An incorrect parameter was\r\nentered for the command.\r\n");
        1
    }
}

// PORT-REF: cmd.exe:cbatch.c:ePause
pub fn e_pause<F: CmdFs>(shell: &mut CmdShell<F>, _args: &str) -> i32 {
    shell.write_stdout("Press any key to continue . . . ");
    0
}

// PORT-REF: cmd.exe:cbatch.c:eBreak
pub fn e_break<F: CmdFs>(_shell: &mut CmdShell<F>, _args: &str) -> i32 {
    0
}

// ============================================================================
// Built-in Windows system utilities (ipconfig, tasklist, whoami, hostname)
// ============================================================================

// PORT-REF: ipconfig.exe:ipconfig.c:DisplayInterfaceInfo
pub fn e_ipconfig<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let tokens = split_cmd_tokens(args);
    let mut show_all = false;
    for tok in &tokens {
        if tok.eq_ignore_ascii_case("/all") {
            show_all = true;
        } else if tok.eq_ignore_ascii_case("/flushdns") {
            shell.write_stdout(
                "\r\nWindows IP Configuration\r\n\r\nSuccessfully flushed the DNS Resolver Cache.\r\n",
            );
            return 0;
        } else if tok.eq_ignore_ascii_case("/release") {
            shell.write_stdout(
                "\r\nWindows IP Configuration\r\n\r\nEthernet adapter Local Area Connection:\r\n\r\n        Connection-specific DNS Suffix  . : \r\n        IP Address. . . . . . . . . . . . : 0.0.0.0\r\n        Subnet Mask . . . . . . . . . . . : 0.0.0.0\r\n        Default Gateway . . . . . . . . . : \r\n",
            );
            return 0;
        } else if tok.eq_ignore_ascii_case("/renew") {
            // Fall through to display renewed lease below.
        } else {
            shell.write_stderr(&format!(
                "\r\nError: unrecognized or incomplete command line ({tok}).\r\n"
            ));
            return 1;
        }
    }

    let host = shell
        .get_env_raw("COMPUTERNAME")
        .unwrap_or_else(|| "VIBEOS-PC".to_string());

    shell.write_stdout("\r\nWindows IP Configuration\r\n\r\n");
    if show_all {
        shell.write_stdout(&format!(
            "        Host Name . . . . . . . . . . . . : {host}\r\n\
             \x20       Primary Dns Suffix  . . . . . . . : \r\n\
             \x20       Node Type . . . . . . . . . . . . : Hybrid\r\n\
             \x20       IP Routing Enabled. . . . . . . . : No\r\n\
             \x20       WINS Proxy Enabled. . . . . . . . : No\r\n\r\n\
             Ethernet adapter Local Area Connection:\r\n\r\n\
             \x20       Connection-specific DNS Suffix  . : localdomain\r\n\
             \x20       Description . . . . . . . . . . . : Intel(R) PRO/1000 MT Network Connection\r\n\
             \x20       Physical Address. . . . . . . . . : 00-15-5D-01-02-03\r\n\
             \x20       Dhcp Enabled. . . . . . . . . . . : Yes\r\n\
             \x20       Autoconfiguration Enabled . . . . : Yes\r\n\
             \x20       IP Address. . . . . . . . . . . . : 10.0.2.15\r\n\
             \x20       Subnet Mask . . . . . . . . . . . : 255.255.255.0\r\n\
             \x20       Default Gateway . . . . . . . . . : 10.0.2.2\r\n\
             \x20       DHCP Server . . . . . . . . . . . : 10.0.2.2\r\n\
             \x20       DNS Servers . . . . . . . . . . . : 10.0.2.3\r\n"
        ));
    } else {
        shell.write_stdout(
            "Ethernet adapter Local Area Connection:\r\n\r\n\
             \x20       Connection-specific DNS Suffix  . : localdomain\r\n\
             \x20       IP Address. . . . . . . . . . . . : 10.0.2.15\r\n\
             \x20       Subnet Mask . . . . . . . . . . . : 255.255.255.0\r\n\
             \x20       Default Gateway . . . . . . . . . : 10.0.2.2\r\n",
        );
    }
    0
}

// PORT-REF: tasklist.exe:tasklist.cpp:DisplayTasks
pub fn e_tasklist<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let tokens = split_cmd_tokens(args);
    let mut no_header = false;
    let mut format_mode = "TABLE";
    let mut filter_image: Option<String> = None;
    let mut filter_pid: Option<u32> = None;
    let mut i = 0usize;
    while i < tokens.len() {
        let tok = &tokens[i];
        if tok.eq_ignore_ascii_case("/NH") {
            no_header = true;
        } else if tok.eq_ignore_ascii_case("/FO") && i + 1 < tokens.len() {
            i += 1;
            let fmt = strip_quotes(&tokens[i]).to_ascii_uppercase();
            format_mode = match fmt.as_str() {
                "CSV" => "CSV",
                "LIST" => "LIST",
                "TABLE" => "TABLE",
                _ => {
                    shell.write_stderr(&format!(
                        "ERROR: Invalid argument/option - '{}'.\r\n",
                        tokens[i]
                    ));
                    return 1;
                }
            };
        } else if tok.eq_ignore_ascii_case("/FI") && i + 1 < tokens.len() {
            i += 1;
            let expr = strip_quotes(&tokens[i]);
            let parts: Vec<&str> = expr.split_whitespace().collect();
            if parts.len() >= 3 && parts[1].eq_ignore_ascii_case("EQ") {
                let key = parts[0].to_ascii_uppercase();
                let val = parts[2..].join(" ");
                if key == "IMAGENAME" {
                    filter_image = Some(val);
                } else if key == "PID" {
                    filter_pid = val.parse::<u32>().ok();
                }
            }
        }
        i += 1;
    }

    let procs: Vec<_> = shell
        .processes
        .iter()
        .filter(|p| {
            if let Some(ref img) = filter_image {
                if !wildcard_match(img, &p.image_name) {
                    return false;
                }
            }
            if let Some(pid) = filter_pid {
                if p.pid != pid {
                    return false;
                }
            }
            true
        })
        .cloned()
        .collect();

    if procs.is_empty() {
        shell.write_stdout("INFO: No tasks are running which match the specified criteria.\r\n");
        return 0;
    }

    match format_mode {
        "CSV" => {
            if !no_header {
                shell.write_stdout(
                    "\"Image Name\",\"PID\",\"Session Name\",\"Session#\",\"Mem Usage\"\r\n",
                );
            }
            for p in &procs {
                let mem = format!("{} K", format_thousands(p.mem_kb));
                shell.write_stdout(&format!(
                    "\"{}\",\"{}\",\"{}\",\"{}\",\"{}\"\r\n",
                    p.image_name, p.pid, p.session_name, p.session_num, mem
                ));
            }
        }
        "LIST" => {
            for p in &procs {
                let mem = format!("{} K", format_thousands(p.mem_kb));
                shell.write_stdout(&format!(
                    "\r\nImage Name:   {}\r\n\
                     PID:          {}\r\n\
                     Session Name: {}\r\n\
                     Session#:     {}\r\n\
                     Mem Usage:    {}\r\n",
                    p.image_name, p.pid, p.session_name, p.session_num, mem
                ));
            }
        }
        _ => {
            if !no_header {
                shell.write_stdout(
                    "\r\nImage Name                   PID Session Name     Session#    Mem Usage\r\n\
                     ========================= ====== ================ ======== ============\r\n",
                );
            }
            for p in &procs {
                let mem = format!("{} K", format_thousands(p.mem_kb));
                shell.write_stdout(&format!(
                    "{:<25} {:>6} {:<16} {:>8} {:>12}\r\n",
                    p.image_name, p.pid, p.session_name, p.session_num, mem
                ));
            }
        }
    }
    0
}

// PORT-REF: taskkill.exe:taskkill.cpp:TerminateTasks
pub fn e_taskkill<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let tokens = split_cmd_tokens(args);
    let mut target_pid: Option<u32> = None;
    let mut target_im: Option<String> = None;
    let mut i = 0usize;
    while i < tokens.len() {
        let tok = &tokens[i];
        if tok.eq_ignore_ascii_case("/PID") && i + 1 < tokens.len() {
            target_pid = strip_quotes(&tokens[i + 1]).parse::<u32>().ok();
            i += 2;
        } else if tok.eq_ignore_ascii_case("/IM") && i + 1 < tokens.len() {
            target_im = Some(strip_quotes(&tokens[i + 1]).to_string());
            i += 2;
        } else {
            i += 1;
        }
    }
    if target_pid.is_none() && target_im.is_none() {
        shell.write_stderr("ERROR: Invalid syntax. Specify /PID or /IM.\r\n");
        return 1;
    }

    let mut killed = Vec::new();
    let mut denied = false;
    shell.processes.retain(|p| {
        let hit = target_pid.map(|pid| p.pid == pid).unwrap_or(false)
            || target_im
                .as_ref()
                .map(|im| wildcard_match(im, &p.image_name))
                .unwrap_or(false);
        if hit {
            if p.pid <= 4 {
                denied = true;
                true
            } else {
                killed.push((p.image_name.clone(), p.pid));
                false
            }
        } else {
            true
        }
    });

    if denied {
        shell.write_stderr("ERROR: Access is denied.\r\n");
        return 1;
    }
    if killed.is_empty() {
        shell.write_stderr("ERROR: The process was not found.\r\n");
        return 128;
    }
    for (name, pid) in killed {
        shell.write_stdout(&format!(
            "SUCCESS: Terminated process \"{name}\" with PID {pid}.\r\n"
        ));
    }
    0
}

// PORT-REF: whoami.exe:whoami.c:wmain
pub fn e_whoami<F: CmdFs>(shell: &mut CmdShell<F>, args: &str) -> i32 {
    let domain = shell
        .get_env_raw("USERDOMAIN")
        .or_else(|| shell.get_env_raw("COMPUTERNAME"))
        .unwrap_or_else(|| "VIBEOS-PC".to_string());
    let user = shell
        .get_env_raw("USERNAME")
        .unwrap_or_else(|| "Administrator".to_string());
    let qualified = format!(
        "{}\\{}",
        domain.to_ascii_lowercase(),
        user.to_ascii_lowercase()
    );

    let tokens = split_cmd_tokens(args);
    if tokens.iter().any(|t| t.eq_ignore_ascii_case("/USER") || t.eq_ignore_ascii_case("/ALL")) {
        shell.write_stdout(
            "\r\nUSER INFORMATION\r\n----------------\r\n\r\n\
             User Name                    SID\r\n\
             ============================ ============================================\r\n",
        );
        shell.write_stdout(&format!(
            "{qualified:<28} S-1-5-21-1234567890-1234567890-1234567890-500\r\n"
        ));
        return 0;
    }

    shell.write_stdout(&format!("{qualified}\r\n"));
    0
}

// PORT-REF: hostname.exe:hostname.c:main
pub fn e_hostname<F: CmdFs>(shell: &mut CmdShell<F>, _args: &str) -> i32 {
    let host = shell
        .get_env_raw("COMPUTERNAME")
        .unwrap_or_else(|| "VIBEOS-PC".to_string());
    shell.write_stdout(&format!("{host}\r\n"));
    0
}

// ============================================================================
// Shared path & token helpers
// ============================================================================

pub fn split_cmd_tokens(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;

    for c in input.chars() {
        match c {
            '"' => {
                in_quotes = !in_quotes;
                cur.push(c);
            }
            ' ' | '\t' | ',' | ';' if !in_quotes => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            '/' if !in_quotes && !cur.is_empty() => {
                out.push(std::mem::take(&mut cur));
                cur.push('/');
            }
            _ => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

pub fn split_dir_and_pattern(resolved: &str) -> (String, String) {
    if let Some(idx) = resolved.rfind('\\') {
        let dir = if idx <= 2 {
            format!("{}\\", &resolved[..2])
        } else {
            resolved[..idx].to_string()
        };
        let pat = resolved[idx + 1..].to_string();
        (dir, if pat.is_empty() { "*".to_string() } else { pat })
    } else {
        (resolved.to_string(), "*".to_string())
    }
}

pub fn join_win_path(base: &str, child: &str) -> String {
    if base.ends_with('\\') {
        format!("{base}{child}")
    } else {
        format!("{base}\\{child}")
    }
}
