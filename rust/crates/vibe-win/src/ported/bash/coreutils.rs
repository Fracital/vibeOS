//! Authentic 1:1 Rust implementations of Bash builtins and Unix/GNU coreutils.

use std::collections::{BTreeMap, BTreeSet};

use super::eval::{
    basename_str, glob_match, normalize_posix_path, parent_dir, BashSession, ExecResult, Flow,
    VfsNode,
};

const BUILTINS: &[&str] = &[
    ":", ".", "[", "alias", "break", "cd", "command", "continue", "echo", "eval", "exit",
    "export", "false", "history", "local", "printf", "pwd", "read", "return", "set", "shift",
    "source", "test", "true", "type", "unalias", "unset",
];

const COREUTILS: &[&str] = &[
    "awk", "base64", "basename", "cat", "cp", "cut", "date", "dirname", "env", "expr", "find",
    "grep", "head", "hostname", "id", "ls", "mkdir", "mv", "nl", "rev", "rm", "sed", "seq",
    "sleep", "sort", "tac", "tail", "tee", "touch", "tr", "uname", "uniq", "wc", "which",
    "whoami", "xargs",
];

pub fn dispatch_command(
    sess: &mut BashSession,
    name: &str,
    args: &[String],
    stdin: &str,
    flow: &mut Flow,
) -> Option<ExecResult> {
    let res = match name {
        ":" | "true" => ExecResult::ok(""),
        "false" => ExecResult {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 1,
        },
        "echo" => cmd_echo(args),
        "printf" => cmd_printf(sess, args),
        "pwd" => ExecResult::ok(format!("{}\n", sess.cwd)),
        "cd" => cmd_cd(sess, args),
        "export" => cmd_export(sess, args),
        "unset" => cmd_unset(sess, args),
        "local" => cmd_local(sess, args),
        "env" => cmd_env(sess),
        "set" => cmd_set(sess, args),
        "shift" => cmd_shift(sess, args),
        "read" => cmd_read(sess, args, stdin),
        "alias" => cmd_alias(sess, args),
        "unalias" => cmd_unalias(sess, args),
        "which" => cmd_which(sess, args),
        "type" => cmd_type(sess, args),
        "command" => cmd_command(sess, args, stdin, flow),
        "return" => {
            let code = args
                .first()
                .and_then(|s| s.parse::<i32>().ok())
                .unwrap_or(sess.exit_code);
            *flow = Flow::Return(code);
            ExecResult {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: code,
            }
        }
        "exit" => {
            let code = args
                .first()
                .and_then(|s| s.parse::<i32>().ok())
                .unwrap_or(sess.exit_code);
            *flow = Flow::Exit(code);
            ExecResult {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: code,
            }
        }
        "break" => {
            let n = args
                .first()
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(1)
                .max(1);
            *flow = Flow::Break(n);
            ExecResult::ok("")
        }
        "continue" => {
            let n = args
                .first()
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(1)
                .max(1);
            *flow = Flow::Continue(n);
            ExecResult::ok("")
        }
        "eval" => {
            let joined = args.join(" ");
            if joined.trim().is_empty() {
                ExecResult::ok("")
            } else {
                sess.exec_with_stdin(&joined, stdin)
            }
        }
        "source" | "." => cmd_source(sess, args, stdin),
        "history" => {
            let mut out = String::new();
            for (i, h) in sess.history.iter().enumerate() {
                out.push_str(&format!("{:5}  {}\n", i + 1, h));
            }
            ExecResult::ok(out)
        }
        "test" => cmd_test(sess, args, false),
        "[" => cmd_test(sess, args, true),
        "ls" => cmd_ls(sess, args),
        "cat" => cmd_cat(sess, args, stdin),
        "head" => cmd_head(sess, args, stdin),
        "tail" => cmd_tail(sess, args, stdin),
        "wc" => cmd_wc(sess, args, stdin),
        "grep" => cmd_grep(sess, args, stdin),
        "sed" => cmd_sed(sess, args, stdin),
        "cut" => cmd_cut(sess, args, stdin),
        "sort" => cmd_sort(sess, args, stdin),
        "uniq" => cmd_uniq(sess, args, stdin),
        "tr" => cmd_tr(args, stdin),
        "find" => cmd_find(sess, args),
        "mkdir" => cmd_mkdir(sess, args),
        "rm" => cmd_rm(sess, args),
        "cp" => cmd_cp(sess, args),
        "mv" => cmd_mv(sess, args),
        "touch" => cmd_touch(sess, args),
        "tee" => cmd_tee(sess, args, stdin),
        "basename" => cmd_basename(args),
        "dirname" => cmd_dirname(args),
        "uname" => cmd_uname(args),
        "whoami" => ExecResult::ok(format!(
            "{}\n",
            sess.env.get("USER").map(|s| s.as_str()).unwrap_or("user")
        )),
        "id" => cmd_id(sess, args),
        "hostname" => ExecResult::ok(format!(
            "{}\n",
            sess.env
                .get("HOSTNAME")
                .map(|s| s.as_str())
                .unwrap_or("vibeos")
        )),
        "date" => cmd_date(args),
        "seq" => cmd_seq(args),
        "expr" => cmd_expr(args),
        "rev" => cmd_rev(sess, args, stdin),
        "tac" => cmd_tac(sess, args, stdin),
        "nl" => cmd_nl(sess, args, stdin),
        "base64" => cmd_base64(sess, args, stdin),
        "xargs" => cmd_xargs(sess, args, stdin, flow),
        "awk" => cmd_awk(sess, args, stdin),
        "sleep" => ExecResult::ok(""),
        _ => return None,
    };
    Some(res)
}

// ---------------------------------------------------------------------------
// Shell builtins
// ---------------------------------------------------------------------------

fn cmd_echo(args: &[String]) -> ExecResult {
    let mut newline = true;
    let mut escapes = false;
    let mut idx = 0;

    while idx < args.len() {
        let a = &args[idx];
        if a.starts_with('-') && a.len() > 1 && a[1..].chars().all(|c| matches!(c, 'n' | 'e' | 'E')) {
            for c in a[1..].chars() {
                match c {
                    'n' => newline = false,
                    'e' => escapes = true,
                    'E' => escapes = false,
                    _ => {}
                }
            }
            idx += 1;
        } else {
            break;
        }
    }

    let joined = args[idx..].join(" ");
    let mut out = if escapes {
        let (s, stop) = unescape_c_escapes(&joined, true);
        if stop {
            newline = false;
        }
        s
    } else {
        joined
    };
    if newline {
        out.push('\n');
    }
    ExecResult::ok(out)
}

