use std::collections::BTreeSet;

use super::{AclEntry, AdminEnv, CliOutput, FileAttrs, Vfs};

pub fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let t: Vec<char> = text.to_ascii_lowercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_idx, mut match_idx) = (None, 0usize);

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn parse_sid_perm(spec: &str) -> Option<(String, String, bool)> {
    // Supports "User:(F)" or "User:F" or "User:(OI)(CI)F"
    let (sid, perm_raw) = spec.split_once(':')?;
    let mut replace = false;
    let perm_clean = if let Some(rest) = perm_raw.strip_prefix('r').or_else(|| perm_raw.strip_prefix('R')) {
        if rest.starts_with('(') || rest.starts_with(':') {
            replace = true;
            rest.trim_start_matches(':')
        } else {
            perm_raw
        }
    } else {
        perm_raw
    };
    let perm = perm_clean.trim_matches(|c| c == '(' || c == ')').to_string();
    Some((sid.to_string(), perm, replace))
}

fn format_acl_display(path: &str, entries: &[AclEntry]) -> String {
    let mut out = String::new();
    for (idx, e) in entries.iter().enumerate() {
        let prefix = if idx == 0 {
            format!("{} ", path)
        } else {
            " ".repeat(path.len() + 1)
        };
        let inh = if e.inherited { "(I)" } else { "" };
        let kind = if e.allow { "" } else { "(DENY)" };
        out.push_str(&format!("{}{}:{}{}({})\n", prefix, e.sid, inh, kind, e.perm));
    }
    if entries.is_empty() {
        out.push_str(&format!("{} (no explicit or inherited ACEs)\n", path));
    }
    out
}

