//! Complete `cmd.exe` / `.bat` / `.cmd` lexer, parser, variable expander,
//! and `SET /A` arithmetic expression evaluator.

use std::collections::BTreeMap;

/// Metadata about a file used when expanding `%~a`, `%~t`, and `%~z` modifiers.
#[derive(Debug, Clone, Default)]
pub struct PathMeta {
    pub attributes: String,
    pub timestamp: String,
    pub size: u64,
}

/// Context for expanding `%VAR%`, `%0`..`%9`, `%*`, `%~dpnx0`, and `FOR` variables.
pub struct ExpansionContext<'a> {
    pub get_var: &'a dyn Fn(&str) -> Option<String>,
    pub args: &'a [String],
    pub shift_offset: usize,
    pub cwd: &'a str,
    pub batch_mode: bool,
    pub for_vars: &'a BTreeMap<char, String>,
    pub get_meta: Option<&'a dyn Fn(&str) -> Option<PathMeta>>,
}

/// Perform `cmd.exe` percent-expansion (`%VAR%`, `%VAR:a=b%`, `%VAR:~off,len%`,
/// `%0`..`%9`, `%*`, `%~dpnx0`, and `%%` -> `%` in batch mode).
pub fn expand_percent(input: &str, ctx: &ExpansionContext<'_>) -> String {
    let chars: Vec<char> = input.chars().collect();
    let len = chars.len();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < len {
        if chars[i] != '%' {
            out.push(chars[i]);
            i += 1;
            continue;
        }

        // Trailing single '%'
        if i + 1 >= len {
            if !ctx.batch_mode {
                out.push('%');
            }
            i += 1;
            continue;
        }

        let next = chars[i + 1];

        // '%%' in batch files collapses to a single '%' (used for FOR %%i)
        if next == '%' {
            out.push('%');
            i += 2;
            continue;
        }

        // '%*' expands to all arguments after %0
        if next == '*' {
            if ctx.args.len() > 1 {
                out.push_str(&ctx.args[1..].join(" "));
            }
            i += 2;
            continue;
        }

        // '%~...' argument or FOR-variable modifier
        if next == '~' {
            if let Some((expanded, consumed)) = try_expand_tilde(&chars[i..], ctx) {
                out.push_str(&expanded);
                i += consumed;
                continue;
            }
        }

        // '%0'..'%'9 positional batch argument
        if next.is_ascii_digit() {
            let idx = (next as u8 - b'0') as usize;
            let val = get_positional_arg(ctx.args, ctx.shift_offset, idx);
            out.push_str(val);
            i += 2;
            continue;
        }

        // Active FOR variable '%x' (when not followed by another '%' forming %VAR%)
        if ctx.for_vars.contains_key(&next) {
            if let Some(val) = ctx.for_vars.get(&next) {
                out.push_str(val);
                i += 2;
                continue;
            }
        }

        // '%VAR%' / '%VAR:old=new%' / '%VAR:~off,len%'
        if let Some(rel_end) = find_closing_delim(&chars[i + 1..], '%') {
            if rel_end > 0 {
                let expr: String = chars[i + 1..i + 1 + rel_end].iter().collect();
                if let Some(val) = eval_var_expr(&expr, ctx.get_var) {
                    out.push_str(&val);
                } else if !ctx.batch_mode {
                    // In interactive cmd.exe, undefined %VAR% stays literal
                    out.push('%');
                    out.push_str(&expr);
                    out.push('%');
                }
                i += rel_end + 2;
                continue;
            }
        }

        // Fallback: preserve '%' in interactive mode, drop in batch mode unless FOR var
        if !ctx.batch_mode {
            out.push('%');
        }
        i += 1;
    }

    out
}