fn unescape_c_escapes(s: &str, stop_on_c: bool) -> (String, bool) {
    let mut out = String::new();
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            i += 1;
            match bytes[i] {
                b'n' => {
                    out.push('\n');
                    i += 1;
                }
                b't' => {
                    out.push('\t');
                    i += 1;
                }
                b'r' => {
                    out.push('\r');
                    i += 1;
                }
                b'\\' => {
                    out.push('\\');
                    i += 1;
                }
                b'a' => {
                    out.push('\x07');
                    i += 1;
                }
                b'b' => {
                    out.push('\x08');
                    i += 1;
                }
                b'e' | b'E' => {
                    out.push('\x1b');
                    i += 1;
                }
                b'f' => {
                    out.push('\x0c');
                    i += 1;
                }
                b'v' => {
                    out.push('\x0b');
                    i += 1;
                }
                b'c' if stop_on_c => return (out, true),
                b'x' => {
                    i += 1;
                    let mut val = 0u32;
                    let mut count = 0;
                    while count < 2 && i < bytes.len() {
                        if let Some(d) = (bytes[i] as char).to_digit(16) {
                            val = val * 16 + d;
                            i += 1;
                            count += 1;
                        } else {
                            break;
                        }
                    }
                    if count > 0 {
                        out.push(char::from_u32(val).unwrap_or('\u{FFFD}'));
                    } else {
                        out.push_str("\\x");
                    }
                }
                b'0'..=b'7' => {
                    let mut val = 0u32;
                    let mut count = 0;
                    let max_digits = if bytes[i] == b'0' && stop_on_c {
                        i += 1;
                        3
                    } else {
                        3
                    };
                    while count < max_digits && i < bytes.len() {
                        if (b'0'..=b'7').contains(&bytes[i]) {
                            val = val * 8 + (bytes[i] - b'0') as u32;
                            i += 1;
                            count += 1;
                        } else {
                            break;
                        }
                    }
                    out.push((val & 0xff) as u8 as char);
                }
                other => {
                    out.push('\\');
                    out.push(other as char);
                    i += 1;
                }
            }
        } else {
            let ch = s[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    (out, false)
}

fn cmd_printf(sess: &mut BashSession, args: &[String]) -> ExecResult {
    let mut target_var: Option<&str> = None;
    let mut idx = 0;
    if args.get(idx).map(|s| s.as_str()) == Some("-v") {
        if let Some(v) = args.get(idx + 1) {
            target_var = Some(v.as_str());
            idx += 2;
        }
    }
    if idx >= args.len() {
        return ExecResult::err("printf: usage: printf [-v var] format [arguments]\n", 2);
    }
    let fmt = &args[idx];
    let val_args = &args[idx + 1..];
    let mut arg_i = 0usize;
    let mut out = String::new();

    loop {
        let start_arg_i = arg_i;
        let bytes = fmt.as_bytes();
        let mut i = 0;
        let mut saw_spec = false;
        while i < bytes.len() {
            if bytes[i] == b'\\' && i + 1 < bytes.len() {
                let (s, stop) = unescape_c_escapes(&fmt[i..i + 2], true);
                out.push_str(&s);
                i += 2;
                if stop {
                    break;
                }
                continue;
            }
            if bytes[i] == b'%' {
                i += 1;
                if i < bytes.len() && bytes[i] == b'%' {
                    out.push('%');
                    i += 1;
                    continue;
                }
                saw_spec = true;
                let mut left_align = false;
                let mut zero_pad = false;
                let mut plus_sign = false;
                while i < bytes.len() {
                    match bytes[i] {
                        b'-' => left_align = true,
                        b'0' => zero_pad = true,
                        b'+' => plus_sign = true,
                        b' ' | b'#' => {}
                        _ => break,
                    }
                    i += 1;
                }
                let mut width: Option<usize> = None;
                let w_start = i;
                while i < bytes.len() && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                if i > w_start {
                    width = fmt[w_start..i].parse().ok();
                }
                let mut prec: Option<usize> = None;
                if i < bytes.len() && bytes[i] == b'.' {
                    i += 1;
                    let p_start = i;
                    while i < bytes.len() && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                    prec = Some(fmt[p_start..i].parse().unwrap_or(0));
                }
                if i >= bytes.len() {
                    break;
                }
                let spec = bytes[i] as char;
                i += 1;
                let raw = val_args.get(arg_i).map(|s| s.as_str()).unwrap_or("");
                arg_i += 1;

                let formatted = match spec {
                    's' => {
                        let mut s = raw.to_string();
                        if let Some(p) = prec {
                            s = s.chars().take(p).collect();
                        }
                        pad_str(&s, width, left_align, ' ')
                    }
                    'b' => {
                        let (s, _) = unescape_c_escapes(raw, true);
                        pad_str(&s, width, left_align, ' ')
                    }
                    'd' | 'i' => {
                        let n = parse_printf_int(raw);
                        let sign = if n < 0 {
                            "-"
                        } else if plus_sign {
                            "+"
                        } else {
                            ""
                        };
                        let digits = n.unsigned_abs().to_string();
                        pad_num(sign, &digits, width, left_align, zero_pad)
                    }
                    'u' => {
                        let n = parse_printf_int(raw) as u64;
                        pad_num("", &n.to_string(), width, left_align, zero_pad)
                    }
                    'x' => {
                        let n = parse_printf_int(raw) as u64;
                        pad_num("", &format!("{:x}", n), width, left_align, zero_pad)
                    }
                    'X' => {
                        let n = parse_printf_int(raw) as u64;
                        pad_num("", &format!("{:X}", n), width, left_align, zero_pad)
                    }
                    'o' => {
                        let n = parse_printf_int(raw) as u64;
                        pad_num("", &format!("{:o}", n), width, left_align, zero_pad)
                    }
                    'f' | 'F' => {
                        let v: f64 = raw.trim().parse().unwrap_or(0.0);
                        let p = prec.unwrap_or(6);
                        let s = format!("{:.*}", p, v);
                        pad_str(&s, width, left_align, if zero_pad { '0' } else { ' ' })
                    }
                    'c' => {
                        let ch = raw.chars().next().map(|c| c.to_string()).unwrap_or_default();
                        pad_str(&ch, width, left_align, ' ')
                    }
                    other => format!("%{}", other),
                };
                out.push_str(&formatted);
                continue;
            }
            let ch = fmt[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        if !saw_spec || arg_i >= val_args.len() || arg_i == start_arg_i {
            break;
        }
    }

    if let Some(var) = target_var {
        sess.set_var(var, out);
        ExecResult::ok("")
    } else {
        ExecResult::ok(out)
    }
}

fn parse_printf_int(s: &str) -> i64 {
    let t = s.trim();
    if t.is_empty() {
        return 0;
    }
    if let Some(rest) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        return i64::from_str_radix(rest, 16).unwrap_or(0);
    }
    if let Some(rest) = t.strip_prefix('\'').or_else(|| t.strip_prefix('"')) {
        return rest.chars().next().map(|c| c as i64).unwrap_or(0);
    }
    t.parse::<i64>().unwrap_or(0)
}

fn pad_str(s: &str, width: Option<usize>, left_align: bool, pad: char) -> String {
    let Some(w) = width else {
        return s.to_string();
    };
    let len = s.chars().count();
    if len >= w {
        return s.to_string();
    }
    let padding: String = std::iter::repeat(pad).take(w - len).collect();
    if left_align {
        format!("{}{}", s, padding)
    } else {
        format!("{}{}", padding, s)
    }
}

fn pad_num(sign: &str, digits: &str, width: Option<usize>, left_align: bool, zero_pad: bool) -> String {
    let Some(w) = width else {
        return format!("{}{}", sign, digits);
    };
    let total_len = sign.len() + digits.len();
    if total_len >= w {
        return format!("{}{}", sign, digits);
    }
    let pad_len = w - total_len;
    if left_align {
        format!("{}{}{}", sign, digits, " ".repeat(pad_len))
    } else if zero_pad {
        format!("{}{}{}", sign, "0".repeat(pad_len), digits)
    } else {
        format!("{}{}{}", " ".repeat(pad_len), sign, digits)
    }
}

fn cmd_cd(sess: &mut BashSession, args: &[String]) -> ExecResult {
    let mut print_dir = false;
    let target = match args.first().map(|s| s.as_str()) {
        None => sess
            .env
            .get("HOME")
            .cloned()
            .unwrap_or_else(|| "/home/user".to_string()),
        Some("-") => {
            print_dir = true;
            sess.env
                .get("OLDPWD")
                .cloned()
                .unwrap_or_else(|| sess.cwd.clone())
        }
        Some(p) => sess.resolve_path(p),
    };

    if !sess.fs.is_dir(&target) {
        return ExecResult::err(
            format!(
                "bash: cd: {}: No such file or directory\n",
                args.first().map(|s| s.as_str()).unwrap_or(&target)
            ),
            1,
        );
    }

    let old = sess.cwd.clone();
    sess.cwd = target.clone();
    sess.env.insert("OLDPWD".to_string(), old);
    sess.env.insert("PWD".to_string(), target.clone());
    if print_dir {
        ExecResult::ok(format!("{}\n", target))
    } else {
        ExecResult::ok("")
    }
}

fn cmd_export(sess: &mut BashSession, args: &[String]) -> ExecResult {
    if args.is_empty() || (args.len() == 1 && args[0] == "-p") {
        let mut out = String::new();
        for k in &sess.exported {
            if let Some(v) = sess.env.get(k) {
                out.push_str(&format!("declare -x {}=\"{}\"\n", k, v));
            }
        }
        return ExecResult::ok(out);
    }
    for arg in args {
        if arg == "-p" {
            continue;
        }
        if let Some((k, v)) = arg.split_once('=') {
            sess.env.insert(k.to_string(), v.to_string());
            sess.exported.insert(k.to_string());
        } else {
            sess.exported.insert(arg.clone());
        }
    }
    ExecResult::ok("")
}

fn cmd_unset(sess: &mut BashSession, args: &[String]) -> ExecResult {
    let mut func_only = false;
    for arg in args {
        match arg.as_str() {
            "-f" => func_only = true,
            "-v" => func_only = false,
            name => {
                if func_only {
                    sess.functions.remove(name);
                } else {
                    sess.unset_var(name);
                }
            }
        }
    }
    ExecResult::ok("")
}

fn cmd_local(sess: &mut BashSession, args: &[String]) -> ExecResult {
    for arg in args {
        if let Some((k, v)) = arg.split_once('=') {
            sess.set_local(k, Some(v.to_string()));
        } else {
            sess.set_local(arg, None);
        }
    }
    ExecResult::ok("")
}

fn cmd_env(sess: &BashSession) -> ExecResult {
    let mut out = String::new();
    for k in &sess.exported {
        if let Some(v) = sess.env.get(k) {
            out.push_str(&format!("{}={}\n", k, v));
        }
    }
    ExecResult::ok(out)
}

fn cmd_set(sess: &mut BashSession, args: &[String]) -> ExecResult {
    if args.is_empty() {
        let mut out = String::new();
        for (k, v) in &sess.env {
            out.push_str(&format!("{}={}\n", k, v));
        }
        return ExecResult::ok(out);
    }
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if a == "--" {
            sess.args = args[i + 1..].to_vec();
            return ExecResult::ok("");
        }
        if a == "-o" || a == "+o" {
            let enable = a.starts_with('-');
            if let Some(opt) = args.get(i + 1) {
                match opt.as_str() {
                    "errexit" => sess.options.errexit = enable,
                    "nounset" => sess.options.nounset = enable,
                    "pipefail" => sess.options.pipefail = enable,
                    "xtrace" => sess.options.xtrace = enable,
                    "noglob" => sess.options.noglob = enable,
                    other => {
                        return ExecResult::err(
                            format!("bash: set: {}: invalid option name\n", other),
                            1,
                        );
                    }
                }
                i += 2;
                continue;
            }
        } else if (a.starts_with('-') || a.starts_with('+')) && a.len() > 1 {
            let enable = a.starts_with('-');
            for c in a[1..].chars() {
                match c {
                    'e' => sess.options.errexit = enable,
                    'u' => sess.options.nounset = enable,
                    'x' => sess.options.xtrace = enable,
                    'f' => sess.options.noglob = enable,
                    other => {
                        return ExecResult::err(
                            format!("bash: set: -{}: invalid option\n", other),
                            1,
                        );
                    }
                }
            }
            i += 1;
            continue;
        } else {
            sess.args = args[i..].to_vec();
            return ExecResult::ok("");
        }
        i += 1;
    }
    ExecResult::ok("")
}

fn cmd_shift(sess: &mut BashSession, args: &[String]) -> ExecResult {
    let n = args
        .first()
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(1);
    if n > sess.args.len() {
        return ExecResult::err("bash: shift: shift count out of range\n", 1);
    }
    sess.args.drain(0..n);
    ExecResult::ok("")
}

fn cmd_read(sess: &mut BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut raw_mode = false;
    let mut vars = Vec::new();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-r" => raw_mode = true,
            "-p" => {
                i += 1; // skip prompt string
            }
            v => vars.push(v),
        }
        i += 1;
    }
    if vars.is_empty() {
        vars.push("REPLY");
    }
    if stdin.is_empty() {
        return ExecResult {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 1,
        };
    }
    let line = stdin.lines().next().unwrap_or("");
    let line = if raw_mode {
        line.to_string()
    } else {
        line.replace('\\', "")
    };
    if vars.len() == 1 {
        sess.set_var(vars[0], line);
    } else {
        let mut parts = line.split_whitespace();
        for (idx, var) in vars.iter().enumerate() {
            if idx + 1 == vars.len() {
                let rest: Vec<&str> = parts.collect();
                sess.set_var(var, rest.join(" "));
                break;
            } else {
                sess.set_var(var, parts.next().unwrap_or("").to_string());
            }
        }
    }
    ExecResult::ok("")
}

fn cmd_alias(sess: &mut BashSession, args: &[String]) -> ExecResult {
    if args.is_empty() {
        let mut out = String::new();
        for (k, v) in &sess.aliases {
            out.push_str(&format!("alias {}='{}'\n", k, v));
        }
        return ExecResult::ok(out);
    }
    let mut out = String::new();
    let mut stderr = String::new();
    let mut code = 0;
    for arg in args {
        if let Some((k, v)) = arg.split_once('=') {
            sess.aliases.insert(k.to_string(), v.to_string());
        } else if let Some(v) = sess.aliases.get(arg) {
            out.push_str(&format!("alias {}='{}'\n", arg, v));
        } else {
            stderr.push_str(&format!("bash: alias: {}: not found\n", arg));
            code = 1;
        }
    }
    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn cmd_unalias(sess: &mut BashSession, args: &[String]) -> ExecResult {
    let mut stderr = String::new();
    let mut code = 0;
    for arg in args {
        if arg == "-a" {
            sess.aliases.clear();
        } else if sess.aliases.remove(arg).is_none() {
            stderr.push_str(&format!("bash: unalias: {}: not found\n", arg));
            code = 1;
        }
    }
    ExecResult {
        stdout: String::new(),
        stderr,
        exit_code: code,
    }
}

fn cmd_which(sess: &BashSession, args: &[String]) -> ExecResult {
    let mut out = String::new();
    let mut code = 0;
    for name in args {
        if COREUTILS.contains(&name.as_str()) {
            out.push_str(&format!("/usr/bin/{}\n", name));
        } else if BUILTINS.contains(&name.as_str()) {
            out.push_str(&format!("/bin/{}\n", name));
        } else if sess.fs.is_file(&format!("/usr/bin/{}", name)) {
            out.push_str(&format!("/usr/bin/{}\n", name));
        } else {
            code = 1;
        }
    }
    ExecResult {
        stdout: out,
        stderr: String::new(),
        exit_code: code,
    }
}

fn cmd_type(sess: &BashSession, args: &[String]) -> ExecResult {
    let mut out = String::new();
    let mut stderr = String::new();
    let mut code = 0;
    for name in args {
        if let Some(val) = sess.aliases.get(name) {
            out.push_str(&format!("{} is aliased to `{}'\n", name, val));
        } else if sess.functions.contains_key(name) {
            out.push_str(&format!("{} is a function\n", name));
        } else if BUILTINS.contains(&name.as_str()) {
            out.push_str(&format!("{} is a shell builtin\n", name));
        } else if COREUTILS.contains(&name.as_str()) {
            out.push_str(&format!("{} is /usr/bin/{}\n", name, name));
        } else {
            stderr.push_str(&format!("bash: type: {}: not found\n", name));
            code = 1;
        }
    }
    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn cmd_command(
    sess: &mut BashSession,
    args: &[String],
    stdin: &str,
    flow: &mut Flow,
) -> ExecResult {
    if args.first().map(|s| s.as_str()) == Some("-v") {
        let mut out = String::new();
        let mut code = 0;
        for name in &args[1..] {
            if BUILTINS.contains(&name.as_str()) || sess.functions.contains_key(name) {
                out.push_str(&format!("{}\n", name));
            } else if COREUTILS.contains(&name.as_str()) {
                out.push_str(&format!("/usr/bin/{}\n", name));
            } else {
                code = 1;
            }
        }
        return ExecResult {
            stdout: out,
            stderr: String::new(),
            exit_code: code,
        };
    }
    let Some(first) = args.first() else {
        return ExecResult::ok("");
    };
    dispatch_command(sess, first, &args[1..], stdin, flow)
        .unwrap_or_else(|| ExecResult::err(format!("bash: {}: command not found\n", first), 127))
}

fn cmd_source(sess: &mut BashSession, args: &[String], stdin: &str) -> ExecResult {
    let Some(file) = args.first() else {
        return ExecResult::err("bash: source: filename argument required\n", 2);
    };
    let path = sess.resolve_path(file);
    match sess.fs.read_to_string(&path) {
        Ok(content) => sess.exec_with_stdin(&content, stdin),
        Err(e) => ExecResult::err(format!("bash: source: {}\n", e), 1),
    }
}

// ---------------------------------------------------------------------------
// test / [
// ---------------------------------------------------------------------------

fn cmd_test(sess: &BashSession, args: &[String], bracket: bool) -> ExecResult {
    let slice = if bracket {
        if args.last().map(|s| s.as_str()) != Some("]") {
            return ExecResult::err("bash: [: missing `]'\n", 2);
        }
        &args[..args.len() - 1]
    } else {
        args
    };

    match eval_posix_test(sess, slice) {
        Ok(true) => ExecResult::ok(""),
        Ok(false) => ExecResult {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 1,
        },
        Err(e) => ExecResult::err(format!("bash: test: {}\n", e), 2),
    }
}

fn eval_posix_test(sess: &BashSession, args: &[String]) -> Result<bool, String> {
    if args.is_empty() {
        return Ok(false);
    }
    // Split on `-o` (lowest precedence)
    if let Some(pos) = find_top_level(args, "-o") {
        return Ok(eval_posix_test(sess, &args[..pos])? || eval_posix_test(sess, &args[pos + 1..])?);
    }
    // Split on `-a`
    if let Some(pos) = find_top_level(args, "-a") {
        return Ok(eval_posix_test(sess, &args[..pos])? && eval_posix_test(sess, &args[pos + 1..])?);
    }
    if args[0] == "!" {
        return Ok(!eval_posix_test(sess, &args[1..])?);
    }
    if args[0] == "(" && args.last().map(|s| s.as_str()) == Some(")") && args.len() >= 2 {
        return eval_posix_test(sess, &args[1..args.len() - 1]);
    }
    match args.len() {
        1 => Ok(!args[0].is_empty()),
        2 => {
            let op = args[0].as_str();
            let val = args[1].as_str();
            if matches!(
                op,
                "-z" | "-n" | "-e" | "-f" | "-d" | "-r" | "-w" | "-x" | "-s" | "-L" | "-h"
            ) {
                Ok(sess.eval_unary_test(op, val))
            } else {
                Err(format!("{}: unary operator expected", op))
            }
        }
        3 => {
            let l = args[0].as_str();
            let op = args[1].as_str();
            let r = args[2].as_str();
            match op {
                "=" | "==" => Ok(l == r),
                "!=" => Ok(l != r),
                "<" => Ok(l < r),
                ">" => Ok(l > r),
                "-eq" => Ok(parse_i64(l)? == parse_i64(r)?),
                "-ne" => Ok(parse_i64(l)? != parse_i64(r)?),
                "-lt" => Ok(parse_i64(l)? < parse_i64(r)?),
                "-le" => Ok(parse_i64(l)? <= parse_i64(r)?),
                "-gt" => Ok(parse_i64(l)? > parse_i64(r)?),
                "-ge" => Ok(parse_i64(l)? >= parse_i64(r)?),
                _ => Err(format!("{}: binary operator expected", op)),
            }
        }
        _ => Err("too many arguments".to_string()),
    }
}

fn find_top_level(args: &[String], needle: &str) -> Option<usize> {
    let mut depth = 0usize;
    for (i, a) in args.iter().enumerate() {
        match a.as_str() {
            "(" => depth += 1,
            ")" => depth = depth.saturating_sub(1),
            s if s == needle && depth == 0 => return Some(i),
            _ => {}
        }
    }
    None
}

fn parse_i64(s: &str) -> Result<i64, String> {
    s.trim()
        .parse::<i64>()
        .map_err(|_| format!("{}: integer expression expected", s))
}

// ---------------------------------------------------------------------------
// Filesystem coreutils
// ---------------------------------------------------------------------------

fn cmd_ls(sess: &BashSession, args: &[String]) -> ExecResult {
    let mut show_all = false;
    let mut long_fmt = false;
    let mut human = false;
    let mut recursive = false;
    let mut paths = Vec::new();

    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'a' => show_all = true,
                    'l' => long_fmt = true,
                    '1' => {}
                    'h' => human = true,
                    'R' => recursive = true,
                    _ => {}
                }
            }
        } else {
            paths.push(a.as_str());
        }
    }
    if paths.is_empty() {
        paths.push(".");
    }

    let mut out = String::new();
    let mut stderr = String::new();
    let mut code = 0;
    let multi = paths.len() > 1 || recursive;

    for (idx, p) in paths.iter().enumerate() {
        let resolved = sess.resolve_path(p);
        if !sess.fs.exists(&resolved) {
            stderr.push_str(&format!(
                "ls: cannot access '{}': No such file or directory\n",
                p
            ));
            code = 2;
            continue;
        }
        if sess.fs.is_dir(&resolved) {
            if idx > 0 {
                out.push('\n');
            }
            ls_dir(sess, p, &resolved, show_all, long_fmt, human, recursive, multi, &mut out);
        } else if long_fmt {
            out.push_str(&format_ls_long(sess, &resolved, p, human));
            out.push('\n');
        } else {
            out.push_str(p);
            out.push('\n');
        }
    }

    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