pub fn run_icacls(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        return CliOutput::err(
            1,
            "Usage: icacls <name> [/grant Sid:perm] [/deny Sid:perm] [/remove Sid] [/inheritance:e|d|r] [/save aclfile] [/restore aclfile]\n"
                .to_string(),
        );
    }

    let target_raw = args[0];
    let target = env.resolve_path(target_raw);

    // Check /restore early because target is the directory containing restored paths
    if args.len() >= 3 && args[1].eq_ignore_ascii_case("/restore") {
        let acl_file = env.resolve_path(args[2]);
        let Some(bytes) = env.vfs.read_file(&acl_file) else {
            return CliOutput::err(
                2,
                format!("{}: The system cannot find the file specified.\n", acl_file),
            );
        };
        let text = String::from_utf8_lossy(bytes).into_owned();
        let mut restored = 0usize;
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some((path_part, rest)) = trimmed.split_once('|') {
                let full_path = if path_part.contains(':') {
                    Vfs::normalize_path(path_part)
                } else {
                    Vfs::join_path(&target, path_part)
                };
                let mut parts = rest.split('|');
                let inh = parts.next().unwrap_or("1") == "1";
                let mut entries = Vec::new();
                for ace in parts {
                    let fields: Vec<&str> = ace.split(';').collect();
                    if fields.len() == 4 {
                        entries.push(AclEntry {
                            sid: fields[0].to_string(),
                            perm: fields[1].to_string(),
                            allow: fields[2] == "A",
                            inherited: fields[3] == "I",
                        });
                    }
                }
                if let Some(acl) = env.vfs.get_acl_mut(&full_path) {
                    acl.inheritance_enabled = inh;
                    acl.entries = entries;
                    restored += 1;
                }
            }
        }
        return CliOutput::ok(format!(
            "Successfully processed {} files; Failed processing 0 files\n",
            restored
        ));
    }

    if !env.vfs.exists(&target) {
        return CliOutput::err(
            2,
            format!("{}: The system cannot find the file specified.\n", target),
        );
    }

    if args.len() == 1 {
        let entries = env
            .vfs
            .get_acl(&target)
            .map(|a| a.entries.clone())
            .unwrap_or_default();
        let mut out = format_acl_display(&target, &entries);
        out.push_str("\nSuccessfully processed 1 files; Failed processing 0 files\n");
        return CliOutput::ok(out);
    }

    let mut i = 1;
    let mut processed = 0usize;
    let mut out = String::new();

    while i < args.len() {
        let opt = args[i].to_ascii_lowercase();
        if opt == "/grant" || opt == "/grant:r" {
            let force_replace = opt == "/grant:r";
            let Some(spec) = args.get(i + 1) else {
                return CliOutput::err(1, "Invalid /grant parameter.\n".to_string());
            };
            let Some((sid, perm, spec_replace)) = parse_sid_perm(spec) else {
                return CliOutput::err(1, format!("Invalid permission syntax: {}\n", spec));
            };
            if let Some(acl) = env.vfs.get_acl_mut(&target) {
                if force_replace || spec_replace {
                    acl.entries
                        .retain(|e| !(e.sid.eq_ignore_ascii_case(&sid) && e.allow));
                }
                acl.entries.push(AclEntry {
                    sid,
                    perm,
                    allow: true,
                    inherited: false,
                });
                processed += 1;
            }
            i += 2;
        } else if opt == "/deny" {
            let Some(spec) = args.get(i + 1) else {
                return CliOutput::err(1, "Invalid /deny parameter.\n".to_string());
            };
            let Some((sid, perm, _)) = parse_sid_perm(spec) else {
                return CliOutput::err(1, format!("Invalid permission syntax: {}\n", spec));
            };
            if let Some(acl) = env.vfs.get_acl_mut(&target) {
                acl.entries.insert(
                    0,
                    AclEntry {
                        sid,
                        perm,
                        allow: false,
                        inherited: false,
                    },
                );
                processed += 1;
            }
            i += 2;
        } else if opt == "/remove" || opt == "/remove:g" || opt == "/remove:d" {
            let Some(sid) = args.get(i + 1) else {
                return CliOutput::err(1, "Invalid /remove parameter.\n".to_string());
            };
            if let Some(acl) = env.vfs.get_acl_mut(&target) {
                acl.entries.retain(|e| {
                    if !e.sid.eq_ignore_ascii_case(sid) {
                        return true;
                    }
                    match opt.as_str() {
                        "/remove:g" => !e.allow,
                        "/remove:d" => e.allow,
                        _ => false,
                    }
                });
                processed += 1;
            }
            i += 2;
        } else if let Some(mode) = opt.strip_prefix("/inheritance:") {
            if let Some(acl) = env.vfs.get_acl_mut(&target) {
                match mode {
                    "e" => {
                        acl.inheritance_enabled = true;
                    }
                    "d" => {
                        acl.inheritance_enabled = false;
                        for e in &mut acl.entries {
                            e.inherited = false;
                        }
                    }
                    "r" => {
                        acl.inheritance_enabled = false;
                        acl.entries.retain(|e| !e.inherited);
                    }
                    other => {
                        return CliOutput::err(
                            1,
                            format!("Invalid inheritance mode: {}\n", other),
                        );
                    }
                }
                processed += 1;
            }
            i += 1;
        } else if opt == "/save" {
            let Some(acl_file_raw) = args.get(i + 1) else {
                return CliOutput::err(1, "Invalid /save parameter.\n".to_string());
            };
            let acl_file = env.resolve_path(acl_file_raw);
            let mut dump = String::new();
            if let Some(acl) = env.vfs.get_acl(&target) {
                let inh_flag = if acl.inheritance_enabled { "1" } else { "0" };
                let aces: Vec<String> = acl
                    .entries
                    .iter()
                    .map(|e| {
                        format!(
                            "{};{};{};{}",
                            e.sid,
                            e.perm,
                            if e.allow { "A" } else { "D" },
                            if e.inherited { "I" } else { "E" }
                        )
                    })
                    .collect();
                dump.push_str(&format!("{}|{}|{}\n", target, inh_flag, aces.join("|")));
            }
            env.vfs.write_file(&acl_file, dump.as_bytes());
            processed += 1;
            i += 2;
        } else {
            i += 1;
        }
    }

    out.push_str(&format!("processed file: {}\n", target));
    out.push_str(&format!(
        "Successfully processed {} files; Failed processing 0 files\n",
        processed.max(1)
    ));
    CliOutput::ok(out)
}