/// Perform `cmd.exe` delayed expansion (`!VAR!`, `!VAR:a=b!`, `!VAR:~off,len!`).
/// Respects `^!` escaping.
pub fn expand_delayed(input: &str, get_var: &dyn Fn(&str) -> Option<String>) -> String {
    let chars: Vec<char> = input.chars().collect();
    let len = chars.len();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < len {
        if chars[i] == '^' && i + 1 < len && chars[i + 1] == '!' {
            out.push('!');
            i += 2;
            continue;
        }
        if chars[i] != '!' {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if let Some(rel_end) = find_closing_delim(&chars[i + 1..], '!') {
            if rel_end > 0 {
                let expr: String = chars[i + 1..i + 1 + rel_end].iter().collect();
                if let Some(val) = eval_var_expr(&expr, get_var) {
                    out.push_str(&val);
                }
                i += rel_end + 2;
                continue;
            }
        }
        // Unmatched '!' is removed in delayed expansion mode
        i += 1;
    }

    out
}

/// Expand active `FOR` loop variables (`%i`, `%%i`, `%~dpnxi`, `%%~dpnxi`) in a string.
pub fn expand_for_vars(
    input: &str,
    for_vars: &BTreeMap<char, String>,
    cwd: &str,
    get_meta: Option<&dyn Fn(&str) -> Option<PathMeta>>,
) -> String {
    if for_vars.is_empty() {
        return input.to_string();
    }
    let chars: Vec<char> = input.chars().collect();
    let len = chars.len();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < len {
        if chars[i] == '%' {
            // Support both %i and %%i
            let pct_count = if i + 1 < len && chars[i + 1] == '%' {
                2
            } else {
                1
            };
            let after_pct = i + pct_count;
            if after_pct < len && chars[after_pct] == '~' {
                // Modifier like %~dpnxi
                let mut j = after_pct + 1;
                let mut mods = String::new();
                while j < len && is_tilde_modifier(chars[j]) {
                    mods.push(chars[j].to_ascii_lowercase());
                    j += 1;
                }
                if j < len {
                    let var_ch = chars[j];
                    if let Some(val) = for_vars.get(&var_ch) {
                        let meta = get_meta.and_then(|f| f(val));
                        out.push_str(&apply_path_modifiers(&mods, val, cwd, meta.as_ref()));
                        i = j + 1;
                        continue;
                    }
                }
            } else if after_pct < len {
                let var_ch = chars[after_pct];
                if let Some(val) = for_vars.get(&var_ch) {
                    out.push_str(val);
                    i = after_pct + 1;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }

    out
}

fn find_closing_delim(slice: &[char], delim: char) -> Option<usize> {
    for (idx, &ch) in slice.iter().enumerate() {
        if ch == delim {
            return Some(idx);
        }
        if ch == '\n' || ch == '\r' {
            return None;
        }
    }
    None
}

fn get_positional_arg(args: &[String], shift_offset: usize, idx: usize) -> &str {
    if idx == 0 {
        args.first().map(|s| s.as_str()).unwrap_or("")
    } else {
        args.get(idx + shift_offset)
            .map(|s| s.as_str())
            .unwrap_or("")
    }
}

fn is_tilde_modifier(c: char) -> bool {
    matches!(
        c.to_ascii_lowercase(),
        'f' | 'd' | 'p' | 'n' | 'x' | 's' | 'a' | 't' | 'z'
    )
}

fn try_expand_tilde(slice: &[char], ctx: &ExpansionContext<'_>) -> Option<(String, usize)> {
    // slice[0] == '%', slice[1] == '~'
    let mut j = 2;
    let mut mods = String::new();
    while j < slice.len() && is_tilde_modifier(slice[j]) {
        mods.push(slice[j].to_ascii_lowercase());
        j += 1;
    }
    if j >= slice.len() {
        return None;
    }
    let target = slice[j];
    if target.is_ascii_digit() {
        let idx = (target as u8 - b'0') as usize;
        let raw = get_positional_arg(ctx.args, ctx.shift_offset, idx);
        let meta = ctx.get_meta.and_then(|f| f(raw));
        let expanded = apply_path_modifiers(&mods, raw, ctx.cwd, meta.as_ref());
        return Some((expanded, j + 1));
    }
    if let Some(raw) = ctx.for_vars.get(&target) {
        let meta = ctx.get_meta.and_then(|f| f(raw));
        let expanded = apply_path_modifiers(&mods, raw, ctx.cwd, meta.as_ref());
        return Some((expanded, j + 1));
    }
    None
}

/// Apply `cmd.exe` `%~` path modifiers (`f`, `d`, `p`, `n`, `x`, `s`, `a`, `t`, `z`)
/// to a raw argument or path value.
pub fn apply_path_modifiers(
    mods: &str,
    raw: &str,
    cwd: &str,
    meta: Option<&PathMeta>,
) -> String {
    let unquoted = strip_outer_quotes(raw);
    if mods.is_empty() {
        return unquoted.to_string();
    }

    let full = resolve_full_windows_path(unquoted, cwd);
    let (drive, dir_path, stem, ext) = split_windows_path(&full);

    let mut prefix_parts = Vec::new();
    if mods.contains('a') {
        let attrs = meta
            .map(|m| m.attributes.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("--a------");
        prefix_parts.push(attrs.to_string());
    }
    if mods.contains('t') {
        let ts = meta
            .map(|m| m.timestamp.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("12/12/2026 12:00 PM");
        prefix_parts.push(ts.to_string());
    }
    if mods.contains('z') {
        let sz = meta.map(|m| m.size).unwrap_or(0);
        prefix_parts.push(sz.to_string());
    }

    let mut path_part = String::new();
    let has_f = mods.contains('f');
    let has_d = mods.contains('d');
    let has_p = mods.contains('p');
    let has_n = mods.contains('n');
    let has_x = mods.contains('x');
    let has_s = mods.contains('s');

    if has_f {
        path_part.push_str(&full);
    } else if has_d || has_p || has_n || has_x {
        if has_d {
            path_part.push_str(&drive);
        }
        if has_p {
            path_part.push_str(&dir_path);
        }
        if has_n {
            path_part.push_str(&stem);
        }
        if has_x {
            path_part.push_str(&ext);
        }
    } else if has_s {
        path_part.push_str(&full);
    } else if prefix_parts.is_empty() {
        path_part.push_str(unquoted);
    }

    if !path_part.is_empty() {
        prefix_parts.push(path_part);
    }

    prefix_parts.join(" ")
}

fn strip_outer_quotes(s: &str) -> &str {
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

/// Resolve a relative or rooted Windows path against `cwd`.
pub fn resolve_full_windows_path(path: &str, cwd: &str) -> String {
    let cleaned = path.replace('/', "\\");
    let combined = if cleaned.len() >= 2 && cleaned.as_bytes()[1] == b':' {
        if cleaned.len() >= 3 && cleaned.as_bytes()[2] == b'\\' {
            cleaned
        } else {
            // Drive-relative like C:foo -> C:\foo
            format!("{}\\{}", &cleaned[..2], &cleaned[2..])
        }
    } else if cleaned.starts_with('\\') {
        let drive = if cwd.len() >= 2 && cwd.as_bytes()[1] == b':' {
            &cwd[..2]
        } else {
            "C:"
        };
        format!("{}{}", drive, cleaned)
    } else if cwd.ends_with('\\') {
        format!("{}{}", cwd, cleaned)
    } else {
        format!("{}\\{}", cwd, cleaned)
    };

    normalize_windows_path(&combined)
}

/// Normalize `.` and `..` components in a Windows path (`C:\a\b\..\c` -> `C:\a\c`).
pub fn normalize_windows_path(path: &str) -> String {
    let s = path.replace('/', "\\");
    let (drive, rest) = if s.len() >= 2 && s.as_bytes()[1] == b':' {
        let d = format!("{}:", (s.as_bytes()[0] as char).to_ascii_uppercase());
        (d, &s[2..])
    } else {
        ("C:".to_string(), s.as_str())
    };

    let mut stack: Vec<&str> = Vec::new();
    for part in rest.split('\\') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            stack.pop();
        } else {
            stack.push(part);
        }
    }

    if stack.is_empty() {
        format!("{}\\", drive)
    } else {
        format!("{}\\{}", drive, stack.join("\\"))
    }
}

fn split_windows_path(full: &str) -> (String, String, String, String) {
    let (drive, rest) = if full.len() >= 2 && full.as_bytes()[1] == b':' {
        (full[..2].to_string(), &full[2..])
    } else {
        (String::new(), full)
    };

    let (dir_path, file_name) = match rest.rfind('\\') {
        Some(pos) => (rest[..=pos].to_string(), &rest[pos + 1..]),
        None => ("\\".to_string(), rest),
    };

    let (stem, ext) = match file_name.rfind('.') {
        Some(dot) if dot > 0 => (file_name[..dot].to_string(), file_name[dot..].to_string()),
        _ => (file_name.to_string(), String::new()),
    };

    (drive, dir_path, stem, ext)
}

/// Evaluate a variable expression inside `%...%` or `!...!`:
/// - `VAR`
/// - `VAR:~offset` or `VAR:~offset,length`
/// - `VAR:old=new` or `VAR:*old=new`
fn eval_var_expr(expr: &str, get_var: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    if let Some(colon_pos) = expr.find(':') {
        let name = &expr[..colon_pos];
        let op = &expr[colon_pos + 1..];
        let val = get_var(name)?;

        if let Some(slice_spec) = op.strip_prefix('~') {
            return Some(eval_substring(&val, slice_spec));
        }
        if let Some(eq_pos) = op.find('=') {
            let pattern = &op[..eq_pos];
            let replacement = &op[eq_pos + 1..];
            return Some(eval_replace(&val, pattern, replacement));
        }
        return Some(val);
    }

    get_var(expr)
}

fn eval_substring(val: &str, spec: &str) -> String {
    let chars: Vec<char> = val.chars().collect();
    let total = chars.len() as isize;
    let mut parts = spec.splitn(2, ',');
    let off_raw: isize = parts
        .next()
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0);
    let len_raw: Option<isize> = parts.next().and_then(|s| s.trim().parse().ok());

    let start = if off_raw < 0 {
        (total + off_raw).max(0)
    } else {
        off_raw.min(total)
    };

    let end = match len_raw {
        None => total,
        Some(l) if l < 0 => (total + l).max(start),
        Some(l) => (start + l).min(total),
    };

    if start >= end {
        String::new()
    } else {
        chars[start as usize..end as usize].iter().collect()
    }
}

fn eval_replace(val: &str, pattern: &str, replacement: &str) -> String {
    if pattern.is_empty() {
        return val.to_string();
    }

    // %VAR:*old=new% removes everything up to and including the first match of `old`
    if let Some(pat) = pattern.strip_prefix('*') {
        if pat.is_empty() {
            return format!("{}{}", replacement, val);
        }
        let val_lower = val.to_ascii_lowercase();
        let pat_lower = pat.to_ascii_lowercase();
        if let Some(pos) = val_lower.find(&pat_lower) {
            let mut out = String::with_capacity(val.len());
            out.push_str(replacement);
            out.push_str(&val[pos + pat.len()..]);
            return out;
        }
        return val.to_string();
    }

    // Case-insensitive global replacement
    let val_lower = val.to_ascii_lowercase();
    let pat_lower = pattern.to_ascii_lowercase();
    let mut out = String::with_capacity(val.len());
    let mut pos = 0;
    while pos < val.len() {
        if let Some(rel) = val_lower[pos..].find(&pat_lower) {
            out.push_str(&val[pos..pos + rel]);
            out.push_str(replacement);
            pos += rel + pattern.len();
        } else {
            out.push_str(&val[pos..]);
            break;
        }
    }
    out
}

// ============================================================================
// Command Line & Batch Script AST and Parser
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RedirTarget {
    File(String),
    Fd(u8),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RedirKind {
    Read,      // < or 0<
    Write,     // > or 1> or 2>
    Append,    // >> or 1>> or 2>>
    DupHandle, // 2>&1, 1>&2
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Redirection {
    pub fd: u8,
    pub kind: RedirKind,
    pub target: RedirTarget,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SimpleCommand {
    pub suppress_echo: bool,
    pub raw_text: String,
    pub redirections: Vec<Redirection>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IfCondition {
    Exist(String),
    Defined(String),
    ErrorLevel(i32),
    CmdExtVersion(i32),
    Compare {
        left: String,
        op: CompareOp,
        right: String,
        case_insensitive: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompareOp {
    Eq,  // == or EQU
    Neq, // NEQ
    Lss, // LSS
    Leq, // LEQ
    Gtr, // GTR
    Geq, // GEQ
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ForKind {
    Standard,
    Dirs,
    Range,
    Recursive(Option<String>),
    FileSet(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommandNode {
    Empty,
    Label(String),
    Comment(String),
    Simple(SimpleCommand),
    Block {
        commands: Vec<CommandNode>,
        redirections: Vec<Redirection>,
        suppress_echo: bool,
    },
    If {
        suppress_echo: bool,
        negated: bool,
        condition: IfCondition,
        then_branch: Box<CommandNode>,
        else_branch: Option<Box<CommandNode>>,
    },
    For {
        suppress_echo: bool,
        kind: ForKind,
        var: char,
        set_expr: String,
        body: Box<CommandNode>,
    },
    Pipeline(Vec<CommandNode>),
    Sequence(Box<CommandNode>, Box<CommandNode>),
    And(Box<CommandNode>, Box<CommandNode>),
    Or(Box<CommandNode>, Box<CommandNode>),
}

/// Group raw batch script lines into logical statements, joining multi-line
/// parenthesized blocks `(...)` and caret `^` line continuations.
pub fn split_batch_statements(script: &str) -> Vec<String> {
    let raw_lines: Vec<&str> = script.lines().collect();
    let mut statements = Vec::new();
    let mut current = String::new();
    let mut paren_depth: i32 = 0;
    let mut in_quotes = false;
    let mut i = 0;

    while i < raw_lines.len() {
        let line = raw_lines[i].trim_end_matches('\r');
        let trimmed = line.trim_start();

        // If we are not inside a block, standalone labels and comments are single lines
        if current.is_empty()
            && paren_depth == 0
            && (trimmed.starts_with(':') || is_rem_line(trimmed))
        {
            statements.push(line.to_string());
            i += 1;
            continue;
        }

        if !current.is_empty() {
            // Caret line continuation joins directly; inside parens, preserve newline as separator
            if current.ends_with('^') && paren_depth == 0 {
                current.pop();
            } else {
                current.push('\n');
            }
        }
        current.push_str(line);

        // Update paren depth and quote state for this line
        let chars: Vec<char> = line.chars().collect();
        let mut c = 0;
        let mut line_in_rem = false;
        // Skip leading whitespace and optional '@'
        while c < chars.len() && (chars[c] == ' ' || chars[c] == '\t' || chars[c] == '@') {
            c += 1;
        }
        if paren_depth == 0 && starts_with_rem(&chars[c..]) {
            line_in_rem = true;
        }
        if !line_in_rem {
            while c < chars.len() {
                let ch = chars[c];
                if ch == '^' && !in_quotes {
                    c += 2;
                    continue;
                }
                if ch == '"' {
                    in_quotes = !in_quotes;
                } else if !in_quotes {
                    if ch == '(' {
                        paren_depth += 1;
                    } else if ch == ')' && paren_depth > 0 {
                        paren_depth -= 1;
                    }
                }
                c += 1;
            }
        }

        let continues_caret = !in_quotes && !line_in_rem && line.ends_with('^');
        if paren_depth == 0 && !continues_caret {
            statements.push(std::mem::take(&mut current));
            in_quotes = false;
        }

        i += 1;
    }

    if !current.is_empty() {
        statements.push(current);
    }

    statements
}

fn is_rem_line(trimmed: &str) -> bool {
    let s = trimmed.strip_prefix('@').unwrap_or(trimmed).trim_start();
    if s.len() < 3 {
        return false;
    }
    s[..3].eq_ignore_ascii_case("rem")
        && (s.len() == 3 || matches!(s.as_bytes()[3], b' ' | b'\t' | b'.' | b'/' | b';'))
}

fn starts_with_rem(chars: &[char]) -> bool {
    if chars.len() < 3 {
        return false;
    }
    chars[0].eq_ignore_ascii_case(&'r')
        && chars[1].eq_ignore_ascii_case(&'e')
        && chars[2].eq_ignore_ascii_case(&'m')
        && (chars.len() == 3 || matches!(chars[3], ' ' | '\t' | '.' | '/' | ';'))
}

/// Parse a single logical command line or multi-line block statement into a `CommandNode`.
pub fn parse_command_line(input: &str) -> CommandNode {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return CommandNode::Empty;
    }

    // Comment '::...'
    if trimmed.starts_with("::") {
        return CommandNode::Comment(trimmed[2..].trim().to_string());
    }

    // Label ':name'
    if let Some(rest) = trimmed.strip_prefix(':') {
        let label = rest
            .split(|c: char| c.is_whitespace() || c == ':')
            .next()
            .unwrap_or("")
            .to_string();
        return CommandNode::Label(label);
    }

    // Check top-level REM before splitting on &, |, etc.
    if is_rem_line(trimmed) {
        return CommandNode::Comment(trimmed.to_string());
    }

    // Check top-level IF or FOR before splitting on & / && / || / |
    // because IF/FOR bodies can contain compound commands.
    let (suppress_echo, body_str) = strip_leading_at(trimmed);
    if starts_with_keyword(body_str, "if") {
        if let Some(node) = parse_if_command(body_str, suppress_echo) {
            return node;
        }
    }
    if starts_with_keyword(body_str, "for") {
        if let Some(node) = parse_for_command(body_str, suppress_echo) {
            return node;
        }
    }

    // Split on top-level &, &&, || (left-to-right, lowest precedence)
    if let Some((lhs, op, rhs)) = split_top_level_chain(trimmed) {
        let left_node = parse_command_line(lhs);
        let right_node = parse_command_line(rhs);
        return match op {
            ChainOp::Seq => CommandNode::Sequence(Box::new(left_node), Box::new(right_node)),
            ChainOp::And => CommandNode::And(Box::new(left_node), Box::new(right_node)),
            ChainOp::Or => CommandNode::Or(Box::new(left_node), Box::new(right_node)),
        };
    }

    // Split on top-level pipes '|'
    let pipe_parts = split_top_level_pipes(trimmed);
    if pipe_parts.len() > 1 {
        let nodes = pipe_parts
            .into_iter()
            .map(parse_command_line)
            .collect();
        return CommandNode::Pipeline(nodes);
    }

    // Parenthesized block '( ... ) [redirections]'
    if body_str.starts_with('(') {
        if let Some((inner, trailing)) = extract_paren_block(body_str) {
            let (_, redirections) = extract_redirections(trailing);
            let stmts = split_batch_statements(inner);
            let commands = stmts
                .into_iter()
                .map(|s| parse_command_line(&s))
                .filter(|n| !matches!(n, CommandNode::Empty))
                .collect();
            return CommandNode::Block {
                commands,
                redirections,
                suppress_echo,
            };
        }
    }

    // Simple command with optional redirections
    let (cmd_text, redirections) = extract_redirections(body_str);
    CommandNode::Simple(SimpleCommand {
        suppress_echo,
        raw_text: cmd_text.trim().to_string(),
        redirections,
    })
}

fn strip_leading_at(s: &str) -> (bool, &str) {
    let trimmed = s.trim_start();
    if let Some(rest) = trimmed.strip_prefix('@') {
        (true, rest.trim_start())
    } else {
        (false, trimmed)
    }
}

fn starts_with_keyword(s: &str, kw: &str) -> bool {
    if s.len() < kw.len() {
        return false;
    }
    if !s[..kw.len()].eq_ignore_ascii_case(kw) {
        return false;
    }
    if s.len() == kw.len() {
        return true;
    }
    let next = s.as_bytes()[kw.len()];
    matches!(next, b' ' | b'\t' | b'/' | b'(')
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChainOp {
    Seq,
    And,
    Or,
}

/// Find the LAST top-level `&`, `&&`, or `||` so chaining is left-associative:
/// `a && b || c` parses as `(a && b) || c`.
fn split_top_level_chain(s: &str) -> Option<(&str, ChainOp, &str)> {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut paren_depth: i32 = 0;
    let mut in_quotes = false;
    let mut i = 0;
    let mut last_match: Option<(usize, usize, ChainOp)> = None;

    while i < len {
        let b = bytes[i];
        if b == b'^' && !in_quotes {
            i += 2;
            continue;
        }
        if b == b'"' {
            in_quotes = !in_quotes;
            i += 1;
            continue;
        }
        if !in_quotes {
            if b == b'(' {
                paren_depth += 1;
            } else if b == b')' && paren_depth > 0 {
                paren_depth -= 1;
            } else if paren_depth == 0 {
                if b == b'&' {
                    // Ignore redirection handle dup like `2>&1` or `>&2`
                    if i > 0 && bytes[i - 1] == b'>' {
                        i += 1;
                        continue;
                    }
                    if i + 1 < len && bytes[i + 1] == b'&' {
                        last_match = Some((i, i + 2, ChainOp::And));
                        i += 2;
                        continue;
                    } else {
                        last_match = Some((i, i + 1, ChainOp::Seq));
                        i += 1;
                        continue;
                    }
                } else if b == b'|' && i + 1 < len && bytes[i + 1] == b'|' {
                    last_match = Some((i, i + 2, ChainOp::Or));
                    i += 2;
                    continue;
                }
            }
        }
        i += 1;
    }

    last_match.map(|(start, end, op)| (&s[..start], op, &s[end..]))
}

fn split_top_level_pipes(s: &str) -> Vec<&str> {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut paren_depth: i32 = 0;
    let mut in_quotes = false;
    let mut i = 0;
    let mut start = 0;
    let mut parts = Vec::new();

    while i < len {
        let b = bytes[i];
        if b == b'^' && !in_quotes {
            i += 2;
            continue;
        }
        if b == b'"' {
            in_quotes = !in_quotes;
            i += 1;
            continue;
        }
        if !in_quotes {
            if b == b'(' {
                paren_depth += 1;
            } else if b == b')' && paren_depth > 0 {
                paren_depth -= 1;
            } else if paren_depth == 0 && b == b'|' {
                if i + 1 < len && bytes[i + 1] == b'|' {
                    i += 2;
                    continue;
                }
                parts.push(&s[start..i]);
                start = i + 1;
            }
        }
        i += 1;
    }
    parts.push(&s[start..]);
    parts
}

fn extract_paren_block(s: &str) -> Option<(&str, &str)> {
    let bytes = s.as_bytes();
    if bytes.first() != Some(&b'(') {
        return None;
    }
    let mut depth = 0;
    let mut in_quotes = false;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'^' && !in_quotes {
            i += 2;
            continue;
        }
        if b == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if b == b'(' {
                depth += 1;
            } else if b == b')' {
                depth -= 1;
                if depth == 0 {
                    return Some((&s[1..i], &s[i + 1..]));
                }
            }
        }
        i += 1;
    }
    None
}

/// Extract I/O redirections (`>`, `>>`, `<`, `1>`, `2>`, `2>>`, `2>&1`, `1>&2`)
/// from a command string, returning the cleaned command text and the list of redirections.
pub fn extract_redirections(s: &str) -> (String, Vec<Redirection>) {
    let chars: Vec<char> = s.chars().collect();
    let len = chars.len();
    let mut cmd_out = String::with_capacity(s.len());
    let mut redirs = Vec::new();
    let mut in_quotes = false;
    let mut i = 0;

    while i < len {
        let ch = chars[i];
        if ch == '^' && !in_quotes {
            cmd_out.push(ch);
            if i + 1 < len {
                cmd_out.push(chars[i + 1]);
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            cmd_out.push(ch);
            i += 1;
            continue;
        }
        if !in_quotes {
            // Check optional single-digit fd prefix immediately before '<' or '>'
            let (fd_opt, op_idx) = if ch.is_ascii_digit()
                && i + 1 < len
                && (chars[i + 1] == '>' || chars[i + 1] == '<')
                && (i == 0 || chars[i - 1].is_whitespace())
            {
                (Some((ch as u8) - b'0'), i + 1)
            } else if ch == '>' || ch == '<' {
                (None, i)
            } else {
                cmd_out.push(ch);
                i += 1;
                continue;
            };

            let op_char = chars[op_idx];
            let mut j = op_idx + 1;
            let (fd, kind) = if op_char == '<' {
                (fd_opt.unwrap_or(0), RedirKind::Read)
            } else if j < len && chars[j] == '>' {
                j += 1;
                (fd_opt.unwrap_or(1), RedirKind::Append)
            } else {
                (fd_opt.unwrap_or(1), RedirKind::Write)
            };

            // Handle dup syntax like `2>&1` or `1>&2`
            if kind == RedirKind::Write && j < len && chars[j] == '&' {
                j += 1;
                if j < len && chars[j].is_ascii_digit() {
                    let target_fd = (chars[j] as u8) - b'0';
                    j += 1;
                    redirs.push(Redirection {
                        fd,
                        kind: RedirKind::DupHandle,
                        target: RedirTarget::Fd(target_fd),
                    });
                    i = j;
                    continue;
                }
            }

            // Skip whitespace before filename
            while j < len && (chars[j] == ' ' || chars[j] == '\t') {
                j += 1;
            }

            // Parse target filename (quoted or unquoted token)
            let mut target = String::new();
            let mut t_quotes = false;
            while j < len {
                let tc = chars[j];
                if tc == '"' {
                    t_quotes = !t_quotes;
                    j += 1;
                    continue;
                }
                if !t_quotes && (tc.is_whitespace() || matches!(tc, '&' | '|' | '<' | '>' | ')')) {
                    break;
                }
                target.push(tc);
                j += 1;
            }

            redirs.push(Redirection {
                fd,
                kind,
                target: RedirTarget::File(target),
            });
            i = j;
            continue;
        }

        cmd_out.push(ch);
        i += 1;
    }

    (cmd_out, redirs)
}

fn parse_if_command(s: &str, suppress_echo: bool) -> Option<CommandNode> {
    let mut rest = s[2..].trim_start(); // after "IF"
    let mut case_insensitive = false;
    let mut negated = false;

    loop {
        if rest.len() >= 2
            && rest[..2].eq_ignore_ascii_case("/i")
            && (rest.len() == 2 || rest.as_bytes()[2].is_ascii_whitespace())
        {
            case_insensitive = true;
            rest = rest[2..].trim_start();
            continue;
        }
        if rest.len() >= 3
            && rest[..3].eq_ignore_ascii_case("not")
            && (rest.len() == 3 || rest.as_bytes()[3].is_ascii_whitespace())
        {
            negated = !negated;
            rest = rest[3..].trim_start();
            continue;
        }
        break;
    }

    let (condition, after_cond) = if starts_with_word_ci(rest, "exist") {
        let after_kw = rest[5..].trim_start();
        let (path_tok, rem) = take_cmd_token(after_kw);
        (IfCondition::Exist(unquote(&path_tok)), rem)
    } else if starts_with_word_ci(rest, "defined") {
        let after_kw = rest[7..].trim_start();
        let (var_tok, rem) = take_cmd_token(after_kw);
        (IfCondition::Defined(unquote(&var_tok)), rem)
    } else if starts_with_word_ci(rest, "errorlevel") {
        let after_kw = rest[10..].trim_start();
        let (num_tok, rem) = take_cmd_token(after_kw);
        let level = num_tok.parse::<i32>().unwrap_or(0);
        (IfCondition::ErrorLevel(level), rem)
    } else if starts_with_word_ci(rest, "cmdextversion") {
        let after_kw = rest[13..].trim_start();
        let (num_tok, rem) = take_cmd_token(after_kw);
        let ver = num_tok.parse::<i32>().unwrap_or(0);
        (IfCondition::CmdExtVersion(ver), rem)
    } else {
        // Comparison: left == right  OR  left OP right
        let (left, op, right, rem) = parse_if_comparison(rest)?;
        (
            IfCondition::Compare {
                left,
                op,
                right,
                case_insensitive,
            },
            rem,
        )
    };

    let after_cond = after_cond.trim_start();
    let (then_str, else_str) = split_if_else(after_cond);
    let then_branch = Box::new(parse_command_line(then_str));
    let else_branch = else_str.map(|e| Box::new(parse_command_line(e)));

    Some(CommandNode::If {
        suppress_echo,
        negated,
        condition,
        then_branch,
        else_branch,
    })
}

fn starts_with_word_ci(s: &str, word: &str) -> bool {
    s.len() > word.len()
        && s[..word.len()].eq_ignore_ascii_case(word)
        && s.as_bytes()[word.len()].is_ascii_whitespace()
}

fn take_cmd_token(s: &str) -> (String, &str) {
    let trimmed = s.trim_start();
    let bytes = trimmed.as_bytes();
    let mut in_quotes = false;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes && b.is_ascii_whitespace() {
            break;
        }
        i += 1;
    }
    (trimmed[..i].to_string(), &trimmed[i..])
}

fn parse_if_comparison(s: &str) -> Option<(String, CompareOp, String, &str)> {
    // Handle `left==right` without spaces as well as `left == right` and `left EQU right`
    let bytes = s.as_bytes();
    let mut in_quotes = false;
    let mut i = 0;

    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            in_quotes = !in_quotes;
            i += 1;
            continue;
        }
        if !in_quotes {
            if b == b'=' && i + 1 < bytes.len() && bytes[i + 1] == b'=' {
                let left = s[..i].trim().to_string();
                let after_eq = s[i + 2..].trim_start();
                let (right, rem) = take_cmd_token(after_eq);
                return Some((left, CompareOp::Eq, right, rem));
            }
            if b.is_ascii_whitespace() {
                let left = s[..i].to_string();
                let after_left = s[i..].trim_start();
                if let Some(after_eq) = after_left.strip_prefix("==") {
                    let (right, rem) = take_cmd_token(after_eq.trim_start());
                    return Some((left, CompareOp::Eq, right, rem));
                }
                let (op_tok, after_op) = take_cmd_token(after_left);
                let op = match op_tok.to_ascii_uppercase().as_str() {
                    "EQU" => Some(CompareOp::Eq),
                    "NEQ" => Some(CompareOp::Neq),
                    "LSS" => Some(CompareOp::Lss),
                    "LEQ" => Some(CompareOp::Leq),
                    "GTR" => Some(CompareOp::Gtr),
                    "GEQ" => Some(CompareOp::Geq),
                    _ => None,
                }?;
                let (right, rem) = take_cmd_token(after_op);
                return Some((left, op, right, rem));
            }
        }
        i += 1;
    }
    None
}

fn split_if_else(s: &str) -> (&str, Option<&str>) {
    let trimmed = s.trim_start();
    // If then-branch starts with '(', find matching ')' and check for ELSE right after it.
    if trimmed.starts_with('(') {
        if let Some((_, trailing)) = extract_paren_block(trimmed) {
            let then_len = trimmed.len() - trailing.len();
            let trailing_trim = trailing.trim_start();
            if trailing_trim.len() >= 4
                && trailing_trim[..4].eq_ignore_ascii_case("else")
                && (trailing_trim.len() == 4
                    || trailing_trim.as_bytes()[4].is_ascii_whitespace()
                    || trailing_trim.as_bytes()[4] == b'(')
            {
                let else_part = trailing_trim[4..].trim_start();
                return (&trimmed[..then_len], Some(else_part));
            }
        }
    }
    (trimmed, None)
}

fn parse_for_command(s: &str, suppress_echo: bool) -> Option<CommandNode> {
    let mut rest = s[3..].trim_start(); // after "FOR"
    let mut kind = ForKind::Standard;

    if rest.starts_with('/') && rest.len() >= 2 {
        let flag = rest.as_bytes()[1].to_ascii_uppercase();
        let after_flag = rest[2..].trim_start();
        match flag {
            b'L' => {
                kind = ForKind::Range;
                rest = after_flag;
            }
            b'D' => {
                kind = ForKind::Dirs;
                rest = after_flag;
            }
            b'R' => {
                // Optional root path before %var
                if !after_flag.starts_with('%') {
                    let (root_tok, rem) = take_cmd_token(after_flag);
                    kind = ForKind::Recursive(Some(unquote(&root_tok)));
                    rest = rem.trim_start();
                } else {
                    kind = ForKind::Recursive(None);
                    rest = after_flag;
                }
            }
            b'F' => {
                // Optional "options" string before %var
                if after_flag.starts_with('"') {
                    let (opts_tok, rem) = take_cmd_token(after_flag);
                    kind = ForKind::FileSet(unquote(&opts_tok));
                    rest = rem.trim_start();
                } else {
                    kind = ForKind::FileSet(String::new());
                    rest = after_flag;
                }
            }
            _ => {}
        }
    }

    // Parse loop variable: %i or %%i
    let (var_tok, rem) = take_cmd_token(rest);
    let var_stripped = var_tok.trim_start_matches('%');
    let var_ch = var_stripped.chars().next()?;
    let rest = rem.trim_start();

    // Expect IN
    let (in_tok, rem) = take_cmd_token(rest);
    if !in_tok.eq_ignore_ascii_case("in") {
        return None;
    }
    let rest = rem.trim_start();

    // Expect (set)
    let (set_inner, after_set) = extract_paren_block(rest)?;
    let rest = after_set.trim_start();

    // Expect DO
    let (do_tok, rem) = take_cmd_token(rest);
    if !do_tok.eq_ignore_ascii_case("do") {
        return None;
    }
    let body_str = rem.trim_start();
    let body = Box::new(parse_command_line(body_str));

    Some(CommandNode::For {
        suppress_echo,
        kind,
        var: var_ch,
        set_expr: set_inner.to_string(),
        body,
    })
}

/// Split a command's argument string into tokens, respecting double quotes and `^` escapes.
pub fn tokenize_args(s: &str) -> Vec<String> {
    let chars: Vec<char> = s.chars().collect();
    let len = chars.len();
    let mut args = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut has_token = false;
    let mut i = 0;

    while i < len {
        let ch = chars[i];
        if ch == '^' && !in_quotes && i + 1 < len {
            cur.push(chars[i + 1]);
            has_token = true;
            i += 2;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            has_token = true;
            i += 1;
            continue;
        }
        if !in_quotes && ch.is_whitespace() {
            if has_token {
                args.push(std::mem::take(&mut cur));
                has_token = false;
            }
            i += 1;
            continue;
        }
        cur.push(ch);
        has_token = true;
        i += 1;
    }
    if has_token {
        args.push(cur);
    }
    args
}

/// Remove surrounding double quotes if present.
pub fn unquote(s: &str) -> String {
    strip_outer_quotes(s).to_string()
}

// ============================================================================
// SET /A Arithmetic Expression Evaluator (C-style precedence, 32-bit signed)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
enum ArithTok {
    Num(i32),
    Ident(String),
    LParen,
    RParen,
    Comma,
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Tilde,
    Bang,
    Shl,
    Shr,
    Amp,
    Caret,
    Pipe,
    Assign,
    PlusAssign,
    MinusAssign,
    StarAssign,
    SlashAssign,
    PercentAssign,
    ShlAssign,
    ShrAssign,
    AmpAssign,
    CaretAssign,
    PipeAssign,
}

/// Environment interface for `SET /A` arithmetic evaluation.
pub trait ArithEnv {
    fn get_var(&self, name: &str) -> Option<String>;
    fn set_var(&mut self, name: &str, value: String);
}

impl ArithEnv for BTreeMap<String, String> {
    fn get_var(&self, name: &str) -> Option<String> {
        self.get(name).cloned()
    }

    fn set_var(&mut self, name: &str, value: String) {
        self.insert(name.to_string(), value);
    }
}

/// Evaluate a `SET /A` expression with full C-style precedence and variable assignments.
pub fn eval_set_a<E: ArithEnv>(expr: &str, env: &mut E) -> Result<i32, String> {
    let tokens = lex_arith(expr)?;
    if tokens.is_empty() {
        return Err("Missing operand.".to_string());
    }
    let mut parser = ArithParser {
        tokens: &tokens,
        pos: 0,
        env,
    };
    let val = parser.parse_comma()?;
    if parser.pos < parser.tokens.len() {
        return Err("Missing operator.".to_string());
    }
    Ok(val)
}

fn lex_arith(input: &str) -> Result<Vec<ArithTok>, String> {
    let chars: Vec<char> = input.chars().collect();
    let len = chars.len();
    let mut out = Vec::new();
    let mut i = 0;

    while i < len {
        let ch = chars[i];
        if ch.is_whitespace() || ch == '"' {
            i += 1;
            continue;
        }
        if ch.is_ascii_digit() {
            let start = i;
            if ch == '0' && i + 1 < len && (chars[i + 1] == 'x' || chars[i + 1] == 'X') {
                i += 2;
                let hex_start = i;
                while i < len && chars[i].is_ascii_hexdigit() {
                    i += 1;
                }
                let hex_str: String = chars[hex_start..i].iter().collect();
                let val = i64::from_str_radix(&hex_str, 16)
                    .map_err(|_| format!("Invalid hex number: 0x{}", hex_str))?;
                out.push(ArithTok::Num(val as i32));
            } else {
                while i < len && chars[i].is_ascii_digit() {
                    i += 1;
                }
                let num_str: String = chars[start..i].iter().collect();
                let val = if num_str.len() > 1 && num_str.starts_with('0') {
                    i64::from_str_radix(&num_str[1..], 8)
                        .map_err(|_| format!("Invalid octal number: {}", num_str))?
                } else {
                    num_str
                        .parse::<i64>()
                        .map_err(|_| format!("Invalid number: {}", num_str))?
                };
                out.push(ArithTok::Num(val as i32));
            }
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == '_' || ch == '$' || ch == '#' {
            let start = i;
            while i < len
                && (chars[i].is_ascii_alphanumeric()
                    || chars[i] == '_'
                    || chars[i] == '$'
                    || chars[i] == '#'
                    || chars[i] == '.')
            {
                i += 1;
            }
            let ident: String = chars[start..i].iter().collect();
            out.push(ArithTok::Ident(ident));
            continue;
        }

        // Three-char operators
        if i + 2 < len {
            let tri = (chars[i], chars[i + 1], chars[i + 2]);
            match tri {
                ('<', '<', '=') => {
                    out.push(ArithTok::ShlAssign);
                    i += 3;
                    continue;
                }
                ('>', '>', '=') => {
                    out.push(ArithTok::ShrAssign);
                    i += 3;
                    continue;
                }
                _ => {}
            }
        }

        // Two-char operators
        if i + 1 < len {
            let duo = (chars[i], chars[i + 1]);
            let tok = match duo {
                ('<', '<') => Some(ArithTok::Shl),
                ('>', '>') => Some(ArithTok::Shr),
                ('+', '=') => Some(ArithTok::PlusAssign),
                ('-', '=') => Some(ArithTok::MinusAssign),
                ('*', '=') => Some(ArithTok::StarAssign),
                ('/', '=') => Some(ArithTok::SlashAssign),
                ('%', '=') => Some(ArithTok::PercentAssign),
                ('&', '=') => Some(ArithTok::AmpAssign),
                ('^', '=') => Some(ArithTok::CaretAssign),
                ('|', '=') => Some(ArithTok::PipeAssign),
                _ => None,
            };
            if let Some(t) = tok {
                out.push(t);
                i += 2;
                continue;
            }
        }

        // Single-char operators
        let tok = match ch {
            '(' => ArithTok::LParen,
            ')' => ArithTok::RParen,
            ',' => ArithTok::Comma,
            '+' => ArithTok::Plus,
            '-' => ArithTok::Minus,
            '*' => ArithTok::Star,
            '/' => ArithTok::Slash,
            '%' => ArithTok::Percent,
            '~' => ArithTok::Tilde,
            '!' => ArithTok::Bang,
            '&' => ArithTok::Amp,
            '^' => ArithTok::Caret,
            '|' => ArithTok::Pipe,
            '=' => ArithTok::Assign,
            _ => return Err(format!("Invalid character in SET /A: '{}'", ch)),
        };
        out.push(tok);
        i += 1;
    }

    Ok(out)
}

struct ArithParser<'a, E: ArithEnv> {
    tokens: &'a [ArithTok],
    pos: usize,
    env: &'a mut E,
}

impl<'a, E: ArithEnv> ArithParser<'a, E> {
    fn peek(&self) -> Option<&ArithTok> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<&ArithTok> {
        let tok = self.tokens.get(self.pos);
        if tok.is_some() {
            self.pos += 1;
        }
        tok
    }

    fn read_var_i32(&self, name: &str) -> i32 {
        match self.env.get_var(name) {
            Some(s) => {
                let t = s.trim();
                if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
                    i64::from_str_radix(hex, 16).unwrap_or(0) as i32
                } else {
                    t.parse::<i32>().unwrap_or(0)
                }
            }
            None => 0,
        }
    }

    fn parse_comma(&mut self) -> Result<i32, String> {
        let mut val = self.parse_assign()?;
        while matches!(self.peek(), Some(ArithTok::Comma)) {
            self.next();
            val = self.parse_assign()?;
        }
        Ok(val)
    }

    fn parse_assign(&mut self) -> Result<i32, String> {
        if let Some(ArithTok::Ident(name)) = self.peek().cloned() {
            let op_tok = self.tokens.get(self.pos + 1).cloned();
            if let Some(op) = op_tok {
                if matches!(
                    op,
                    ArithTok::Assign
                        | ArithTok::PlusAssign
                        | ArithTok::MinusAssign
                        | ArithTok::StarAssign
                        | ArithTok::SlashAssign
                        | ArithTok::PercentAssign
                        | ArithTok::ShlAssign
                        | ArithTok::ShrAssign
                        | ArithTok::AmpAssign
                        | ArithTok::CaretAssign
                        | ArithTok::PipeAssign
                ) {
                    self.pos += 2;
                    let rhs = self.parse_assign()?;
                    let lhs = self.read_var_i32(&name);
                    let res = match op {
                        ArithTok::Assign => rhs,
                        ArithTok::PlusAssign => lhs.wrapping_add(rhs),
                        ArithTok::MinusAssign => lhs.wrapping_sub(rhs),
                        ArithTok::StarAssign => lhs.wrapping_mul(rhs),
                        ArithTok::SlashAssign => {
                            if rhs == 0 {
                                return Err("Divide by zero error.".to_string());
                            }
                            lhs.wrapping_div(rhs)
                        }
                        ArithTok::PercentAssign => {
                            if rhs == 0 {
                                return Err("Divide by zero error.".to_string());
                            }
                            lhs.wrapping_rem(rhs)
                        }
                        ArithTok::ShlAssign => lhs.wrapping_shl(rhs as u32),
                        ArithTok::ShrAssign => lhs.wrapping_shr(rhs as u32),
                        ArithTok::AmpAssign => lhs & rhs,
                        ArithTok::CaretAssign => lhs ^ rhs,
                        ArithTok::PipeAssign => lhs | rhs,
                        _ => unreachable!(),
                    };
                    self.env.set_var(&name, res.to_string());
                    return Ok(res);
                }
            }
        }
        self.parse_bitor()
    }

    fn parse_bitor(&mut self) -> Result<i32, String> {
        let mut val = self.parse_bitxor()?;
        while matches!(self.peek(), Some(ArithTok::Pipe)) {
            self.next();
            let rhs = self.parse_bitxor()?;
            val |= rhs;
        }
        Ok(val)
    }

    fn parse_bitxor(&mut self) -> Result<i32, String> {
        let mut val = self.parse_bitand()?;
        while matches!(self.peek(), Some(ArithTok::Caret)) {
            self.next();
            let rhs = self.parse_bitand()?;
            val ^= rhs;
        }
        Ok(val)
    }

    fn parse_bitand(&mut self) -> Result<i32, String> {
        let mut val = self.parse_shift()?;
        while matches!(self.peek(), Some(ArithTok::Amp)) {
            self.next();
            let rhs = self.parse_shift()?;
            val &= rhs;
        }
        Ok(val)
    }

    fn parse_shift(&mut self) -> Result<i32, String> {
        let mut val = self.parse_add()?;
        loop {
            match self.peek() {
                Some(ArithTok::Shl) => {
                    self.next();
                    let rhs = self.parse_add()?;
                    val = val.wrapping_shl(rhs as u32);
                }
                Some(ArithTok::Shr) => {
                    self.next();
                    let rhs = self.parse_add()?;
                    val = val.wrapping_shr(rhs as u32);
                }
                _ => break,
            }
        }
        Ok(val)
    }

    fn parse_add(&mut self) -> Result<i32, String> {
        let mut val = self.parse_mul()?;
        loop {
            match self.peek() {
                Some(ArithTok::Plus) => {
                    self.next();
                    let rhs = self.parse_mul()?;
                    val = val.wrapping_add(rhs);
                }
                Some(ArithTok::Minus) => {
                    self.next();
                    let rhs = self.parse_mul()?;
                    val = val.wrapping_sub(rhs);
                }
                _ => break,
            }
        }
        Ok(val)
    }

    fn parse_mul(&mut self) -> Result<i32, String> {
        let mut val = self.parse_unary()?;
        loop {
            match self.peek() {
                Some(ArithTok::Star) => {
                    self.next();
                    let rhs = self.parse_unary()?;
                    val = val.wrapping_mul(rhs);
                }
                Some(ArithTok::Slash) => {
                    self.next();
                    let rhs = self.parse_unary()?;
                    if rhs == 0 {
                        return Err("Divide by zero error.".to_string());
                    }
                    val = val.wrapping_div(rhs);
                }
                Some(ArithTok::Percent) => {
                    self.next();
                    let rhs = self.parse_unary()?;
                    if rhs == 0 {
                        return Err("Divide by zero error.".to_string());
                    }
                    val = val.wrapping_rem(rhs);
                }
                _ => break,
            }
        }
        Ok(val)
    }

    fn parse_unary(&mut self) -> Result<i32, String> {
        match self.peek() {
            Some(ArithTok::Plus) => {
                self.next();
                self.parse_unary()
            }
            Some(ArithTok::Minus) => {
                self.next();
                Ok(self.parse_unary()?.wrapping_neg())
            }
            Some(ArithTok::Tilde) => {
                self.next();
                Ok(!self.parse_unary()?)
            }
            Some(ArithTok::Bang) => {
                self.next();
                let v = self.parse_unary()?;
                Ok(if v == 0 { 1 } else { 0 })
            }
            _ => self.parse_primary(),
        }
    }

    fn parse_primary(&mut self) -> Result<i32, String> {
        match self.next().cloned() {
            Some(ArithTok::Num(n)) => Ok(n),
            Some(ArithTok::Ident(name)) => Ok(self.read_var_i32(&name)),
            Some(ArithTok::LParen) => {
                let v = self.parse_comma()?;
                if !matches!(self.next(), Some(ArithTok::RParen)) {
                    return Err("Unbalanced parenthesis.".to_string());
                }
                Ok(v)
            }
            _ => Err("Missing operand.".to_string()),
        }
    }
}