#[allow(clippy::too_many_arguments)]
fn ls_dir(
    sess: &BashSession,
    display: &str,
    resolved: &str,
    show_all: bool,
    long_fmt: bool,
    human: bool,
    recursive: bool,
    show_header: bool,
    out: &mut String,
) {
    if show_header {
        out.push_str(&format!("{}:\n", display));
    }
    let Ok(entries) = sess.fs.list_dir(resolved) else {
        return;
    };
    let mut names: Vec<String> = Vec::new();
    if show_all {
        names.push(".".to_string());
        names.push("..".to_string());
    }
    for e in entries {
        if !show_all && e.starts_with('.') {
            continue;
        }
        names.push(e);
    }
    for name in &names {
        let full = if name == "." {
            resolved.to_string()
        } else if name == ".." {
            parent_dir(resolved)
        } else if resolved == "/" {
            format!("/{}", name)
        } else {
            format!("{}/{}", resolved, name)
        };
        if long_fmt {
            out.push_str(&format_ls_long(sess, &full, name, human));
            out.push('\n');
        } else {
            out.push_str(name);
            out.push('\n');
        }
    }
    if recursive {
        for name in &names {
            if name == "." || name == ".." {
                continue;
            }
            let child_res = if resolved == "/" {
                format!("/{}", name)
            } else {
                format!("{}/{}", resolved, name)
            };
            if sess.fs.is_dir(&child_res) {
                let child_disp = if display == "/" {
                    format!("/{}", name)
                } else {
                    format!("{}/{}", display.trim_end_matches('/'), name)
                };
                out.push('\n');
                ls_dir(
                    sess,
                    &child_disp,
                    &child_res,
                    show_all,
                    long_fmt,
                    human,
                    recursive,
                    true,
                    out,
                );
            }
        }
    }
}

fn format_ls_long(sess: &BashSession, resolved: &str, name: &str, human: bool) -> String {
    let (ftype, mode, size) = match sess.fs.nodes.get(resolved) {
        Some(VfsNode::Dir { mode, .. }) => ('d', *mode, 4096usize),
        Some(VfsNode::File { content, mode, .. }) => ('-', *mode, content.len()),
        Some(VfsNode::Symlink { .. }) => ('l', 0o777, 0),
        None => ('-', 0o644, 0),
    };
    let perm = format_mode(ftype, mode);
    let size_str = if human {
        format_human_size(size)
    } else {
        format!("{:>5}", size)
    };
    format!("{} 1 user user {} Jan  1 00:00 {}", perm, size_str, name)
}

fn format_mode(ftype: char, mode: u32) -> String {
    let mut s = String::with_capacity(10);
    s.push(ftype);
    for shift in [6, 3, 0] {
        let bits = (mode >> shift) & 7;
        s.push(if bits & 4 != 0 { 'r' } else { '-' });
        s.push(if bits & 2 != 0 { 'w' } else { '-' });
        s.push(if bits & 1 != 0 { 'x' } else { '-' });
    }
    s
}

fn format_human_size(size: usize) -> String {
    if size < 1024 {
        format!("{:>4}", size)
    } else if size < 1024 * 1024 {
        format!("{:.1}K", size as f64 / 1024.0)
    } else {
        format!("{:.1}M", size as f64 / (1024.0 * 1024.0))
    }
}

fn cmd_mkdir(sess: &mut BashSession, args: &[String]) -> ExecResult {
    let mut parents = false;
    let mut dirs = Vec::new();
    for a in args {
        if a == "-p" {
            parents = true;
        } else if !a.starts_with('-') {
            dirs.push(a);
        }
    }
    if dirs.is_empty() {
        return ExecResult::err("mkdir: missing operand\n", 1);
    }
    let mut stderr = String::new();
    let mut code = 0;
    for d in dirs {
        let path = sess.resolve_path(d);
        let res = if parents {
            sess.fs.mkdir_p(&path)
        } else {
            sess.fs.mkdir(&path)
        };
        if let Err(e) = res {
            stderr.push_str(&format!("mkdir: {}\n", e));
            code = 1;
        }
    }
    ExecResult {
        stdout: String::new(),
        stderr,
        exit_code: code,
    }
}

fn cmd_rm(sess: &mut BashSession, args: &[String]) -> ExecResult {
    let mut recursive = false;
    let mut force = false;
    let mut paths = Vec::new();
    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'r' | 'R' => recursive = true,
                    'f' => force = true,
                    _ => {}
                }
            }
        } else {
            paths.push(a);
        }
    }
    if paths.is_empty() && !force {
        return ExecResult::err("rm: missing operand\n", 1);
    }
    let mut stderr = String::new();
    let mut code = 0;
    for p in paths {
        let resolved = sess.resolve_path(p);
        if let Err(e) = sess.fs.remove(&resolved, recursive) {
            if !force {
                stderr.push_str(&format!("rm: {}\n", e));
                code = 1;
            }
        }
    }
    ExecResult {
        stdout: String::new(),
        stderr,
        exit_code: code,
    }
}

fn cmd_cp(sess: &mut BashSession, args: &[String]) -> ExecResult {
    let mut recursive = false;
    let mut paths = Vec::new();
    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                if matches!(c, 'r' | 'R' | 'a') {
                    recursive = true;
                }
            }
        } else {
            paths.push(a);
        }
    }
    if paths.len() < 2 {
        return ExecResult::err("cp: missing file operand\n", 1);
    }
    let dst = sess.resolve_path(paths.last().unwrap());
    let mut stderr = String::new();
    let mut code = 0;
    for src in &paths[..paths.len() - 1] {
        let src_path = sess.resolve_path(src);
        if let Err(e) = sess.fs.copy(&src_path, &dst, recursive) {
            stderr.push_str(&format!("cp: {}\n", e));
            code = 1;
        }
    }
    ExecResult {
        stdout: String::new(),
        stderr,
        exit_code: code,
    }
}

fn cmd_mv(sess: &mut BashSession, args: &[String]) -> ExecResult {
    let paths: Vec<&String> = args.iter().filter(|a| !a.starts_with('-')).collect();
    if paths.len() < 2 {
        return ExecResult::err("mv: missing file operand\n", 1);
    }
    let dst = sess.resolve_path(paths.last().unwrap());
    let mut stderr = String::new();
    let mut code = 0;
    for src in &paths[..paths.len() - 1] {
        let src_path = sess.resolve_path(src);
        if let Err(e) = sess.fs.rename(&src_path, &dst) {
            stderr.push_str(&format!("mv: {}\n", e));
            code = 1;
        }
    }
    ExecResult {
        stdout: String::new(),
        stderr,
        exit_code: code,
    }
}

fn cmd_touch(sess: &mut BashSession, args: &[String]) -> ExecResult {
    let mut stderr = String::new();
    let mut code = 0;
    for a in args {
        if a.starts_with('-') {
            continue;
        }
        let path = sess.resolve_path(a);
        if !sess.fs.exists(&path) {
            if let Err(e) = sess.fs.write_file(&path, b"") {
                stderr.push_str(&format!("touch: {}\n", e));
                code = 1;
            }
        }
    }
    ExecResult {
        stdout: String::new(),
        stderr,
        exit_code: code,
    }
}

fn cmd_tee(sess: &mut BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut append = false;
    let mut files = Vec::new();
    for a in args {
        if a == "-a" {
            append = true;
        } else if !a.starts_with('-') {
            files.push(a);
        }
    }
    let mut stderr = String::new();
    let mut code = 0;
    for f in files {
        let path = sess.resolve_path(f);
        let res = if append {
            sess.fs.append_file(&path, stdin.as_bytes())
        } else {
            sess.fs.write_file(&path, stdin.as_bytes())
        };
        if let Err(e) = res {
            stderr.push_str(&format!("tee: {}\n", e));
            code = 1;
        }
    }
    ExecResult {
        stdout: stdin.to_string(),
        stderr,
        exit_code: code,
    }
}

fn cmd_basename(args: &[String]) -> ExecResult {
    let Some(path) = args.first() else {
        return ExecResult::err("basename: missing operand\n", 1);
    };
    let mut base = basename_str(path).to_string();
    if let Some(suffix) = args.get(1) {
        if base != *suffix {
            if let Some(stripped) = base.strip_suffix(suffix.as_str()) {
                base = stripped.to_string();
            }
        }
    }
    ExecResult::ok(format!("{}\n", base))
}

fn cmd_dirname(args: &[String]) -> ExecResult {
    let Some(path) = args.first() else {
        return ExecResult::err("dirname: missing operand\n", 1);
    };
    let trimmed = path.trim_end_matches('/');
    let dir = if trimmed.is_empty() {
        "/"
    } else if let Some(idx) = trimmed.rfind('/') {
        if idx == 0 {
            "/"
        } else {
            &trimmed[..idx]
        }
    } else {
        "."
    };
    ExecResult::ok(format!("{}\n", dir))
}

fn cmd_find(sess: &BashSession, args: &[String]) -> ExecResult {
    let mut roots = Vec::new();
    let mut name_pat: Option<String> = None;
    let mut iname_pat: Option<String> = None;
    let mut type_filter: Option<char> = None;
    let mut maxdepth: Option<usize> = None;

    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a.starts_with('-') {
            break;
        }
        roots.push(a);
        i += 1;
    }
    if roots.is_empty() {
        roots.push(".");
    }

    while i < args.len() {
        match args[i].as_str() {
            "-name" => {
                if let Some(p) = args.get(i + 1) {
                    name_pat = Some(p.clone());
                    i += 2;
                    continue;
                }
            }
            "-iname" => {
                if let Some(p) = args.get(i + 1) {
                    iname_pat = Some(p.to_lowercase());
                    i += 2;
                    continue;
                }
            }
            "-type" => {
                if let Some(t) = args.get(i + 1) {
                    type_filter = t.chars().next();
                    i += 2;
                    continue;
                }
            }
            "-maxdepth" => {
                if let Some(d) = args.get(i + 1) {
                    maxdepth = d.parse().ok();
                    i += 2;
                    continue;
                }
            }
            _ => {}
        }
        i += 1;
    }

    let mut out = String::new();
    let mut stderr = String::new();
    let mut code = 0;

    for root in roots {
        let resolved = sess.resolve_path(root);
        if !sess.fs.exists(&resolved) {
            stderr.push_str(&format!(
                "find: '{}': No such file or directory\n",
                root
            ));
            code = 1;
            continue;
        }
        find_walk(
            sess,
            root,
            &resolved,
            0,
            maxdepth,
            name_pat.as_deref(),
            iname_pat.as_deref(),
            type_filter,
            &mut out,
        );
    }

    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