pub fn run_robocopy(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    if args.len() < 2 {
        return CliOutput {
            exit_code: 16,
            stdout: String::new(),
            stderr: "ERROR : No Destination Directory Specified.\nUsage: ROBOCOPY source destination [file ...] [options]\n".to_string(),
        };
    }

    let src = env.resolve_path(args[0]);
    let dst = env.resolve_path(args[1]);

    if !env.vfs.is_dir(&src) {
        return CliOutput {
            exit_code: 16,
            stdout: String::new(),
            stderr: format!("ERROR 2 (0x00000002) Accessing Source Directory {}\nThe system cannot find the file specified.\n", src),
        };
    }

    let mut include_subdirs = false;
    let mut include_empty = false;
    let mut mirror = false;
    let mut list_only = false;
    let mut file_patterns: Vec<String> = Vec::new();
    let mut exclude_files: Vec<String> = Vec::new();
    let mut exclude_dirs: Vec<String> = Vec::new();

    let mut i = 2;
    while i < args.len() {
        let up = args[i].to_ascii_uppercase();
        match up.as_str() {
            "/E" => {
                include_subdirs = true;
                include_empty = true;
                i += 1;
            }
            "/S" => {
                include_subdirs = true;
                i += 1;
            }
            "/MIR" => {
                include_subdirs = true;
                include_empty = true;
                mirror = true;
                i += 1;
            }
            "/L" => {
                list_only = true;
                i += 1;
            }
            "/XF" => {
                i += 1;
                while i < args.len() && !args[i].starts_with('/') {
                    exclude_files.push(args[i].to_string());
                    i += 1;
                }
            }
            "/XD" => {
                i += 1;
                while i < args.len() && !args[i].starts_with('/') {
                    exclude_dirs.push(args[i].to_string());
                    i += 1;
                }
            }
            _ if up.starts_with('/') => {
                i += 1;
            }
            _ => {
                file_patterns.push(args[i].to_string());
                i += 1;
            }
        }
    }
    if file_patterns.is_empty() {
        file_patterns.push("*".to_string());
    }

    if !list_only {
        env.vfs.ensure_dir(&dst);
    }

    let mut dirs_total = 0usize;
    let mut dirs_copied = 0usize;
    let mut dirs_skipped = 0usize;
    let mut dirs_extras = 0usize;
    let mut files_total = 0usize;
    let mut files_copied = 0usize;
    let mut files_skipped = 0usize;
    let mut files_extras = 0usize;
    let mut bytes_copied = 0usize;
    let mut log = String::new();

    let src_prefix = format!("{}\\", src.trim_end_matches('\\'));
    let src_entries = env.vfs.list_subtree(&src);

    let mut valid_dst_paths: BTreeSet<String> = BTreeSet::new();
    valid_dst_paths.insert(dst.to_ascii_lowercase());

    // Collect directories and files from source
    for entry_path in &src_entries {
        if entry_path.eq_ignore_ascii_case(&src) {
            dirs_total += 1;
            continue;
        }
        let rel = match entry_path.get(src_prefix.len()..) {
            Some(r) => r,
            None => continue,
        };
        let depth = rel.matches('\\').count();
        let is_dir = env.vfs.is_dir(entry_path);

        if depth > 0 && !include_subdirs {
            continue;
        }
        if is_dir && !include_subdirs {
            continue;
        }

        // Check /XD exclusions against any path segment
        let segments: Vec<&str> = rel.split('\\').collect();
        let dir_excluded = segments.iter().enumerate().any(|(idx, seg)| {
            let is_seg_dir = is_dir || idx + 1 < segments.len();
            is_seg_dir && exclude_dirs.iter().any(|xd| wildcard_match(xd, seg))
        });
        if dir_excluded {
            if is_dir {
                dirs_skipped += 1;
            }
            continue;
        }

        let target_path = Vfs::join_path(&dst, rel);
        if is_dir {
            dirs_total += 1;
            if include_empty || env.vfs.has_files_under(entry_path) {
                valid_dst_paths.insert(target_path.to_ascii_lowercase());
                if !env.vfs.is_dir(&target_path) {
                    dirs_copied += 1;
                    log.push_str(&format!("\tNew Dir   \t{}\n", target_path));
                    if !list_only {
                        env.vfs.ensure_dir(&target_path);
                    }
                } else {
                    dirs_skipped += 1;
                }
            }
        } else {
            let fname = segments.last().copied().unwrap_or(rel);
            let included = file_patterns.iter().any(|p| wildcard_match(p, fname));
            let excluded = exclude_files.iter().any(|xf| wildcard_match(xf, fname));
            if !included || excluded {
                files_skipped += 1;
                continue;
            }
            files_total += 1;
            valid_dst_paths.insert(target_path.to_ascii_lowercase());
            let src_bytes = env.vfs.read_file(entry_path).unwrap_or(&[]).to_vec();
            let same = env
                .vfs
                .read_file(&target_path)
                .map(|b| b == src_bytes.as_slice())
                .unwrap_or(false);
            if same {
                files_skipped += 1;
            } else {
                files_copied += 1;
                bytes_copied += src_bytes.len();
                log.push_str(&format!("\tNew File  \t{:>10}\t{}\n", src_bytes.len(), rel));
                if !list_only {
                    env.vfs.write_file(&target_path, &src_bytes);
                }
            }
        }
    }

    // Handle /MIR extra deletion or detection
    if env.vfs.is_dir(&dst) {
        let dst_prefix = format!("{}\\", dst.trim_end_matches('\\'));
        let dst_entries = env.vfs.list_subtree(&dst);
        let mut to_remove = Vec::new();
        for entry_path in dst_entries {
            if entry_path.eq_ignore_ascii_case(&dst) {
                continue;
            }
            let rel = match entry_path.get(dst_prefix.len()..) {
                Some(r) => r,
                None => continue,
            };
            if !include_subdirs && rel.contains('\\') {
                continue;
            }
            if !valid_dst_paths.contains(&entry_path.to_ascii_lowercase()) {
                if env.vfs.is_dir(&entry_path) {
                    dirs_extras += 1;
                    log.push_str(&format!("\t*EXTRA Dir\t{}\n", entry_path));
                } else {
                    files_extras += 1;
                    log.push_str(&format!("\t*EXTRA File\t{}\n", entry_path));
                }
                if mirror && !list_only {
                    to_remove.push(entry_path);
                }
            }
        }
        // Remove deepest paths first
        to_remove.sort_by(|a, b| b.len().cmp(&a.len()));
        for p in to_remove {
            env.vfs.remove_path(&p);
        }
    }

    // Authentic Robocopy exit code bitmask:
    // 0 = No files copied, no extras
    // 1 = One or more files copied successfully
    // 2 = Extra files or directories detected
    let mut exit_code = 0i32;
    if files_copied > 0 || dirs_copied > 0 {
        exit_code |= 1;
    }
    if files_extras > 0 || dirs_extras > 0 {
        exit_code |= 2;
    }

    let mut out = String::new();
    out.push_str("-------------------------------------------------------------------------------\n");
    out.push_str("   ROBOCOPY     ::     Robust File Copy for Windows\n");
    out.push_str("-------------------------------------------------------------------------------\n\n");
    out.push_str(&format!("   Source : {}\\\n", src));
    out.push_str(&format!("     Dest : {}\\\n\n", dst));
    out.push_str(&format!("    Files : {}\n", file_patterns.join(" ")));
    if list_only {
        out.push_str("  Options : /L (List Only)\n");
    }
    out.push_str("-------------------------------------------------------------------------------\n\n");
    out.push_str(&log);
    out.push_str("\n-------------------------------------------------------------------------------\n\n");
    out.push_str("               Total    Copied   Skipped  Mismatch    FAILED    Extras\n");
    out.push_str(&format!(
        "    Dirs : {:>9} {:>9} {:>9} {:>9} {:>9} {:>9}\n",
        dirs_total, dirs_copied, dirs_skipped, 0, 0, dirs_extras
    ));
    out.push_str(&format!(
        "   Files : {:>9} {:>9} {:>9} {:>9} {:>9} {:>9}\n",
        files_total, files_copied, files_skipped, 0, 0, files_extras
    ));
    out.push_str(&format!(
        "   Bytes : {:>9} {:>9} {:>9} {:>9} {:>9} {:>9}\n",
        bytes_copied, bytes_copied, 0, 0, 0, 0
    ));

    CliOutput {
        exit_code,
        stdout: out,
        stderr: String::new(),
    }
}