#[allow(clippy::too_many_arguments)]
fn find_walk(
    sess: &BashSession,
    display: &str,
    resolved: &str,
    depth: usize,
    maxdepth: Option<usize>,
    name_pat: Option<&str>,
    iname_pat: Option<&str>,
    type_filter: Option<char>,
    out: &mut String,
) {
    let is_dir = sess.fs.is_dir(resolved);
    let is_file = sess.fs.is_file(resolved);

    let type_ok = match type_filter {
        None => true,
        Some('d') => is_dir,
        Some('f') => is_file,
        Some('l') => sess.fs.is_symlink(resolved),
        _ => false,
    };
    let base = basename_str(display);
    let name_ok = match name_pat {
        None => true,
        Some(p) => glob_match(p, base),
    };
    let iname_ok = match iname_pat {
        None => true,
        Some(p) => glob_match(p, &base.to_lowercase()),
    };
    if type_ok && name_ok && iname_ok {
        out.push_str(display);
        out.push('\n');
    }

    if is_dir && maxdepth.map(|m| depth < m).unwrap_or(true) {
        if let Ok(entries) = sess.fs.list_dir(resolved) {
            for e in entries {
                let child_res = if resolved == "/" {
                    format!("/{}", e)
                } else {
                    format!("{}/{}", resolved, e)
                };
                let child_disp = if display == "/" {
                    format!("/{}", e)
                } else {
                    format!("{}/{}", display.trim_end_matches('/'), e)
                };
                find_walk(
                    sess,
                    &child_disp,
                    &child_res,
                    depth + 1,
                    maxdepth,
                    name_pat,
                    iname_pat,
                    type_filter,
                    out,
                );
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Text processing coreutils
// ---------------------------------------------------------------------------

fn read_inputs(
    sess: &BashSession,
    files: &[String],
    stdin: &str,
    cmd_name: &str,
) -> (Vec<(String, String)>, String, i32) {
    if files.is_empty() {
        return (vec![("-".to_string(), stdin.to_string())], String::new(), 0);
    }
    let mut results = Vec::new();
    let mut stderr = String::new();
    let mut code = 0;
    for f in files {
        if f == "-" {
            results.push(("-".to_string(), stdin.to_string()));
        } else {
            let path = sess.resolve_path(f);
            match sess.fs.read_to_string(&path) {
                Ok(s) => results.push((f.clone(), s)),
                Err(e) => {
                    stderr.push_str(&format!("{}: {}\n", cmd_name, e));
                    code = 1;
                }
            }
        }
    }
    (results, stderr, code)
}

fn split_lines_keep_empty(s: &str) -> Vec<&str> {
    if s.is_empty() {
        return Vec::new();
    }
    let trimmed = s.strip_suffix('\n').unwrap_or(s);
    trimmed.split('\n').collect()
}

fn cmd_cat(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut number_lines = false;
    let mut number_nonblank = false;
    let mut files = Vec::new();
    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'n' => number_lines = true,
                    'b' => number_nonblank = true,
                    _ => {}
                }
            }
        } else {
            files.push(a.clone());
        }
    }
    let (inputs, stderr, code) = read_inputs(sess, &files, stdin, "cat");
    let mut out = String::new();
    let mut line_no = 1usize;
    for (_, content) in inputs {
        if !number_lines && !number_nonblank {
            out.push_str(&content);
        } else {
            for line in split_lines_keep_empty(&content) {
                if number_nonblank && line.is_empty() {
                    out.push('\n');
                } else {
                    out.push_str(&format!("{:6}\t{}\n", line_no, line));
                    line_no += 1;
                }
            }
        }
    }
    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn cmd_head(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut count = 10usize;
    let mut byte_mode = false;
    let mut files = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "-n" {
            if let Some(v) = args.get(i + 1) {
                count = v.parse().unwrap_or(10);
                i += 2;
                continue;
            }
        } else if let Some(rest) = a.strip_prefix("-n") {
            count = rest.parse().unwrap_or(10);
        } else if a == "-c" {
            if let Some(v) = args.get(i + 1) {
                count = v.parse().unwrap_or(10);
                byte_mode = true;
                i += 2;
                continue;
            }
        } else if a.starts_with('-') && a[1..].chars().all(|c| c.is_ascii_digit()) && a.len() > 1 {
            count = a[1..].parse().unwrap_or(10);
        } else {
            files.push(a.to_string());
        }
        i += 1;
    }

    let (inputs, stderr, code) = read_inputs(sess, &files, stdin, "head");
    let mut out = String::new();
    let multi = inputs.len() > 1;
    for (idx, (name, content)) in inputs.into_iter().enumerate() {
        if multi {
            if idx > 0 {
                out.push('\n');
            }
            out.push_str(&format!("==> {} <==\n", name));
        }
        if byte_mode {
            let take = count.min(content.len());
            out.push_str(&content[..take]);
        } else {
            for line in split_lines_keep_empty(&content).into_iter().take(count) {
                out.push_str(line);
                out.push('\n');
            }
        }
    }
    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn cmd_tail(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut count = 10usize;
    let mut from_start = false;
    let mut byte_mode = false;
    let mut files = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "-n" {
            if let Some(v) = args.get(i + 1) {
                if let Some(rest) = v.strip_prefix('+') {
                    from_start = true;
                    count = rest.parse().unwrap_or(1);
                } else {
                    count = v.trim_start_matches('-').parse().unwrap_or(10);
                }
                i += 2;
                continue;
            }
        } else if let Some(rest) = a.strip_prefix("-n") {
            if let Some(r2) = rest.strip_prefix('+') {
                from_start = true;
                count = r2.parse().unwrap_or(1);
            } else {
                count = rest.trim_start_matches('-').parse().unwrap_or(10);
            }
        } else if a == "-c" {
            if let Some(v) = args.get(i + 1) {
                count = v.parse().unwrap_or(10);
                byte_mode = true;
                i += 2;
                continue;
            }
        } else if a.starts_with('-') && a[1..].chars().all(|c| c.is_ascii_digit()) && a.len() > 1 {
            count = a[1..].parse().unwrap_or(10);
        } else {
            files.push(a.to_string());
        }
        i += 1;
    }

    let (inputs, stderr, code) = read_inputs(sess, &files, stdin, "tail");
    let mut out = String::new();
    let multi = inputs.len() > 1;
    for (idx, (name, content)) in inputs.into_iter().enumerate() {
        if multi {
            if idx > 0 {
                out.push('\n');
            }
            out.push_str(&format!("==> {} <==\n", name));
        }
        if byte_mode {
            let skip = content.len().saturating_sub(count);
            out.push_str(&content[skip..]);
        } else {
            let lines = split_lines_keep_empty(&content);
            let slice = if from_start {
                let start = count.saturating_sub(1).min(lines.len());
                &lines[start..]
            } else {
                let start = lines.len().saturating_sub(count);
                &lines[start..]
            };
            for line in slice {
                out.push_str(line);
                out.push('\n');
            }
        }
    }
    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn cmd_wc(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut opt_l = false;
    let mut opt_w = false;
    let mut opt_c = false;
    let mut files = Vec::new();
    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'l' => opt_l = true,
                    'w' => opt_w = true,
                    'c' | 'm' => opt_c = true,
                    _ => {}
                }
            }
        } else {
            files.push(a.clone());
        }
    }
    if !opt_l && !opt_w && !opt_c {
        opt_l = true;
        opt_w = true;
        opt_c = true;
    }

    let (inputs, stderr, code) = read_inputs(sess, &files, stdin, "wc");
    let mut out = String::new();
    let mut tot_l = 0usize;
    let mut tot_w = 0usize;
    let mut tot_c = 0usize;
    let single_flag = (opt_l as u8 + opt_w as u8 + opt_c as u8) == 1;

    for (name, content) in &inputs {
        let l = content.bytes().filter(|&b| b == b'\n').count();
        let w = content.split_whitespace().count();
        let c = content.len();
        tot_l += l;
        tot_w += w;
        tot_c += c;
        let show_name = !files.is_empty();
        out.push_str(&format_wc_line(
            l,
            w,
            c,
            opt_l,
            opt_w,
            opt_c,
            single_flag && !show_name,
            if show_name { Some(name.as_str()) } else { None },
        ));
    }
    if inputs.len() > 1 {
        out.push_str(&format_wc_line(
            tot_l,
            tot_w,
            tot_c,
            opt_l,
            opt_w,
            opt_c,
            false,
            Some("total"),
        ));
    }
    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

#[allow(clippy::too_many_arguments)]
fn format_wc_line(
    l: usize,
    w: usize,
    c: usize,
    opt_l: bool,
    opt_w: bool,
    opt_c: bool,
    compact: bool,
    name: Option<&str>,
) -> String {
    let mut parts = Vec::new();
    if opt_l {
        parts.push(if compact { format!("{}", l) } else { format!("{:>7}", l) });
    }
    if opt_w {
        parts.push(if compact { format!("{}", w) } else { format!("{:>7}", w) });
    }
    if opt_c {
        parts.push(if compact { format!("{}", c) } else { format!("{:>7}", c) });
    }
    let mut line = parts.join(" ");
    if let Some(n) = name {
        line.push(' ');
        line.push_str(n);
    }
    line.push('\n');
    line
}

fn cmd_grep(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut ignore_case = false;
    let mut invert = false;
    let mut line_num = false;
    let mut count_only = false;
    let mut extended = false;
    let mut fixed = false;
    let mut only_matching = false;
    let mut quiet = false;
    let mut files_only = false;
    let mut force_filename = false;
    let mut no_filename = false;
    let mut patterns: Vec<String> = Vec::new();
    let mut files: Vec<String> = Vec::new();

    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "-e" {
            if let Some(p) = args.get(i + 1) {
                patterns.push(p.clone());
                i += 2;
                continue;
            }
        } else if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'i' => ignore_case = true,
                    'v' => invert = true,
                    'n' => line_num = true,
                    'c' => count_only = true,
                    'E' => extended = true,
                    'F' => fixed = true,
                    'o' => only_matching = true,
                    'q' => quiet = true,
                    'l' => files_only = true,
                    'H' => force_filename = true,
                    'h' => no_filename = true,
                    _ => {}
                }
            }
        } else if patterns.is_empty() {
            patterns.push(a.to_string());
        } else {
            files.push(a.to_string());
        }
        i += 1;
    }

    if patterns.is_empty() {
        return ExecResult::err("grep: missing pattern\n", 2);
    }

    let (inputs, stderr, err_code) = read_inputs(sess, &files, stdin, "grep");
    let show_fname = !no_filename && (force_filename || files.len() > 1);
    let mut out = String::new();
    let mut any_match = false;

    for (fname, content) in inputs {
        let mut match_count = 0usize;
        for (idx, line) in split_lines_keep_empty(&content).into_iter().enumerate() {
            let lno = idx + 1;
            if only_matching && !invert {
                let matches = find_all_matches(&patterns, line, extended, fixed, ignore_case);
                if !matches.is_empty() {
                    any_match = true;
                    match_count += matches.len();
                    if !quiet && !count_only && !files_only {
                        for m in matches {
                            if show_fname {
                                out.push_str(&format!("{}:", fname));
                            }
                            if line_num {
                                out.push_str(&format!("{}:", lno));
                            }
                            out.push_str(&m);
                            out.push('\n');
                        }
                    }
                }
                continue;
            }

            let matched = patterns.iter().any(|p| {
                if fixed {
                    if ignore_case {
                        line.to_lowercase().contains(&p.to_lowercase())
                    } else {
                        line.contains(p.as_str())
                    }
                } else {
                    regex_match(p, line, extended, ignore_case)
                }
            });
            let ok = if invert { !matched } else { matched };
            if ok {
                any_match = true;
                match_count += 1;
                if quiet {
                    return ExecResult::ok("");
                }
                if files_only {
                    out.push_str(&format!("{}\n", fname));
                    break;
                }
                if !count_only {
                    if show_fname {
                        out.push_str(&format!("{}:", fname));
                    }
                    if line_num {
                        out.push_str(&format!("{}:", lno));
                    }
                    out.push_str(line);
                    out.push('\n');
                }
            }
        }
        if count_only && !quiet {
            if show_fname {
                out.push_str(&format!("{}:", fname));
            }
            out.push_str(&format!("{}\n", match_count));
        }
    }

    let code = if err_code != 0 {
        2
    } else if any_match {
        0
    } else {
        1
    };
    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn find_all_matches(
    patterns: &[String],
    line: &str,
    extended: bool,
    fixed: bool,
    ignore_case: bool,
) -> Vec<String> {
    let mut out = Vec::new();
    for p in patterns {
        if fixed {
            let hay = if ignore_case {
                line.to_lowercase()
            } else {
                line.to_string()
            };
            let needle = if ignore_case {
                p.to_lowercase()
            } else {
                p.clone()
            };
            if needle.is_empty() {
                continue;
            }
            let mut pos = 0;
            while let Some(idx) = hay[pos..].find(&needle) {
                let abs = pos + idx;
                out.push(line[abs..abs + needle.len()].to_string());
                pos = abs + needle.len();
            }
        } else if let Ok(re) = Regex::compile(p, extended, ignore_case) {
            let mut pos = 0;
            while pos <= line.len() {
                if let Some((s, e, _)) = re.find_from(line, pos) {
                    out.push(line[s..e].to_string());
                    pos = if e > s { e } else { s + 1 };
                } else {
                    break;
                }
            }
        }
    }
    out
}