fn format_attrs(attrs: &FileAttrs) -> String {
    format!(
        "{}  {}{}{} {} ",
        if attrs.archive { 'A' } else { ' ' },
        if attrs.system { 'S' } else { ' ' },
        if attrs.hidden { 'H' } else { ' ' },
        if attrs.read_only { 'R' } else { ' ' },
        "    "
    )
}

pub fn run_attrib(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    let mut set_r: Option<bool> = None;
    let mut set_h: Option<bool> = None;
    let mut set_s: Option<bool> = None;
    let mut set_a: Option<bool> = None;
    let mut recurse = false;
    let mut include_dirs = false;
    let mut target_arg: Option<&str> = None;

    for &arg in args {
        let up = arg.to_ascii_uppercase();
        match up.as_str() {
            "+R" => set_r = Some(true),
            "-R" => set_r = Some(false),
            "+H" => set_h = Some(true),
            "-H" => set_h = Some(false),
            "+S" => set_s = Some(true),
            "-S" => set_s = Some(false),
            "+A" => set_a = Some(true),
            "-A" => set_a = Some(false),
            "/S" => recurse = true,
            "/D" => include_dirs = true,
            _ => target_arg = Some(arg),
        }
    }

    let has_mods = set_r.is_some() || set_h.is_some() || set_s.is_some() || set_a.is_some();
    let targets = if let Some(raw) = target_arg {
        let resolved = env.resolve_path(raw);
        if raw.contains('*') || raw.contains('?') {
            let (dir, pat) = match resolved.rsplit_once('\\') {
                Some((d, p)) => (d.to_string(), p.to_string()),
                None => (env.cwd.clone(), raw.to_string()),
            };
            env.vfs.find_matching(&dir, &pat, recurse, include_dirs)
        } else if env.vfs.is_dir(&resolved) && recurse {
            env.vfs.find_matching(&resolved, "*", true, include_dirs)
        } else if env.vfs.exists(&resolved) {
            vec![resolved]
        } else {
            return CliOutput::err(1, format!("File not found - {}\n", raw));
        }
    } else {
        env.vfs.find_matching(&env.cwd, "*", recurse, include_dirs)
    };

    if targets.is_empty() {
        return CliOutput::err(1, "File not found\n".to_string());
    }

    if has_mods {
        for path in &targets {
            if let Some(attrs) = env.vfs.get_attrs_mut(path) {
                if let Some(v) = set_r {
                    attrs.read_only = v;
                }
                if let Some(v) = set_h {
                    attrs.hidden = v;
                }
                if let Some(v) = set_s {
                    attrs.system = v;
                }
                if let Some(v) = set_a {
                    attrs.archive = v;
                }
            }
        }
        CliOutput::ok(String::new())
    } else {
        let mut out = String::new();
        for path in &targets {
            if let Some(attrs) = env.vfs.get_attrs(path) {
                out.push_str(&format!("{}{}\n", format_attrs(attrs), path));
            }
        }
        CliOutput::ok(out)
    }
}