fn cmd_sed(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut suppress = false;
    let mut extended = false;
    let mut scripts: Vec<String> = Vec::new();
    let mut files: Vec<String> = Vec::new();

    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "-n" {
            suppress = true;
        } else if a == "-E" || a == "-r" {
            extended = true;
        } else if a == "-e" {
            if let Some(s) = args.get(i + 1) {
                scripts.push(s.clone());
                i += 2;
                continue;
            }
        } else if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'n' => suppress = true,
                    'E' | 'r' => extended = true,
                    _ => {}
                }
            }
        } else if scripts.is_empty() {
            scripts.push(a.to_string());
        } else {
            files.push(a.to_string());
        }
        i += 1;
    }

    if scripts.is_empty() {
        return ExecResult::err("sed: missing script\n", 1);
    }

    let cmds = match parse_sed_commands(&scripts.join(";"), extended) {
        Ok(c) => c,
        Err(e) => return ExecResult::err(format!("sed: {}\n", e), 1),
    };

    let (inputs, stderr, code) = read_inputs(sess, &files, stdin, "sed");
    let mut all_lines: Vec<String> = Vec::new();
    for (_, content) in inputs {
        for l in split_lines_keep_empty(&content) {
            all_lines.push(l.to_string());
        }
    }

    let total = all_lines.len();
    let mut out = String::new();

    for (idx, line) in all_lines.into_iter().enumerate() {
        let lno = idx + 1;
        let is_last = lno == total;
        let mut pat_space = line;
        let mut deleted = false;

        for cmd in &cmds {
            if !cmd.addr.matches(lno, is_last, &pat_space) {
                continue;
            }
            match &cmd.action {
                SedAction::Delete => {
                    deleted = true;
                    break;
                }
                SedAction::Print => {
                    out.push_str(&pat_space);
                    out.push('\n');
                }
                SedAction::Sub {
                    re,
                    replacement,
                    global,
                    print_on_match,
                } => {
                    let (new_s, replaced) = re.replace(&pat_space, replacement, *global);
                    pat_space = new_s;
                    if replaced && *print_on_match {
                        out.push_str(&pat_space);
                        out.push('\n');
                    }
                }
            }
        }

        if !deleted && !suppress {
            out.push_str(&pat_space);
            out.push('\n');
        }
    }

    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

enum SedAddr {
    All,
    Line(usize),
    Last,
    Range(usize, usize),
    Regex(Regex),
}

impl SedAddr {
    fn matches(&self, lno: usize, is_last: bool, line: &str) -> bool {
        match self {
            SedAddr::All => true,
            SedAddr::Line(n) => lno == *n,
            SedAddr::Last => is_last,
            SedAddr::Range(a, b) => lno >= *a && lno <= *b,
            SedAddr::Regex(re) => re.is_match(line),
        }
    }
}

enum SedAction {
    Delete,
    Print,
    Sub {
        re: Regex,
        replacement: String,
        global: bool,
        print_on_match: bool,
    },
}

struct SedCmd {
    addr: SedAddr,
    action: SedAction,
}

fn parse_sed_commands(script: &str, extended: bool) -> Result<Vec<SedCmd>, String> {
    let mut cmds = Vec::new();
    let chars: Vec<char> = script.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        while i < chars.len() && (chars[i].is_whitespace() || chars[i] == ';') {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }
        // Parse optional address
        let addr = if chars[i] == '$' {
            i += 1;
            SedAddr::Last
        } else if chars[i].is_ascii_digit() {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            let n1: usize = chars[start..i].iter().collect::<String>().parse().unwrap_or(1);
            if i < chars.len() && chars[i] == ',' {
                i += 1;
                let s2 = i;
                while i < chars.len() && chars[i].is_ascii_digit() {
                    i += 1;
                }
                let n2: usize = if s2 < i {
                    chars[s2..i].iter().collect::<String>().parse().unwrap_or(usize::MAX)
                } else if i < chars.len() && chars[i] == '$' {
                    i += 1;
                    usize::MAX
                } else {
                    n1
                };
                SedAddr::Range(n1, n2)
            } else {
                SedAddr::Line(n1)
            }
        } else if chars[i] == '/' {
            i += 1;
            let mut pat = String::new();
            while i < chars.len() && chars[i] != '/' {
                if chars[i] == '\\' && i + 1 < chars.len() {
                    pat.push(chars[i]);
                    pat.push(chars[i + 1]);
                    i += 2;
                } else {
                    pat.push(chars[i]);
                    i += 1;
                }
            }
            if i < chars.len() {
                i += 1;
            }
            let re = Regex::compile(&pat, extended, false)?;
            SedAddr::Regex(re)
        } else {
            SedAddr::All
        };

        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }

        match chars[i] {
            'd' => {
                i += 1;
                cmds.push(SedCmd {
                    addr,
                    action: SedAction::Delete,
                });
            }
            'p' => {
                i += 1;
                cmds.push(SedCmd {
                    addr,
                    action: SedAction::Print,
                });
            }
            's' => {
                i += 1;
                if i >= chars.len() {
                    return Err("unterminated `s' command".to_string());
                }
                let delim = chars[i];
                i += 1;
                let mut pat = String::new();
                while i < chars.len() && chars[i] != delim {
                    if chars[i] == '\\' && i + 1 < chars.len() {
                        if chars[i + 1] == delim {
                            pat.push(delim);
                        } else {
                            pat.push('\\');
                            pat.push(chars[i + 1]);
                        }
                        i += 2;
                    } else {
                        pat.push(chars[i]);
                        i += 1;
                    }
                }
                if i >= chars.len() {
                    return Err("unterminated `s' pattern".to_string());
                }
                i += 1; // skip delim
                let mut rep = String::new();
                while i < chars.len() && chars[i] != delim {
                    if chars[i] == '\\' && i + 1 < chars.len() {
                        if chars[i + 1] == delim {
                            rep.push(delim);
                        } else {
                            rep.push('\\');
                            rep.push(chars[i + 1]);
                        }
                        i += 2;
                    } else {
                        rep.push(chars[i]);
                        i += 1;
                    }
                }
                if i >= chars.len() {
                    return Err("unterminated `s' replacement".to_string());
                }
                i += 1; // skip delim
                let mut global = false;
                let mut ignore_case = false;
                let mut print_on_match = false;
                while i < chars.len() && !chars[i].is_whitespace() && chars[i] != ';' {
                    match chars[i] {
                        'g' => global = true,
                        'i' | 'I' => ignore_case = true,
                        'p' => print_on_match = true,
                        _ => {}
                    }
                    i += 1;
                }
                let re = Regex::compile(&pat, extended, ignore_case)?;
                cmds.push(SedCmd {
                    addr,
                    action: SedAction::Sub {
                        re,
                        replacement: rep,
                        global,
                        print_on_match,
                    },
                });
            }
            other => return Err(format!("unknown sed command: `{}'", other)),
        }
    }
    Ok(cmds)
}

fn cmd_cut(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut delim = '\t';
    let mut fields_spec: Option<String> = None;
    let mut chars_spec: Option<String> = None;
    let mut files = Vec::new();

    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "-d" {
            if let Some(d) = args.get(i + 1) {
                delim = d.chars().next().unwrap_or('\t');
                i += 2;
                continue;
            }
        } else if let Some(rest) = a.strip_prefix("-d") {
            delim = rest.chars().next().unwrap_or('\t');
        } else if a == "-f" {
            if let Some(f) = args.get(i + 1) {
                fields_spec = Some(f.clone());
                i += 2;
                continue;
            }
        } else if let Some(rest) = a.strip_prefix("-f") {
            fields_spec = Some(rest.to_string());
        } else if a == "-c" {
            if let Some(c) = args.get(i + 1) {
                chars_spec = Some(c.clone());
                i += 2;
                continue;
            }
        } else if let Some(rest) = a.strip_prefix("-c") {
            chars_spec = Some(rest.to_string());
        } else if !a.starts_with('-') {
            files.push(a.to_string());
        }
        i += 1;
    }

    let (inputs, stderr, code) = read_inputs(sess, &files, stdin, "cut");
    let mut out = String::new();

    for (_, content) in inputs {
        for line in split_lines_keep_empty(&content) {
            if let Some(spec) = &chars_spec {
                let chars: Vec<char> = line.chars().collect();
                let ranges = parse_cut_ranges(spec);
                let mut selected = String::new();
                for (idx, ch) in chars.iter().enumerate() {
                    let pos = idx + 1;
                    if ranges.iter().any(|&(s, e)| pos >= s && pos <= e) {
                        selected.push(*ch);
                    }
                }
                out.push_str(&selected);
                out.push('\n');
            } else if let Some(spec) = &fields_spec {
                if !line.contains(delim) {
                    out.push_str(line);
                    out.push('\n');
                    continue;
                }
                let parts: Vec<&str> = line.split(delim).collect();
                let ranges = parse_cut_ranges(spec);
                let mut selected = Vec::new();
                for (idx, p) in parts.iter().enumerate() {
                    let pos = idx + 1;
                    if ranges.iter().any(|&(s, e)| pos >= s && pos <= e) {
                        selected.push(*p);
                    }
                }
                out.push_str(&selected.join(&delim.to_string()));
                out.push('\n');
            }
        }
    }

    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn parse_cut_ranges(spec: &str) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    for part in spec.split(',') {
        if let Some((a, b)) = part.split_once('-') {
            let start = if a.is_empty() {
                1
            } else {
                a.parse().unwrap_or(1)
            };
            let end = if b.is_empty() {
                usize::MAX
            } else {
                b.parse().unwrap_or(usize::MAX)
            };
            ranges.push((start, end));
        } else if let Ok(n) = part.parse::<usize>() {
            ranges.push((n, n));
        }
    }
    ranges
}

fn cmd_sort(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut reverse = false;
    let mut numeric = false;
    let mut unique = false;
    let mut ignore_case = false;
    let mut key_field: Option<usize> = None;
    let mut sep: Option<char> = None;
    let mut files = Vec::new();

    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "-k" {
            if let Some(k) = args.get(i + 1) {
                key_field = k.split(',').next().and_then(|s| s.parse().ok());
                i += 2;
                continue;
            }
        } else if a == "-t" {
            if let Some(t) = args.get(i + 1) {
                sep = t.chars().next();
                i += 2;
                continue;
            }
        } else if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'r' => reverse = true,
                    'n' => numeric = true,
                    'u' => unique = true,
                    'f' => ignore_case = true,
                    _ => {}
                }
            }
        } else {
            files.push(a.to_string());
        }
        i += 1;
    }

    let (inputs, stderr, code) = read_inputs(sess, &files, stdin, "sort");
    let mut lines: Vec<String> = Vec::new();
    for (_, content) in inputs {
        for l in split_lines_keep_empty(&content) {
            lines.push(l.to_string());
        }
    }

    let extract_key = |line: &str| -> String {
        let s = if let Some(k) = key_field {
            if let Some(d) = sep {
                line.split(d).nth(k.saturating_sub(1)).unwrap_or("")
            } else {
                line.split_whitespace().nth(k.saturating_sub(1)).unwrap_or("")
            }
        } else {
            line
        };
        if ignore_case {
            s.to_lowercase()
        } else {
            s.to_string()
        }
    };

    lines.sort_by(|a, b| {
        let ka = extract_key(a);
        let kb = extract_key(b);
        let ord = if numeric {
            let na = leading_number(&ka);
            let nb = leading_number(&kb);
            na.partial_cmp(&nb)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| ka.cmp(&kb))
        } else {
            ka.cmp(&kb)
        };
        if reverse {
            ord.reverse()
        } else {
            ord
        }
    });

    if unique {
        lines.dedup_by(|a, b| {
            let ka = extract_key(a);
            let kb = extract_key(b);
            if numeric {
                leading_number(&ka) == leading_number(&kb)
            } else {
                ka == kb
            }
        });
    }

    let mut out = String::new();
    for l in lines {
        out.push_str(&l);
        out.push('\n');
    }
    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn leading_number(s: &str) -> f64 {
    let t = s.trim_start();
    let mut end = 0;
    let bytes = t.as_bytes();
    if end < bytes.len() && (bytes[end] == b'-' || bytes[end] == b'+') {
        end += 1;
    }
    let mut seen_dot = false;
    while end < bytes.len() {
        if bytes[end].is_ascii_digit() {
            end += 1;
        } else if bytes[end] == b'.' && !seen_dot {
            seen_dot = true;
            end += 1;
        } else {
            break;
        }
    }
    t[..end].parse::<f64>().unwrap_or(0.0)
}

fn cmd_uniq(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut count = false;
    let mut duplicates = false;
    let mut unique_only = false;
    let mut ignore_case = false;
    let mut files = Vec::new();

    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'c' => count = true,
                    'd' => duplicates = true,
                    'u' => unique_only = true,
                    'i' => ignore_case = true,
                    _ => {}
                }
            }
        } else {
            files.push(a.clone());
        }
    }

    let (inputs, stderr, code) = read_inputs(sess, &files, stdin, "uniq");
    let mut out = String::new();
    for (_, content) in inputs {
        let lines = split_lines_keep_empty(&content);
        let mut i = 0;
        while i < lines.len() {
            let cur = lines[i];
            let mut n = 1usize;
            while i + n < lines.len() {
                let same = if ignore_case {
                    lines[i + n].eq_ignore_ascii_case(cur)
                } else {
                    lines[i + n] == cur
                };
                if same {
                    n += 1;
                } else {
                    break;
                }
            }
            let emit = if duplicates {
                n > 1
            } else if unique_only {
                n == 1
            } else {
                true
            };
            if emit {
                if count {
                    out.push_str(&format!("{:7} {}\n", n, cur));
                } else {
                    out.push_str(cur);
                    out.push('\n');
                }
            }
            i += n;
        }
    }

    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn cmd_tr(args: &[String], stdin: &str) -> ExecResult {
    let mut delete = false;
    let mut squeeze = false;
    let mut complement = false;
    let mut sets = Vec::new();

    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'd' => delete = true,
                    's' => squeeze = true,
                    'c' | 'C' => complement = true,
                    _ => {}
                }
            }
        } else {
            sets.push(expand_tr_set(a));
        }
    }

    if sets.is_empty() {
        return ExecResult::err("tr: missing operand\n", 1);
    }

    let set1 = &sets[0];
    let set1_lookup: BTreeSet<char> = set1.iter().copied().collect();

    if delete {
        let mut out = String::new();
        for ch in stdin.chars() {
            let in_s1 = set1_lookup.contains(&ch);
            let remove = if complement { !in_s1 } else { in_s1 };
            if !remove {
                out.push(ch);
            }
        }
        return ExecResult::ok(out);
    }

    let set2 = sets.get(1);
    let mut out = String::new();
    let mut prev: Option<char> = None;

    for ch in stdin.chars() {
        let mapped = if let Some(s2) = set2 {
            if let Some(pos) = set1.iter().position(|&c| c == ch) {
                if s2.is_empty() {
                    ch
                } else {
                    s2[pos.min(s2.len() - 1)]
                }
            } else {
                ch
            }
        } else {
            ch
        };

        if squeeze {
            let sq_set = set2.unwrap_or(set1);
            if prev == Some(mapped) && sq_set.contains(&mapped) {
                continue;
            }
        }
        out.push(mapped);
        prev = Some(mapped);
    }

    ExecResult::ok(out)
}

fn expand_tr_set(s: &str) -> Vec<char> {
    let mut out = Vec::new();
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '[' && i + 1 < chars.len() && chars[i + 1] == ':' {
            if let Some(end) = s[s.char_indices().nth(i).unwrap().0..].find(":]") {
                let class = &s[s.char_indices().nth(i).unwrap().0 + 2
                    ..s.char_indices().nth(i).unwrap().0 + end];
                match class {
                    "lower" => out.extend('a'..='z'),
                    "upper" => out.extend('A'..='Z'),
                    "digit" => out.extend('0'..='9'),
                    "alpha" => {
                        out.extend('A'..='Z');
                        out.extend('a'..='z');
                    }
                    "alnum" => {
                        out.extend('0'..='9');
                        out.extend('A'..='Z');
                        out.extend('a'..='z');
                    }
                    "space" => out.extend([' ', '\t', '\n', '\r', '\x0b', '\x0c']),
                    _ => {}
                }
                i += class.chars().count() + 4;
                continue;
            }
        }
        if chars[i] == '\\' && i + 1 < chars.len() {
            let c = match chars[i + 1] {
                'n' => '\n',
                't' => '\t',
                'r' => '\r',
                '\\' => '\\',
                other => other,
            };
            out.push(c);
            i += 2;
            continue;
        }
        if i + 2 < chars.len() && chars[i + 1] == '-' {
            let start = chars[i] as u32;
            let end = chars[i + 2] as u32;
            if start <= end {
                for code in start..=end {
                    if let Some(c) = char::from_u32(code) {
                        out.push(c);
                    }
                }
            }
            i += 3;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn cmd_rev(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let (inputs, stderr, code) = read_inputs(sess, args, stdin, "rev");
    let mut out = String::new();
    for (_, content) in inputs {
        for line in split_lines_keep_empty(&content) {
            let reversed: String = line.chars().rev().collect();
            out.push_str(&reversed);
            out.push('\n');
        }
    }
    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn cmd_tac(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let (inputs, stderr, code) = read_inputs(sess, args, stdin, "tac");
    let mut out = String::new();
    for (_, content) in inputs {
        for line in split_lines_keep_empty(&content).into_iter().rev() {
            out.push_str(line);
            out.push('\n');
        }
    }
    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn cmd_nl(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut body_style = "t"; // default: number non-empty lines
    let mut files = Vec::new();
    let mut i = 0;
    while i < args.len() {
        if args[i] == "-b" {
            if let Some(style) = args.get(i + 1) {
                body_style = match style.as_str() {
                    "a" => "a",
                    "n" => "n",
                    _ => "t",
                };
                i += 2;
                continue;
            }
        } else if !args[i].starts_with('-') {
            files.push(args[i].clone());
        }
        i += 1;
    }
    let (inputs, stderr, code) = read_inputs(sess, &files, stdin, "nl");
    let mut out = String::new();
    let mut n = 1usize;
    for (_, content) in inputs {
        for line in split_lines_keep_empty(&content) {
            let should_num = match body_style {
                "a" => true,
                "n" => false,
                _ => !line.is_empty(),
            };
            if should_num {
                out.push_str(&format!("{:6}\t{}\n", n, line));
                n += 1;
            } else {
                out.push_str(&format!("       {}\n", line));
            }
        }
    }
    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn cmd_base64(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut decode = false;
    let mut files = Vec::new();
    for a in args {
        if a == "-d" || a == "--decode" {
            decode = true;
        } else if !a.starts_with('-') {
            files.push(a.clone());
        }
    }
    let (inputs, stderr, code) = read_inputs(sess, &files, stdin, "base64");
    let combined: String = inputs.into_iter().map(|(_, s)| s).collect();
    if decode {
        match base64_decode(&combined) {
            Ok(bytes) => ExecResult {
                stdout: String::from_utf8_lossy(&bytes).into_owned(),
                stderr,
                exit_code: code,
            },
            Err(e) => ExecResult::err(format!("base64: {}\n", e), 1),
        }
    } else {
        let mut encoded = base64_encode(combined.as_bytes());
        if !encoded.is_empty() {
            encoded.push('\n');
        }
        ExecResult {
            stdout: encoded,
            stderr,
            exit_code: code,
        }
    }
}

const B64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(B64_TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(B64_TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(B64_TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut vals = Vec::new();
    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            vals.push(64u8);
        } else if let Some(pos) = B64_TABLE.iter().position(|&c| c == b) {
            vals.push(pos as u8);
        } else {
            return Err("invalid input".to_string());
        }
    }
    if vals.len() % 4 != 0 {
        return Err("invalid input".to_string());
    }
    let mut out = Vec::new();
    for chunk in vals.chunks(4) {
        let a = chunk[0] as u32;
        let b = chunk[1] as u32;
        let c = chunk[2];
        let d = chunk[3];
        out.push(((a << 2) | (b >> 4)) as u8);
        if c != 64 {
            out.push((((b & 0x0f) << 4) | ((c as u32) >> 2)) as u8);
        }
        if d != 64 {
            out.push(((((c as u32) & 0x03) << 6) | (d as u32)) as u8);
        }
    }
    Ok(out)
}

fn cmd_xargs(
    sess: &mut BashSession,
    args: &[String],
    stdin: &str,
    flow: &mut Flow,
) -> ExecResult {
    let mut max_args: Option<usize> = None;
    let mut replace_str: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-n" => {
                if let Some(v) = args.get(i + 1) {
                    max_args = v.parse().ok();
                    i += 2;
                    continue;
                }
            }
            "-I" => {
                if let Some(v) = args.get(i + 1) {
                    replace_str = Some(v.clone());
                    i += 2;
                    continue;
                }
            }
            s if s.starts_with('-') => {
                i += 1;
                continue;
            }
            _ => break,
        }
        i += 1;
    }

    let cmd_name = args.get(i).map(|s| s.as_str()).unwrap_or("echo");
    let base_args: Vec<String> = if i + 1 < args.len() {
        args[i + 1..].to_vec()
    } else {
        Vec::new()
    };

    let mut out = String::new();
    let mut stderr = String::new();
    let mut code = 0;

    if let Some(placeholder) = replace_str {
        for line in split_lines_keep_empty(stdin) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let replaced: Vec<String> = base_args
                .iter()
                .map(|a| a.replace(&placeholder, trimmed))
                .collect();
            let r = sess.invoke_command(cmd_name, &replaced, "", flow);
            out.push_str(&r.stdout);
            stderr.push_str(&r.stderr);
            if r.exit_code != 0 {
                code = r.exit_code;
            }
        }
    } else {
        let items: Vec<String> = stdin.split_whitespace().map(|s| s.to_string()).collect();
        if items.is_empty() {
            let r = sess.invoke_command(cmd_name, &base_args, "", flow);
            return r;
        }
        let chunk_size = max_args.unwrap_or(items.len()).max(1);
        for chunk in items.chunks(chunk_size) {
            let mut call_args = base_args.clone();
            call_args.extend_from_slice(chunk);
            let r = sess.invoke_command(cmd_name, &call_args, "", flow);
            out.push_str(&r.stdout);
            stderr.push_str(&r.stderr);
            if r.exit_code != 0 {
                code = r.exit_code;
            }
        }
    }

    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn cmd_awk(sess: &BashSession, args: &[String], stdin: &str) -> ExecResult {
    let mut fs: Option<String> = None;
    let mut prog: Option<String> = None;
    let mut files = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "-F" {
            if let Some(s) = args.get(i + 1) {
                fs = Some(s.clone());
                i += 2;
                continue;
            }
        } else if let Some(rest) = a.strip_prefix("-F") {
            fs = Some(rest.to_string());
        } else if prog.is_none() {
            prog = Some(a.to_string());
        } else {
            files.push(a.to_string());
        }
        i += 1;
    }

    let Some(program) = prog else {
        return ExecResult::err("awk: missing program\n", 1);
    };

    let (inputs, stderr, code) = read_inputs(sess, &files, stdin, "awk");
    let mut out = String::new();
    let mut nr = 0usize;
    let mut vars: BTreeMap<String, f64> = BTreeMap::new();

    // Parse simple awk rules: `[pattern] { action }`
    let rules = parse_awk_rules(&program);
    for (pat, act) in &rules {
        if pat == "BEGIN" {
            eval_awk_action(act, "", &[], 0, &mut vars, &mut out);
        }
    }

    for (_, content) in inputs {
        for line in split_lines_keep_empty(&content) {
            nr += 1;
            let fields: Vec<String> = if let Some(sep) = &fs {
                line.split(sep.as_str()).map(|s| s.to_string()).collect()
            } else {
                line.split_whitespace().map(|s| s.to_string()).collect()
            };
            for (pat, act) in &rules {
                if pat == "BEGIN" || pat == "END" {
                    continue;
                }
                let matched = if pat.is_empty() {
                    true
                } else if let Some(re_s) = pat.strip_prefix('/').and_then(|s| s.strip_suffix('/')) {
                    regex_match(re_s, line, true, false)
                } else {
                    true
                };
                if matched {
                    eval_awk_action(act, line, &fields, nr, &mut vars, &mut out);
                }
            }
        }
    }

    for (pat, act) in &rules {
        if pat == "END" {
            eval_awk_action(act, "", &[], nr, &mut vars, &mut out);
        }
    }

    ExecResult {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn parse_awk_rules(prog: &str) -> Vec<(String, String)> {
    let mut rules = Vec::new();
    let chars: Vec<char> = prog.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }
        let pat_start = i;
        while i < chars.len() && chars[i] != '{' {
            i += 1;
        }
        let pat = chars[pat_start..i].iter().collect::<String>().trim().to_string();
        if i < chars.len() && chars[i] == '{' {
            i += 1;
            let act_start = i;
            let mut depth = 1usize;
            while i < chars.len() && depth > 0 {
                if chars[i] == '{' {
                    depth += 1;
                } else if chars[i] == '}' {
                    depth -= 1;
                }
                if depth > 0 {
                    i += 1;
                }
            }
            let act = chars[act_start..i].iter().collect::<String>().trim().to_string();
            if i < chars.len() {
                i += 1;
            }
            rules.push((pat, act));
        }
    }
    rules
}

fn eval_awk_action(
    action: &str,
    line: &str,
    fields: &[String],
    nr: usize,
    vars: &mut BTreeMap<String, f64>,
    out: &mut String,
) {
    for stmt in action.split(';') {
        let s = stmt.trim();
        if s.is_empty() {
            continue;
        }
        if let Some(rest) = s.strip_prefix("print") {
            let exprs = rest.trim();
            if exprs.is_empty() {
                out.push_str(line);
                out.push('\n');
            } else {
                let parts: Vec<String> = exprs
                    .split(',')
                    .map(|e| eval_awk_expr(e.trim(), line, fields, nr, vars))
                    .collect();
                out.push_str(&parts.join(" "));
                out.push('\n');
            }
        } else if let Some((lhs, rhs)) = s.split_once("+=") {
            let k = lhs.trim().to_string();
            let v: f64 = eval_awk_expr(rhs.trim(), line, fields, nr, vars)
                .parse()
                .unwrap_or(0.0);
            *vars.entry(k).or_insert(0.0) += v;
        } else if let Some((lhs, rhs)) = s.split_once('=') {
            let k = lhs.trim().to_string();
            let v: f64 = eval_awk_expr(rhs.trim(), line, fields, nr, vars)
                .parse()
                .unwrap_or(0.0);
            vars.insert(k, v);
        }
    }
}

fn eval_awk_expr(
    expr: &str,
    line: &str,
    fields: &[String],
    nr: usize,
    vars: &BTreeMap<String, f64>,
) -> String {
    if (expr.starts_with('"') && expr.ends_with('"')) && expr.len() >= 2 {
        return expr[1..expr.len() - 1].to_string();
    }
    if expr == "$0" {
        return line.to_string();
    }
    if expr == "NR" {
        return nr.to_string();
    }
    if expr == "NF" {
        return fields.len().to_string();
    }
    if expr == "$NF" {
        return fields.last().cloned().unwrap_or_default();
    }
    if let Some(rest) = expr.strip_prefix('$') {
        if let Ok(n) = rest.parse::<usize>() {
            if n == 0 {
                return line.to_string();
            }
            return fields.get(n - 1).cloned().unwrap_or_default();
        }
    }
    if let Some(v) = vars.get(expr) {
        if (*v - v.trunc()).abs() < f64::EPSILON {
            return format!("{}", *v as i64);
        }
        return format!("{}", v);
    }
    expr.to_string()
}

// ---------------------------------------------------------------------------
// System & misc coreutils
// ---------------------------------------------------------------------------

fn cmd_uname(args: &[String]) -> ExecResult {
    let mut s = false;
    let mut n = false;
    let mut r = false;
    let mut v = false;
    let mut m = false;
    let mut o = false;

    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for c in a[1..].chars() {
                match c {
                    'a' => {
                        s = true;
                        n = true;
                        r = true;
                        v = true;
                        m = true;
                        o = true;
                    }
                    's' => s = true,
                    'n' => n = true,
                    'r' => r = true,
                    'v' => v = true,
                    'm' => m = true,
                    'o' => o = true,
                    _ => {}
                }
            }
        }
    }
    if !s && !n && !r && !v && !m && !o {
        s = true;
    }
    let mut parts = Vec::new();
    if s {
        parts.push("Linux");
    }
    if n {
        parts.push("vibeos");
    }
    if r {
        parts.push("6.1.0-vibeos");
    }
    if v {
        parts.push("#1 SMP PREEMPT");
    }
    if m {
        parts.push("x86_64");
    }
    if o {
        parts.push("GNU/Linux");
    }
    ExecResult::ok(format!("{}\n", parts.join(" ")))
}