pub fn run_takeown(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    let mut target_raw: Option<&str> = None;
    let mut recursive = false;
    let mut to_admins = false;
    let mut default_yes = false;

    let mut i = 0;
    while i < args.len() {
        let up = args[i].to_ascii_uppercase();
        if up == "/F" && i + 1 < args.len() {
            target_raw = Some(args[i + 1]);
            i += 2;
        } else if up == "/R" {
            recursive = true;
            i += 1;
        } else if up == "/A" {
            to_admins = true;
            i += 1;
        } else if up == "/D" && i + 1 < args.len() {
            default_yes = args[i + 1].eq_ignore_ascii_case("Y");
            i += 2;
        } else {
            i += 1;
        }
    }

    let Some(raw) = target_raw else {
        return CliOutput::err(
            1,
            "ERROR: Invalid syntax. Mandatory option '/f' is missing.\n".to_string(),
        );
    };

    let target = env.resolve_path(raw);
    if !env.vfs.exists(&target) {
        return CliOutput::err(
            1,
            format!("ERROR: The system cannot find the file specified. ({})\n", target),
        );
    }

    let new_owner = if to_admins {
        "BUILTIN\\Administrators".to_string()
    } else {
        format!("{}\\{}", env.computer_name, env.current_user)
    };

    let paths = if recursive && env.vfs.is_dir(&target) {
        env.vfs.list_subtree(&target)
    } else {
        vec![target.clone()]
    };

    let mut out = String::new();
    for p in &paths {
        env.vfs.set_owner(p, &new_owner);
        let kind = if env.vfs.is_dir(p) { "folder" } else { "file" };
        out.push_str(&format!(
            "SUCCESS: The {} (or folder): \"{}\" now owned by \"{}\".\n",
            kind, p, new_owner
        ));
    }
    if recursive && default_yes {
        out.push_str(&format!(
            "INFO: Recursive ownership transfer completed for {} object(s) (/D Y).\n",
            paths.len()
        ));
    }
    CliOutput::ok(out)
}