fn cmd_id(sess: &BashSession, args: &[String]) -> ExecResult {
    let user = sess.env.get("USER").map(|s| s.as_str()).unwrap_or("user");
    let mut opt_u = false;
    let mut opt_g = false;
    let mut opt_n = false;
    for a in args {
        if a.starts_with('-') {
            for c in a[1..].chars() {
                match c {
                    'u' => opt_u = true,
                    'g' => opt_g = true,
                    'n' => opt_n = true,
                    _ => {}
                }
            }
        }
    }
    if opt_u || opt_g {
        if opt_n {
            return ExecResult::ok(format!("{}\n", user));
        }
        return ExecResult::ok("1000\n");
    }
    ExecResult::ok(format!("uid=1000({}) gid=1000({}) groups=1000({})\n", user, user, user))
}

fn cmd_date(args: &[String]) -> ExecResult {
    let fmt = args
        .iter()
        .find(|a| a.starts_with('+'))
        .map(|s| &s[1..]);
    // Deterministic UTC date formatting (1970-01-01 or current UNIX epoch from std::time)
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (year, month, day, hour, min, sec) = epoch_to_utc(secs);

    let out = match fmt {
        None => format!(
            "{:04}-{:02}-{:02} {:02}:{:02}:{:02} UTC\n",
            year, month, day, hour, min, sec
        ),
        Some(f) => {
            let mut s = String::new();
            let bytes = f.as_bytes();
            let mut i = 0;
            while i < bytes.len() {
                if bytes[i] == b'%' && i + 1 < bytes.len() {
                    i += 1;
                    match bytes[i] {
                        b'Y' => s.push_str(&format!("{:04}", year)),
                        b'm' => s.push_str(&format!("{:02}", month)),
                        b'd' => s.push_str(&format!("{:02}", day)),
                        b'H' => s.push_str(&format!("{:02}", hour)),
                        b'M' => s.push_str(&format!("{:02}", min)),
                        b'S' => s.push_str(&format!("{:02}", sec)),
                        b's' => s.push_str(&secs.to_string()),
                        b'F' => s.push_str(&format!("{:04}-{:02}-{:02}", year, month, day)),
                        b'T' => s.push_str(&format!("{:02}:{:02}:{:02}", hour, min, sec)),
                        b'%' => s.push('%'),
                        other => {
                            s.push('%');
                            s.push(other as char);
                        }
                    }
                    i += 1;
                } else {
                    s.push(bytes[i] as char);
                    i += 1;
                }
            }
            s.push('\n');
            s
        }
    };
    ExecResult::ok(out)
}

fn epoch_to_utc(secs: u64) -> (i64, u32, u32, u32, u32, u32) {
    let sec = (secs % 60) as u32;
    let min = ((secs / 60) % 60) as u32;
    let hour = ((secs / 3600) % 24) as u32;
    let z = (secs / 86400) as i64 + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (year, m as u32, d as u32, hour, min, sec)
}

fn cmd_seq(args: &[String]) -> ExecResult {
    let mut sep = "\n".to_string();
    let mut equal_width = false;
    let mut nums = Vec::new();
    let mut i = 0;
    while i < args.len() {
        if args[i] == "-s" {
            if let Some(s) = args.get(i + 1) {
                sep = s.clone();
                i += 2;
                continue;
            }
        } else if args[i] == "-w" {
            equal_width = true;
        } else {
            nums.push(args[i].as_str());
        }
        i += 1;
    }

    let (first, step, last): (i64, i64, i64) = match nums.len() {
        1 => (1, 1, nums[0].parse().unwrap_or(0)),
        2 => (
            nums[0].parse().unwrap_or(1),
            1,
            nums[1].parse().unwrap_or(0),
        ),
        3 => (
            nums[0].parse().unwrap_or(1),
            nums[1].parse().unwrap_or(1),
            nums[2].parse().unwrap_or(0),
        ),
        _ => return ExecResult::err("seq: missing operand\n", 1),
    };

    if step == 0 {
        return ExecResult::err("seq: invalid Zero increment value: '0'\n", 1);
    }

    let width = if equal_width {
        first.to_string().len().max(last.to_string().len())
    } else {
        0
    };

    let mut items = Vec::new();
    let mut cur = first;
    while (step > 0 && cur <= last) || (step < 0 && cur >= last) {
        if equal_width {
            items.push(format!("{:0width$}", cur, width = width));
        } else {
            items.push(cur.to_string());
        }
        cur += step;
        if items.len() > 100_000 {
            break;
        }
    }

    if items.is_empty() {
        return ExecResult::ok("");
    }
    ExecResult::ok(format!("{}\n", items.join(&sep)))
}

fn cmd_expr(args: &[String]) -> ExecResult {
    if args.is_empty() {
        return ExecResult::err("expr: missing operand\n", 2);
    }
    if args[0] == "length" && args.len() == 2 {
        let len = args[1].chars().count();
        return ExecResult {
            stdout: format!("{}\n", len),
            stderr: String::new(),
            exit_code: if len == 0 { 1 } else { 0 },
        };
    }
    if args[0] == "substr" && args.len() == 4 {
        let pos: usize = args[2].parse().unwrap_or(1);
        let len: usize = args[3].parse().unwrap_or(0);
        let chars: Vec<char> = args[1].chars().collect();
        let start = pos.saturating_sub(1).min(chars.len());
        let end = (start + len).min(chars.len());
        let sub: String = chars[start..end].iter().collect();
        return ExecResult {
            stdout: format!("{}\n", sub),
            stderr: String::new(),
            exit_code: if sub.is_empty() { 1 } else { 0 },
        };
    }
    if args.len() == 3 {
        let l = &args[0];
        let op = args[1].as_str();
        let r = &args[2];
        if op == ":" {
            let pat = format!("^{}", r);
            if let Ok(re) = Regex::compile(&pat, false, false) {
                if let Some((s, e, caps)) = re.find_from(l, 0) {
                    if let Some(Some((cs, ce))) = caps.first() {
                        let sub = &l[*cs..*ce];
                        return ExecResult {
                            stdout: format!("{}\n", sub),
                            stderr: String::new(),
                            exit_code: if sub.is_empty() { 1 } else { 0 },
                        };
                    }
                    let mlen = e - s;
                    return ExecResult {
                        stdout: format!("{}\n", mlen),
                        stderr: String::new(),
                        exit_code: if mlen == 0 { 1 } else { 0 },
                    };
                }
            }
            return ExecResult {
                stdout: "0\n".to_string(),
                stderr: String::new(),
                exit_code: 1,
            };
        }

        if let (Ok(a), Ok(b)) = (l.parse::<i64>(), r.parse::<i64>()) {
            let res = match op {
                "+" => a + b,
                "-" => a - b,
                "*" => a * b,
                "/" => {
                    if b == 0 {
                        return ExecResult::err("expr: division by zero\n", 2);
                    }
                    a / b
                }
                "%" => {
                    if b == 0 {
                        return ExecResult::err("expr: division by zero\n", 2);
                    }
                    a % b
                }
                "=" | "==" => i64::from(a == b),
                "!=" => i64::from(a != b),
                "<" => i64::from(a < b),
                "<=" => i64::from(a <= b),
                ">" => i64::from(a > b),
                ">=" => i64::from(a >= b),
                _ => return ExecResult::err(format!("expr: syntax error: {}\n", op), 2),
            };
            return ExecResult {
                stdout: format!("{}\n", res),
                stderr: String::new(),
                exit_code: if res == 0 { 1 } else { 0 },
            };
        }

        let cmp = match op {
            "=" | "==" => i64::from(l == r),
            "!=" => i64::from(l != r),
            "<" => i64::from(l < r),
            "<=" => i64::from(l <= r),
            ">" => i64::from(l > r),
            ">=" => i64::from(l >= r),
            _ => return ExecResult::err("expr: non-integer argument\n", 2),
        };
        return ExecResult {
            stdout: format!("{}\n", cmp),
            stderr: String::new(),
            exit_code: if cmp == 0 { 1 } else { 0 },
        };
    }

    if args.len() == 1 {
        let is_zero = args[0].is_empty() || args[0] == "0";
        return ExecResult {
            stdout: format!("{}\n", args[0]),
            stderr: String::new(),
            exit_code: if is_zero { 1 } else { 0 },
        };
    }

    ExecResult::err("expr: syntax error\n", 2)
}

// ---------------------------------------------------------------------------
// Pure-Rust BRE/ERE Regex engine (zero external dependencies)
// ---------------------------------------------------------------------------

pub fn regex_match(pattern: &str, text: &str, extended: bool, ignore_case: bool) -> bool {
    Regex::compile(pattern, extended, ignore_case)
        .map(|re| re.is_match(text))
        .unwrap_or(false)
}

#[derive(Debug, Clone)]
enum ReNode {
    Seq(Vec<ReNode>),
    Alt(Vec<ReNode>),
    Repeat {
        inner: Box<ReNode>,
        min: usize,
        max: Option<usize>,
    },
    Group {
        index: usize,
        inner: Box<ReNode>,
    },
    AnchorStart,
    AnchorEnd,
    WordBoundary,
    Any,
    Lit(char),
    Class {
        negate: bool,
        ranges: Vec<(char, char)>,
    },
}

#[derive(Debug, Clone)]
pub struct Regex {
    root: ReNode,
    num_groups: usize,
    ignore_case: bool,
}

impl Regex {
    pub fn compile(pattern: &str, extended: bool, ignore_case: bool) -> Result<Self, String> {
        let chars: Vec<char> = pattern.chars().collect();
        let mut p = ReParser {
            chars: &chars,
            pos: 0,
            extended,
            num_groups: 0,
        };
        let root = p.parse_alt()?;
        Ok(Self {
            root,
            num_groups: p.num_groups,
            ignore_case,
        })
    }

    pub fn is_match(&self, text: &str) -> bool {
        self.find_from(text, 0).is_some()
    }

    pub fn find_from(
        &self,
        text: &str,
        start_byte: usize,
    ) -> Option<(usize, usize, Vec<Option<(usize, usize)>>)> {
        let chars: Vec<(usize, char)> = text.char_indices().collect();
        let mut start_idx = chars
            .iter()
            .position(|&(b, _)| b >= start_byte)
            .unwrap_or(chars.len());
        if start_byte > text.len() {
            return None;
        }
        while start_idx <= chars.len() {
            let mut caps = vec![None; self.num_groups];
            if let Some(end_idx) = self.match_node(&self.root, &chars, start_idx, &mut caps) {
                let s_byte = chars.get(start_idx).map(|&(b, _)| b).unwrap_or(text.len());
                let e_byte = chars.get(end_idx).map(|&(b, _)| b).unwrap_or(text.len());
                let byte_caps = caps
                    .into_iter()
                    .map(|c| {
                        c.map(|(cs, ce)| {
                            (
                                chars.get(cs).map(|&(b, _)| b).unwrap_or(text.len()),
                                chars.get(ce).map(|&(b, _)| b).unwrap_or(text.len()),
                            )
                        })
                    })
                    .collect();
                return Some((s_byte, e_byte, byte_caps));
            }
            start_idx += 1;
        }
        None
    }

    pub fn replace(&self, text: &str, replacement: &str, global: bool) -> (String, bool) {
        let mut out = String::new();
        let mut pos = 0usize;
        let mut replaced = false;

        while pos <= text.len() {
            if let Some((s, e, caps)) = self.find_from(text, pos) {
                replaced = true;
                out.push_str(&text[pos..s]);
                out.push_str(&expand_sed_replacement(replacement, &text[s..e], text, &caps));
                if !global {
                    out.push_str(&text[e..]);
                    return (out, true);
                }
                if e == s {
                    if let Some(ch) = text[e..].chars().next() {
                        out.push(ch);
                        pos = e + ch.len_utf8();
                    } else {
                        break;
                    }
                } else {
                    pos = e;
                }
            } else {
                out.push_str(&text[pos..]);
                break;
            }
        }
        (out, replaced)
    }

    fn match_node(
        &self,
        node: &ReNode,
        chars: &[(usize, char)],
        pos: usize,
        caps: &mut [Option<(usize, usize)>],
    ) -> Option<usize> {
        let mut results = Vec::new();
        self.match_all(node, chars, pos, caps, &mut results);
        results.into_iter().next().map(|(end, final_caps)| {
            caps.clone_from_slice(&final_caps);
            end
        })
    }

    fn match_all(
        &self,
        node: &ReNode,
        chars: &[(usize, char)],
        pos: usize,
        caps: &[Option<(usize, usize)>],
        out: &mut Vec<(usize, Vec<Option<(usize, usize)>>)>,
    ) {
        match node {
            ReNode::AnchorStart => {
                if pos == 0 {
                    out.push((pos, caps.to_vec()));
                }
            }
            ReNode::AnchorEnd => {
                if pos == chars.len() {
                    out.push((pos, caps.to_vec()));
                }
            }
            ReNode::WordBoundary => {
                let prev_w = pos > 0 && is_word_char(chars[pos - 1].1);
                let cur_w = pos < chars.len() && is_word_char(chars[pos].1);
                if prev_w != cur_w {
                    out.push((pos, caps.to_vec()));
                }
            }
            ReNode::Any => {
                if pos < chars.len() && chars[pos].1 != '\n' {
                    out.push((pos + 1, caps.to_vec()));
                }
            }
            ReNode::Lit(c) => {
                if pos < chars.len() && self.char_eq(*c, chars[pos].1) {
                    out.push((pos + 1, caps.to_vec()));
                }
            }
            ReNode::Class { negate, ranges } => {
                if pos < chars.len() {
                    let ch = chars[pos].1;
                    let matched = ranges.iter().any(|&(a, b)| {
                        if self.ignore_case {
                            let lc = ch.to_ascii_lowercase();
                            lc >= a.to_ascii_lowercase() && lc <= b.to_ascii_lowercase()
                        } else {
                            ch >= a && ch <= b
                        }
                    });
                    if if *negate { !matched } else { matched } {
                        out.push((pos + 1, caps.to_vec()));
                    }
                }
            }
            ReNode::Group { index, inner } => {
                let mut inner_res = Vec::new();
                self.match_all(inner, chars, pos, caps, &mut inner_res);
                for (end, mut c) in inner_res {
                    if *index < c.len() {
                        c[*index] = Some((pos, end));
                    }
                    out.push((end, c));
                }
            }
            ReNode::Alt(branches) => {
                for b in branches {
                    self.match_all(b, chars, pos, caps, out);
                }
            }
            ReNode::Seq(items) => {
                let mut states = vec![(pos, caps.to_vec())];
                for item in items {
                    let mut next = Vec::new();
                    for (p, c) in &states {
                        self.match_all(item, chars, *p, c, &mut next);
                    }
                    states = next;
                    if states.is_empty() {
                        break;
                    }
                }
                out.extend(states);
            }
            ReNode::Repeat { inner, min, max } => {
                let mut levels: Vec<Vec<(usize, Vec<Option<(usize, usize)>>)>> =
                    vec![vec![(pos, caps.to_vec())]];
                let limit = max.unwrap_or(chars.len() - pos + 1);
                for _ in 0..limit {
                    let prev = levels.last().unwrap();
                    let mut next = Vec::new();
                    for (p, c) in prev {
                        let mut step = Vec::new();
                        self.match_all(inner, chars, *p, c, &mut step);
                        for (np, nc) in step {
                            if np > *p || levels.len() <= *min {
                                next.push((np, nc));
                            }
                        }
                    }
                    if next.is_empty() {
                        break;
                    }
                    levels.push(next);
                }
                // Greedy: longest match first
                for count in (*min..levels.len()).rev() {
                    out.extend(levels[count].clone());
                }
            }
        }
    }

    fn char_eq(&self, a: char, b: char) -> bool {
        if self.ignore_case {
            a.eq_ignore_ascii_case(&b)
        } else {
            a == b
        }
    }
}

fn is_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn expand_sed_replacement(
    rep: &str,
    full_match: &str,
    text: &str,
    caps: &[Option<(usize, usize)>],
) -> String {
    let mut out = String::new();
    let chars: Vec<char> = rep.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '&' {
            out.push_str(full_match);
            i += 1;
        } else if chars[i] == '\\' && i + 1 < chars.len() {
            let next = chars[i + 1];
            if ('1'..='9').contains(&next) {
                let idx = (next as u8 - b'1') as usize;
                if let Some(Some((s, e))) = caps.get(idx) {
                    out.push_str(&text[*s..*e]);
                }
            } else if next == 'n' {
                out.push('\n');
            } else if next == 't' {
                out.push('\t');
            } else {
                out.push(next);
            }
            i += 2;
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

struct ReParser<'a> {
    chars: &'a [char],
    pos: usize,
    extended: bool,
    num_groups: usize,
}

impl<'a> ReParser<'a> {
    fn peek(&self) -> Option<char> {
        self.chars.get(self.pos).copied()
    }

    fn parse_alt(&mut self) -> Result<ReNode, String> {
        let mut branches = vec![self.parse_seq()?];
        loop {
            if self.extended && self.peek() == Some('|') {
                self.pos += 1;
                branches.push(self.parse_seq()?);
            } else if !self.extended
                && self.peek() == Some('\\')
                && self.chars.get(self.pos + 1) == Some(&'|')
            {
                self.pos += 2;
                branches.push(self.parse_seq()?);
            } else {
                break;
            }
        }
        if branches.len() == 1 {
            Ok(branches.pop().unwrap())
        } else {
            Ok(ReNode::Alt(branches))
        }
    }

    fn parse_seq(&mut self) -> Result<ReNode, String> {
        let mut items = Vec::new();
        while let Some(c) = self.peek() {
            if self.extended && (c == '|' || c == ')') {
                break;
            }
            if !self.extended
                && c == '\\'
                && matches!(self.chars.get(self.pos + 1), Some(&'|') | Some(&')'))
            {
                break;
            }
            let atom = self.parse_atom()?;
            let quantified = self.parse_quantifier(atom)?;
            items.push(quantified);
        }
        if items.len() == 1 {
            Ok(items.pop().unwrap())
        } else {
            Ok(ReNode::Seq(items))
        }
    }

    fn parse_atom(&mut self) -> Result<ReNode, String> {
        let c = self.peek().ok_or_else(|| "unexpected end of regex".to_string())?;
        match c {
            '^' => {
                self.pos += 1;
                Ok(ReNode::AnchorStart)
            }
            '$' => {
                self.pos += 1;
                Ok(ReNode::AnchorEnd)
            }
            '.' => {
                self.pos += 1;
                Ok(ReNode::Any)
            }
            '[' => self.parse_class(),
            '(' if self.extended => {
                self.pos += 1;
                let idx = self.num_groups;
                self.num_groups += 1;
                let inner = self.parse_alt()?;
                if self.peek() != Some(')') {
                    return Err("unclosed '(' in regex".to_string());
                }
                self.pos += 1;
                Ok(ReNode::Group {
                    index: idx,
                    inner: Box::new(inner),
                })
            }
            '\\' => {
                self.pos += 1;
                let Some(next) = self.peek() else {
                    return Ok(ReNode::Lit('\\'));
                };
                if !self.extended && next == '(' {
                    self.pos += 1;
                    let idx = self.num_groups;
                    self.num_groups += 1;
                    let inner = self.parse_alt()?;
                    if self.peek() == Some('\\') && self.chars.get(self.pos + 1) == Some(&')') {
                        self.pos += 2;
                    } else {
                        return Err("unclosed '\\(' in regex".to_string());
                    }
                    return Ok(ReNode::Group {
                        index: idx,
                        inner: Box::new(inner),
                    });
                }
                self.pos += 1;
                match next {
                    'd' => Ok(ReNode::Class {
                        negate: false,
                        ranges: vec![('0', '9')],
                    }),
                    'w' => Ok(ReNode::Class {
                        negate: false,
                        ranges: vec![('0', '9'), ('A', 'Z'), ('a', 'z'), ('_', '_')],
                    }),
                    's' => Ok(ReNode::Class {
                        negate: false,
                        ranges: vec![(' ', ' '), ('\t', '\t'), ('\n', '\n'), ('\r', '\r')],
                    }),
                    'b' => Ok(ReNode::WordBoundary),
                    other => Ok(ReNode::Lit(other)),
                }
            }
            other => {
                self.pos += 1;
                Ok(ReNode::Lit(other))
            }
        }
    }

    fn parse_class(&mut self) -> Result<ReNode, String> {
        self.pos += 1; // skip '['
        let negate = if self.peek() == Some('^') {
            self.pos += 1;
            true
        } else {
            false
        };
        let mut ranges = Vec::new();
        while let Some(c) = self.peek() {
            if c == ']' && !ranges.is_empty() {
                self.pos += 1;
                return Ok(ReNode::Class { negate, ranges });
            }
            if c == '[' && self.chars.get(self.pos + 1) == Some(&':') {
                let start = self.pos + 2;
                let mut end = start;
                while end + 1 < self.chars.len()
                    && !(self.chars[end] == ':' && self.chars[end + 1] == ']')
                {
                    end += 1;
                }
                let class: String = self.chars[start..end].iter().collect();
                match class.as_str() {
                    "digit" => ranges.push(('0', '9')),
                    "lower" => ranges.push(('a', 'z')),
                    "upper" => ranges.push(('A', 'Z')),
                    "alpha" => {
                        ranges.push(('A', 'Z'));
                        ranges.push(('a', 'z'));
                    }
                    "alnum" => {
                        ranges.push(('0', '9'));
                        ranges.push(('A', 'Z'));
                        ranges.push(('a', 'z'));
                    }
                    "space" => {
                        ranges.push((' ', ' '));
                        ranges.push(('\t', '\t'));
                    }
                    _ => {}
                }
                self.pos = (end + 2).min(self.chars.len());
                continue;
            }
            self.pos += 1;
            if self.peek() == Some('-') && self.chars.get(self.pos + 1).is_some_and(|&x| x != ']') {
                self.pos += 1;
                let end = self.peek().unwrap();
                self.pos += 1;
                ranges.push((c, end));
            } else {
                ranges.push((c, c));
            }
        }
        Err("unclosed '[' in regex".to_string())
    }

    fn parse_quantifier(&mut self, atom: ReNode) -> Result<ReNode, String> {
        let Some(c) = self.peek() else {
            return Ok(atom);
        };
        if c == '*' {
            self.pos += 1;
            return Ok(ReNode::Repeat {
                inner: Box::new(atom),
                min: 0,
                max: None,
            });
        }
        if self.extended && c == '+' {
            self.pos += 1;
            return Ok(ReNode::Repeat {
                inner: Box::new(atom),
                min: 1,
                max: None,
            });
        }
        if self.extended && c == '?' {
            self.pos += 1;
            return Ok(ReNode::Repeat {
                inner: Box::new(atom),
                min: 0,
                max: Some(1),
            });
        }
        if !self.extended && c == '\\' {
            match self.chars.get(self.pos + 1) {
                Some('+') => {
                    self.pos += 2;
                    return Ok(ReNode::Repeat {
                        inner: Box::new(atom),
                        min: 1,
                        max: None,
                    });
                }
                Some('?') => {
                    self.pos += 2;
                    return Ok(ReNode::Repeat {
                        inner: Box::new(atom),
                        min: 0,
                        max: Some(1),
                    });
                }
                _ => {}
            }
        }
        if self.extended && c == '{' {
            let save = self.pos;
            self.pos += 1;
            let n1 = self.read_uint();
            let (min, max) = if self.peek() == Some(',') {
                self.pos += 1;
                let n2 = self.read_uint();
                (n1.unwrap_or(0), n2)
            } else {
                (n1.unwrap_or(0), n1)
            };
            if self.peek() == Some('}') {
                self.pos += 1;
                return Ok(ReNode::Repeat {
                    inner: Box::new(atom),
                    min,
                    max,
                });
            }
            self.pos = save;
        }
        Ok(atom)
    }

    fn read_uint(&mut self) -> Option<usize> {
        let start = self.pos;
        while let Some(c) = self.peek() {
            if c.is_ascii_digit() {
                self.pos += 1;
            } else {
                break;
            }
        }
        if self.pos > start {
            self.chars[start..self.pos].iter().collect::<String>().parse().ok()
        } else {
            None
        }
    }
}

#[allow(dead_code)]
fn _keep_normalize_used() {
    let _ = normalize_posix_path("/");
}
