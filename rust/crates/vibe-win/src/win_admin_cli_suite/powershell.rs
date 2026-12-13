use std::cmp::Ordering;
use std::collections::BTreeMap;

use super::files_security::wildcard_match;
use super::{AdminEnv, CliOutput};

#[derive(Debug, Clone, PartialEq)]
pub enum PsValue {
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(String),
    Object(BTreeMap<String, PsValue>),
}

impl PsValue {
    pub fn as_string(&self) -> String {
        match self {
            PsValue::Null => String::new(),
            PsValue::Bool(b) => if *b { "True" } else { "False" }.to_string(),
            PsValue::Int(n) => n.to_string(),
            PsValue::Float(f) => {
                if (f.fract()).abs() < 1e-9 {
                    format!("{:.0}", f)
                } else {
                    format!("{:.2}", f)
                }
            }
            PsValue::Str(s) => s.clone(),
            PsValue::Object(map) => {
                let parts: Vec<String> = map
                    .iter()
                    .map(|(k, v)| format!("{}={}", k, v.as_string()))
                    .collect();
                format!("@{{{}}}", parts.join("; "))
            }
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            PsValue::Int(n) => Some(*n as f64),
            PsValue::Float(f) => Some(*f),
            PsValue::Str(s) => s.trim().parse::<f64>().ok(),
            PsValue::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> bool {
        match self {
            PsValue::Null => false,
            PsValue::Bool(b) => *b,
            PsValue::Int(n) => *n != 0,
            PsValue::Float(f) => *f != 0.0,
            PsValue::Str(s) => !s.is_empty(),
            PsValue::Object(m) => !m.is_empty(),
        }
    }

    pub fn get_prop(&self, name: &str) -> Option<&PsValue> {
        match self {
            PsValue::Object(map) => map
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(name))
                .map(|(_, v)| v),
            _ => None,
        }
    }

    pub fn cmp_loose(&self, other: &PsValue) -> Ordering {
        if let (Some(a), Some(b)) = (self.as_f64(), other.as_f64()) {
            return a.partial_cmp(&b).unwrap_or(Ordering::Equal);
        }
        self.as_string()
            .to_ascii_lowercase()
            .cmp(&other.as_string().to_ascii_lowercase())
    }
}

fn split_top_level(input: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut brace_depth = 0usize;
    let mut paren_depth = 0usize;

    for ch in input.chars() {
        if ch == '\'' && !in_double {
            in_single = !in_single;
            cur.push(ch);
        } else if ch == '"' && !in_single {
            in_double = !in_double;
            cur.push(ch);
        } else if !in_single && !in_double {
            match ch {
                '{' => {
                    brace_depth += 1;
                    cur.push(ch);
                }
                '}' => {
                    brace_depth = brace_depth.saturating_sub(1);
                    cur.push(ch);
                }
                '(' => {
                    paren_depth += 1;
                    cur.push(ch);
                }
                ')' => {
                    paren_depth = paren_depth.saturating_sub(1);
                    cur.push(ch);
                }
                c if c == sep && brace_depth == 0 && paren_depth == 0 => {
                    out.push(cur.trim().to_string());
                    cur.clear();
                }
                _ => cur.push(ch),
            }
        } else {
            cur.push(ch);
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    out
}

#[derive(Debug, Clone)]
enum PsToken {
    Word(String),
    SingleQuoted(String),
    DoubleQuoted(String),
    Block(String),
    Paren(String),
}

fn tokenize_stage(stage: &str) -> Vec<PsToken> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = stage.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        while i < chars.len() && chars[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }
        match chars[i] {
            '\'' => {
                i += 1;
                let mut s = String::new();
                while i < chars.len() && chars[i] != '\'' {
                    s.push(chars[i]);
                    i += 1;
                }
                if i < chars.len() {
                    i += 1;
                }
                tokens.push(PsToken::SingleQuoted(s));
            }
            '"' => {
                i += 1;
                let mut s = String::new();
                while i < chars.len() && chars[i] != '"' {
                    if chars[i] == '`' && i + 1 < chars.len() {
                        i += 1;
                        match chars[i] {
                            'n' => s.push('\n'),
                            't' => s.push('\t'),
                            c => s.push(c),
                        }
                    } else {
                        s.push(chars[i]);
                    }
                    i += 1;
                }
                if i < chars.len() {
                    i += 1;
                }
                tokens.push(PsToken::DoubleQuoted(s));
            }
            '{' => {
                i += 1;
                let mut depth = 1usize;
                let mut s = String::new();
                while i < chars.len() && depth > 0 {
                    if chars[i] == '{' {
                        depth += 1;
                        s.push('{');
                    } else if chars[i] == '}' {
                        depth -= 1;
                        if depth > 0 {
                            s.push('}');
                        }
                    } else {
                        s.push(chars[i]);
                    }
                    i += 1;
                }
                tokens.push(PsToken::Block(s.trim().to_string()));
            }
            '(' => {
                i += 1;
                let mut depth = 1usize;
                let mut s = String::new();
                while i < chars.len() && depth > 0 {
                    if chars[i] == '(' {
                        depth += 1;
                        s.push('(');
                    } else if chars[i] == ')' {
                        depth -= 1;
                        if depth > 0 {
                            s.push(')');
                        }
                    } else {
                        s.push(chars[i]);
                    }
                    i += 1;
                }
                tokens.push(PsToken::Paren(s.trim().to_string()));
            }
            _ => {
                let mut s = String::new();
                while i < chars.len()
                    && !chars[i].is_ascii_whitespace()
                    && chars[i] != '{'
                    && chars[i] != '}'
                    && chars[i] != '('
                    && chars[i] != ')'
                {
                    s.push(chars[i]);
                    i += 1;
                }
                tokens.push(PsToken::Word(s));
            }
        }
    }
    tokens
}

fn expand_double_quoted(s: &str, vars: &BTreeMap<String, PsValue>, current: Option<&PsValue>) -> String {
    let mut out = String::new();
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '$' && i + 1 < chars.len() && (chars[i + 1].is_ascii_alphanumeric() || chars[i + 1] == '_') {
            i += 1;
            let mut name = String::new();
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                name.push(chars[i]);
                i += 1;
            }
            let val = resolve_var(&name, vars, current);
            out.push_str(&val.as_string());
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

fn resolve_var(expr: &str, vars: &BTreeMap<String, PsValue>, current: Option<&PsValue>) -> PsValue {
    let clean = expr.trim_start_matches('$');
    if let Some((base, prop)) = clean.split_once('.') {
        let base_val = if base == "_" || base.eq_ignore_ascii_case("PSItem") {
            current.cloned().unwrap_or(PsValue::Null)
        } else {
            vars.iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(base))
                .map(|(_, v)| v.clone())
                .unwrap_or(PsValue::Null)
        };
        return base_val.get_prop(prop).cloned().unwrap_or(PsValue::Null);
    }
    if clean == "_" || clean.eq_ignore_ascii_case("PSItem") {
        return current.cloned().unwrap_or(PsValue::Null);
    }
    if clean.eq_ignore_ascii_case("true") {
        return PsValue::Bool(true);
    }
    if clean.eq_ignore_ascii_case("false") {
        return PsValue::Bool(false);
    }
    if clean.eq_ignore_ascii_case("null") {
        return PsValue::Null;
    }
    vars.iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(clean))
        .map(|(_, v)| v.clone())
        .unwrap_or(PsValue::Null)
}

fn eval_atom(tok: &PsToken, vars: &BTreeMap<String, PsValue>, current: Option<&PsValue>) -> PsValue {
    match tok {
        PsToken::SingleQuoted(s) => PsValue::Str(s.clone()),
        PsToken::DoubleQuoted(s) => PsValue::Str(expand_double_quoted(s, vars, current)),
        PsToken::Block(s) => PsValue::Str(s.clone()),
        PsToken::Paren(s) => {
            let inner = tokenize_stage(s);
            eval_expr_tokens(&inner, vars, current)
        }
        PsToken::Word(w) => {
            if w.starts_with('$') {
                resolve_var(w, vars, current)
            } else if let Ok(n) = w.parse::<i64>() {
                PsValue::Int(n)
            } else if let Ok(f) = w.parse::<f64>() {
                PsValue::Float(f)
            } else {
                PsValue::Str(w.clone())
            }
        }
    }
}

fn eval_expr_tokens(tokens: &[PsToken], vars: &BTreeMap<String, PsValue>, current: Option<&PsValue>) -> PsValue {
    if tokens.is_empty() {
        return PsValue::Null;
    }
    // Logical -or
    for (i, tok) in tokens.iter().enumerate() {
        if let PsToken::Word(w) = tok {
            if w.eq_ignore_ascii_case("-or") {
                let l = eval_expr_tokens(&tokens[..i], vars, current).as_bool();
                let r = eval_expr_tokens(&tokens[i + 1..], vars, current).as_bool();
                return PsValue::Bool(l || r);
            }
        }
    }
    // Logical -and
    for (i, tok) in tokens.iter().enumerate() {
        if let PsToken::Word(w) = tok {
            if w.eq_ignore_ascii_case("-and") {
                let l = eval_expr_tokens(&tokens[..i], vars, current).as_bool();
                let r = eval_expr_tokens(&tokens[i + 1..], vars, current).as_bool();
                return PsValue::Bool(l && r);
            }
        }
    }
    // Unary -not
    if let PsToken::Word(w) = &tokens[0] {
        if w.eq_ignore_ascii_case("-not") || w == "!" {
            return PsValue::Bool(!eval_expr_tokens(&tokens[1..], vars, current).as_bool());
        }
    }
    // Comparison operators
    for (i, tok) in tokens.iter().enumerate() {
        if let PsToken::Word(w) = tok {
            let low = w.to_ascii_lowercase();
            if matches!(
                low.as_str(),
                "-eq" | "-ne" | "-gt" | "-ge" | "-lt" | "-le" | "-like" | "-match"
            ) {
                let lhs = eval_expr_tokens(&tokens[..i], vars, current);
                let rhs = eval_expr_tokens(&tokens[i + 1..], vars, current);
                let res = match low.as_str() {
                    "-eq" => lhs.cmp_loose(&rhs) == Ordering::Equal,
                    "-ne" => lhs.cmp_loose(&rhs) != Ordering::Equal,
                    "-gt" => lhs.cmp_loose(&rhs) == Ordering::Greater,
                    "-ge" => lhs.cmp_loose(&rhs) != Ordering::Less,
                    "-lt" => lhs.cmp_loose(&rhs) == Ordering::Less,
                    "-le" => lhs.cmp_loose(&rhs) != Ordering::Greater,
                    "-like" => wildcard_match(&rhs.as_string(), &lhs.as_string()),
                    "-match" => lhs
                        .as_string()
                        .to_ascii_lowercase()
                        .contains(&rhs.as_string().to_ascii_lowercase()),
                    _ => false,
                };
                return PsValue::Bool(res);
            }
        }
    }
    // Addition / subtraction
    for i in (1..tokens.len()).rev() {
        if let PsToken::Word(w) = &tokens[i] {
            if w == "+" || w == "-" {
                let lhs = eval_expr_tokens(&tokens[..i], vars, current);
                let rhs = eval_expr_tokens(&tokens[i + 1..], vars, current);
                if w == "+" {
                    return match (&lhs, &rhs) {
                        (PsValue::Int(a), PsValue::Int(b)) => PsValue::Int(a.saturating_add(*b)),
                        (PsValue::Str(a), _) => PsValue::Str(format!("{}{}", a, rhs.as_string())),
                        _ => match (lhs.as_f64(), rhs.as_f64()) {
                            (Some(a), Some(b)) => PsValue::Float(a + b),
                            _ => PsValue::Str(format!("{}{}", lhs.as_string(), rhs.as_string())),
                        },
                    };
                } else {
                    return match (&lhs, &rhs) {
                        (PsValue::Int(a), PsValue::Int(b)) => PsValue::Int(a.saturating_sub(*b)),
                        _ => match (lhs.as_f64(), rhs.as_f64()) {
                            (Some(a), Some(b)) => PsValue::Float(a - b),
                            _ => PsValue::Int(0),
                        },
                    };
                }
            }
        }
    }
    // Multiplication / division / modulo
    for i in (1..tokens.len()).rev() {
        if let PsToken::Word(w) = &tokens[i] {
            if w == "*" || w == "/" || w == "%" {
                let lhs = eval_expr_tokens(&tokens[..i], vars, current);
                let rhs = eval_expr_tokens(&tokens[i + 1..], vars, current);
                return match (w.as_str(), &lhs, &rhs) {
                    ("*", PsValue::Int(a), PsValue::Int(b)) => PsValue::Int(a.saturating_mul(*b)),
                    ("/", PsValue::Int(a), PsValue::Int(b)) if *b != 0 => PsValue::Int(a / b),
                    ("%", PsValue::Int(a), PsValue::Int(b)) if *b != 0 => PsValue::Int(a % b),
                    ("*", _, _) => PsValue::Float(lhs.as_f64().unwrap_or(0.0) * rhs.as_f64().unwrap_or(0.0)),
                    ("/", _, _) => {
                        let b = rhs.as_f64().unwrap_or(1.0);
                        if b == 0.0 {
                            PsValue::Float(0.0)
                        } else {
                            PsValue::Float(lhs.as_f64().unwrap_or(0.0) / b)
                        }
                    }
                    _ => PsValue::Int(0),
                };
            }
        }
    }
    eval_atom(&tokens[0], vars, current)
}

fn format_ps_table(items: &[PsValue], explicit_props: Option<&[String]>) -> String {
    if items.is_empty() {
        return String::new();
    }
    let all_scalar = items.iter().all(|v| !matches!(v, PsValue::Object(_)));
    if all_scalar && explicit_props.is_none() {
        let mut out = String::new();
        for item in items {
            out.push_str(&item.as_string());
            out.push('\n');
        }
        return out;
    }

    let cols: Vec<String> = if let Some(props) = explicit_props {
        props.to_vec()
    } else if let Some(PsValue::Object(first)) = items.first() {
        first.keys().cloned().collect()
    } else {
        vec!["Value".to_string()]
    };

    let mut widths: Vec<usize> = cols.iter().map(|c| c.len()).collect();
    let mut rows: Vec<Vec<String>> = Vec::with_capacity(items.len());
    for item in items {
        let row: Vec<String> = cols
            .iter()
            .enumerate()
            .map(|(idx, col)| {
                let s = match item {
                    PsValue::Object(_) => item
                        .get_prop(col)
                        .map(|v| v.as_string())
                        .unwrap_or_default(),
                    _ => item.as_string(),
                };
                if s.len() > widths[idx] {
                    widths[idx] = s.len();
                }
                s
            })
            .collect();
        rows.push(row);
    }

    let mut out = String::new();
    for (i, c) in cols.iter().enumerate() {
        out.push_str(&format!("{:<w$}  ", c, w = widths[i]));
    }
    out.push('\n');
    for w in &widths {
        out.push_str(&format!("{}  ", "-".repeat(*w)));
    }
    out.push('\n');
    for row in rows {
        for (i, cell) in row.iter().enumerate() {
            out.push_str(&format!("{:<w$}  ", cell, w = widths[i]));
        }
        out.push('\n');
    }
    out
}

fn parse_prop_list(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn is_known_cmdlet(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "get-process"
            | "ps"
            | "gps"
            | "get-service"
            | "gsv"
            | "get-childitem"
            | "ls"
            | "dir"
            | "gci"
            | "get-content"
            | "cat"
            | "gc"
            | "type"
            | "set-content"
            | "sc"
            | "get-itemproperty"
            | "gp"
            | "get-computerinfo"
            | "get-netipaddress"
            | "write-output"
            | "echo"
            | "write"
            | "where-object"
            | "where"
            | "?"
            | "select-object"
            | "select"
            | "measure-object"
            | "measure"
            | "sort-object"
            | "sort"
            | "format-table"
            | "ft"
    )
}

fn eval_stage(
    env: &mut AdminEnv,
    stage: &str,
    input: Vec<PsValue>,
    vars: &BTreeMap<String, PsValue>,
) -> Result<(Vec<PsValue>, Option<String>), String> {
    let tokens = tokenize_stage(stage);
    if tokens.is_empty() {
        return Ok((input, None));
    }

    let first_word = match &tokens[0] {
        PsToken::Word(w) => Some(w.as_str()),
        _ => None,
    };

    // If not a recognized cmdlet, evaluate as an expression (e.g. $x + 5, "hello $name")
    if first_word.map(|w| !is_known_cmdlet(w)).unwrap_or(true) {
        let val = eval_expr_tokens(&tokens, vars, None);
        return Ok((vec![val], None));
    }

    let cmd = first_word.unwrap_or("").to_ascii_lowercase();
    let args = &tokens[1..];

    match cmd.as_str() {
        "get-process" | "ps" | "gps" => {
            let name_filter = args
                .iter()
                .find(|t| !matches!(t, PsToken::Word(w) if w.starts_with('-')))
                .map(|t| eval_atom(t, vars, None).as_string());
            let mut objs = Vec::new();
            for p in &env.processes {
                if let Some(ref f) = name_filter {
                    if !wildcard_match(f, &p.name) {
                        continue;
                    }
                }
                let mut m = BTreeMap::new();
                m.insert("Id".to_string(), PsValue::Int(p.pid as i64));
                m.insert("ProcessName".to_string(), PsValue::Str(p.name.clone()));
                m.insert("Name".to_string(), PsValue::Str(p.name.clone()));
                m.insert("CPU".to_string(), PsValue::Float(p.cpu_secs));
                m.insert("WS".to_string(), PsValue::Int((p.working_set_kb * 1024) as i64));
                m.insert("Handles".to_string(), PsValue::Int(p.handles as i64));
                objs.push(PsValue::Object(m));
            }
            Ok((objs, None))
        }
        "get-service" | "gsv" => {
            let name_filter = args
                .iter()
                .find(|t| !matches!(t, PsToken::Word(w) if w.starts_with('-')))
                .map(|t| eval_atom(t, vars, None).as_string());
            let mut objs = Vec::new();
            for s in &env.services {
                if let Some(ref f) = name_filter {
                    if !wildcard_match(f, &s.name) {
                        continue;
                    }
                }
                let mut m = BTreeMap::new();
                m.insert("Status".to_string(), PsValue::Str(s.status.clone()));
                m.insert("Name".to_string(), PsValue::Str(s.name.clone()));
                m.insert("DisplayName".to_string(), PsValue::Str(s.display_name.clone()));
                m.insert("StartType".to_string(), PsValue::Str(s.start_type.clone()));
                objs.push(PsValue::Object(m));
            }
            Ok((objs, None))
        }
        "get-childitem" | "ls" | "dir" | "gci" => {
            let path_raw = args
                .iter()
                .find(|t| !matches!(t, PsToken::Word(w) if w.starts_with('-')))
                .map(|t| eval_atom(t, vars, None).as_string())
                .unwrap_or_else(|| env.cwd.clone());
            let dir = env.resolve_path(&path_raw);
            let mut objs = Vec::new();
            for (child_path, is_dir, size) in env.vfs.list_children(&dir) {
                let name = child_path
                    .rsplit('\\')
                    .next()
                    .unwrap_or(&child_path)
                    .to_string();
                let mut m = BTreeMap::new();
                m.insert(
                    "Mode".to_string(),
                    PsValue::Str(if is_dir { "d-----" } else { "-a----" }.to_string()),
                );
                m.insert("Name".to_string(), PsValue::Str(name));
                m.insert("FullName".to_string(), PsValue::Str(child_path));
                m.insert("Length".to_string(), PsValue::Int(size as i64));
                objs.push(PsValue::Object(m));
            }
            Ok((objs, None))
        }
        "get-content" | "cat" | "gc" | "type" => {
            let path_raw = args
                .iter()
                .find(|t| !matches!(t, PsToken::Word(w) if w.starts_with('-')))
                .map(|t| eval_atom(t, vars, None).as_string())
                .ok_or_else(|| "Get-Content: Path parameter is required".to_string())?;
            let path = env.resolve_path(&path_raw);
            let Some(bytes) = env.vfs.read_file(&path) else {
                return Err(format!("Get-Content: Cannot find path '{}' because it does not exist.", path));
            };
            let text = String::from_utf8_lossy(bytes).into_owned();
            let lines: Vec<PsValue> = text.lines().map(|l| PsValue::Str(l.to_string())).collect();
            Ok((lines, None))
        }
        "set-content" | "sc" => {
            let mut path_opt: Option<String> = None;
            let mut value_opt: Option<String> = None;
            let mut i = 0;
            while i < args.len() {
                if let PsToken::Word(w) = &args[i] {
                    if w.eq_ignore_ascii_case("-Path") && i + 1 < args.len() {
                        path_opt = Some(eval_atom(&args[i + 1], vars, None).as_string());
                        i += 2;
                        continue;
                    } else if w.eq_ignore_ascii_case("-Value") && i + 1 < args.len() {
                        value_opt = Some(eval_atom(&args[i + 1], vars, None).as_string());
                        i += 2;
                        continue;
                    }
                }
                if path_opt.is_none() {
                    path_opt = Some(eval_atom(&args[i], vars, None).as_string());
                } else if value_opt.is_none() {
                    value_opt = Some(eval_atom(&args[i], vars, None).as_string());
                }
                i += 1;
            }
            let Some(path_raw) = path_opt else {
                return Err("Set-Content: Path is required".to_string());
            };
            let content = if let Some(v) = value_opt {
                v
            } else {
                input
                    .iter()
                    .map(|v| v.as_string())
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            let path = env.resolve_path(&path_raw);
            env.vfs.write_file(&path, content.as_bytes());
            Ok((Vec::new(), None))
        }
        "get-itemproperty" | "gp" => {
            let mut path_opt: Option<String> = None;
            let mut i = 0;
            while i < args.len() {
                if let PsToken::Word(w) = &args[i] {
                    if w.eq_ignore_ascii_case("-Path") && i + 1 < args.len() {
                        path_opt = Some(eval_atom(&args[i + 1], vars, None).as_string());
                        i += 2;
                        continue;
                    }
                }
                if path_opt.is_none() {
                    path_opt = Some(eval_atom(&args[i], vars, None).as_string());
                }
                i += 1;
            }
            let key_path = path_opt.ok_or_else(|| "Get-ItemProperty: Path is required".to_string())?;
            if let Some(reg_vals) = env.registry.get_key(&key_path) {
                let mut m = BTreeMap::new();
                m.insert("PSPath".to_string(), PsValue::Str(key_path));
                for (k, v) in reg_vals {
                    m.insert(k.clone(), PsValue::Str(v.clone()));
                }
                Ok((vec![PsValue::Object(m)], None))
            } else {
                Err(format!("Get-ItemProperty: Cannot find path '{}'", key_path))
            }
        }
        "get-computerinfo" => {
            let mut m = BTreeMap::new();
            m.insert("CsName".to_string(), PsValue::Str(env.computer_name.clone()));
            m.insert("CsDomain".to_string(), PsValue::Str(env.domain.clone()));
            m.insert("OsName".to_string(), PsValue::Str(env.sys_info.os_name.clone()));
            m.insert("OsVersion".to_string(), PsValue::Str(env.sys_info.os_version.clone()));
            m.insert("OsBuildNumber".to_string(), PsValue::Str(env.sys_info.os_build.clone()));
            m.insert("OsArchitecture".to_string(), PsValue::Str(env.sys_info.architecture.clone()));
            m.insert("CsNumberOfLogicalProcessors".to_string(), PsValue::Int(env.sys_info.cpu_threads as i64));
            m.insert("CsTotalPhysicalMemory".to_string(), PsValue::Int((env.sys_info.ram_mb * 1024 * 1024) as i64));
            Ok((vec![PsValue::Object(m)], None))
        }
        "get-netipaddress" => {
            let mut objs = Vec::new();
            for iface in &env.net.interfaces {
                let mut m = BTreeMap::new();
                m.insert("InterfaceAlias".to_string(), PsValue::Str(iface.name.clone()));
                m.insert("IPAddress".to_string(), PsValue::Str(iface.ip_address.clone()));
                m.insert("PrefixLength".to_string(), PsValue::Int(iface.prefix_length as i64));
                m.insert("AddressFamily".to_string(), PsValue::Str("IPv4".to_string()));
                objs.push(PsValue::Object(m));
            }
            Ok((objs, None))
        }
        "write-output" | "echo" | "write" => {
            if args.is_empty() {
                return Ok((input, None));
            }
            if args.len() > 1
                && args.iter().any(|t| {
                    matches!(
                        t,
                        PsToken::Word(w)
                            if matches!(
                                w.to_ascii_lowercase().as_str(),
                                "+" | "-" | "*" | "/" | "%" | "-eq" | "-ne" | "-gt" | "-lt"
                            )
                    )
                })
            {
                return Ok((vec![eval_expr_tokens(args, vars, None)], None));
            }
            let vals: Vec<PsValue> = args.iter().map(|t| eval_atom(t, vars, None)).collect();
            Ok((vals, None))
        }
        "where-object" | "where" | "?" => {
            if args.is_empty() {
                return Ok((input, None));
            }
            let mut out = Vec::new();
            if let PsToken::Block(script) = &args[0] {
                let expr_toks = tokenize_stage(script);
                for item in input {
                    if eval_expr_tokens(&expr_toks, vars, Some(&item)).as_bool() {
                        out.push(item);
                    }
                }
            } else if args.len() >= 3 {
                // Simplified syntax: Where-Object Status -eq Running
                let prop = eval_atom(&args[0], vars, None).as_string();
                let op = args[1].clone();
                let rhs = args[2].clone();
                for item in input {
                    let lhs = item.get_prop(&prop).cloned().unwrap_or(PsValue::Null);
                    let toks = vec![
                        PsToken::SingleQuoted(lhs.as_string()),
                        op.clone(),
                        rhs.clone(),
                    ];
                    // Preserve numeric type when comparing numbers
                    let passed = if let (PsToken::Word(op_str), Some(n)) = (&op, lhs.as_f64()) {
                        let rhs_val = eval_atom(&rhs, vars, Some(&item));
                        if let Some(rn) = rhs_val.as_f64() {
                            match op_str.to_ascii_lowercase().as_str() {
                                "-eq" => (n - rn).abs() < 1e-9,
                                "-ne" => (n - rn).abs() >= 1e-9,
                                "-gt" => n > rn,
                                "-ge" => n >= rn,
                                "-lt" => n < rn,
                                "-le" => n <= rn,
                                _ => eval_expr_tokens(&toks, vars, Some(&item)).as_bool(),
                            }
                        } else {
                            eval_expr_tokens(&toks, vars, Some(&item)).as_bool()
                        }
                    } else {
                        eval_expr_tokens(&toks, vars, Some(&item)).as_bool()
                    };
                    if passed {
                        out.push(item);
                    }
                }
            }
            Ok((out, None))
        }
        "select-object" | "select" => {
            let mut props: Vec<String> = Vec::new();
            let mut first: Option<usize> = None;
            let mut last: Option<usize> = None;
            let mut expand: Option<String> = None;

            let mut i = 0;
            while i < args.len() {
                if let PsToken::Word(w) = &args[i] {
                    let low = w.to_ascii_lowercase();
                    if low == "-property" && i + 1 < args.len() {
                        props.extend(parse_prop_list(&eval_atom(&args[i + 1], vars, None).as_string()));
                        i += 2;
                        continue;
                    } else if low == "-first" && i + 1 < args.len() {
                        first = eval_atom(&args[i + 1], vars, None).as_string().parse().ok();
                        i += 2;
                        continue;
                    } else if low == "-last" && i + 1 < args.len() {
                        last = eval_atom(&args[i + 1], vars, None).as_string().parse().ok();
                        i += 2;
                        continue;
                    } else if low == "-expandproperty" && i + 1 < args.len() {
                        expand = Some(eval_atom(&args[i + 1], vars, None).as_string());
                        i += 2;
                        continue;
                    }
                }
                props.extend(parse_prop_list(&eval_atom(&args[i], vars, None).as_string()));
                i += 1;
            }

            let mut sliced = input;
            if let Some(n) = first {
                sliced.truncate(n);
            }
            if let Some(n) = last {
                if sliced.len() > n {
                    sliced = sliced.split_off(sliced.len() - n);
                }
            }

            if let Some(exp) = expand {
                let out: Vec<PsValue> = sliced
                    .into_iter()
                    .filter_map(|item| item.get_prop(&exp).cloned())
                    .collect();
                return Ok((out, None));
            }

            if props.is_empty() {
                return Ok((sliced, None));
            }

            let out: Vec<PsValue> = sliced
                .into_iter()
                .map(|item| {
                    let mut m = BTreeMap::new();
                    for p in &props {
                        let val = item.get_prop(p).cloned().unwrap_or(PsValue::Null);
                        m.insert(p.clone(), val);
                    }
                    PsValue::Object(m)
                })
                .collect();
            Ok((out, None))
        }
        "sort-object" | "sort" => {
            let mut prop: Option<String> = None;
            let mut descending = false;
            let mut i = 0;
            while i < args.len() {
                if let PsToken::Word(w) = &args[i] {
                    let low = w.to_ascii_lowercase();
                    if low == "-descending" || low == "-desc" {
                        descending = true;
                        i += 1;
                        continue;
                    } else if low == "-property" && i + 1 < args.len() {
                        prop = Some(eval_atom(&args[i + 1], vars, None).as_string());
                        i += 2;
                        continue;
                    }
                }
                if prop.is_none() {
                    prop = Some(eval_atom(&args[i], vars, None).as_string());
                }
                i += 1;
            }

            let mut sorted = input;
            sorted.sort_by(|a, b| {
                let ord = if let Some(ref p) = prop {
                    let va = a.get_prop(p).cloned().unwrap_or(PsValue::Null);
                    let vb = b.get_prop(p).cloned().unwrap_or(PsValue::Null);
                    va.cmp_loose(&vb)
                } else {
                    a.cmp_loose(b)
                };
                if descending { ord.reverse() } else { ord }
            });
            Ok((sorted, None))
        }
        "measure-object" | "measure" => {
            let mut prop: Option<String> = None;
            let mut do_sum = false;
            let mut do_avg = false;
            let mut do_min = false;
            let mut do_max = false;
            let mut i = 0;
            while i < args.len() {
                if let PsToken::Word(w) = &args[i] {
                    let low = w.to_ascii_lowercase();
                    match low.as_str() {
                        "-property" if i + 1 < args.len() => {
                            prop = Some(eval_atom(&args[i + 1], vars, None).as_string());
                            i += 2;
                            continue;
                        }
                        "-sum" => {
                            do_sum = true;
                            i += 1;
                            continue;
                        }
                        "-average" => {
                            do_avg = true;
                            i += 1;
                            continue;
                        }
                        "-minimum" => {
                            do_min = true;
                            i += 1;
                            continue;
                        }
                        "-maximum" => {
                            do_max = true;
                            i += 1;
                            continue;
                        }
                        _ => {}
                    }
                }
                if prop.is_none() {
                    prop = Some(eval_atom(&args[i], vars, None).as_string());
                }
                i += 1;
            }

            let nums: Vec<f64> = input
                .iter()
                .filter_map(|item| {
                    if let Some(ref p) = prop {
                        item.get_prop(p).and_then(|v| v.as_f64())
                    } else {
                        item.as_f64()
                    }
                })
                .collect();

            let mut m = BTreeMap::new();
            m.insert("Count".to_string(), PsValue::Int(input.len() as i64));
            if let Some(p) = prop {
                m.insert("Property".to_string(), PsValue::Str(p));
            }
            if do_sum {
                let sum: f64 = nums.iter().sum();
                m.insert("Sum".to_string(), PsValue::Float(sum));
            }
            if do_avg {
                let avg = if nums.is_empty() {
                    0.0
                } else {
                    nums.iter().sum::<f64>() / nums.len() as f64
                };
                m.insert("Average".to_string(), PsValue::Float(avg));
            }
            if do_min {
                let min = nums.iter().copied().fold(f64::INFINITY, f64::min);
                m.insert(
                    "Minimum".to_string(),
                    if min.is_finite() { PsValue::Float(min) } else { PsValue::Null },
                );
            }
            if do_max {
                let max = nums.iter().copied().fold(f64::NEG_INFINITY, f64::max);
                m.insert(
                    "Maximum".to_string(),
                    if max.is_finite() { PsValue::Float(max) } else { PsValue::Null },
                );
            }
            Ok((vec![PsValue::Object(m)], None))
        }
        "format-table" | "ft" => {
            let mut props: Vec<String> = Vec::new();
            let mut i = 0;
            while i < args.len() {
                if let PsToken::Word(w) = &args[i] {
                    let low = w.to_ascii_lowercase();
                    if low == "-autosize" || low == "-wrap" {
                        i += 1;
                        continue;
                    } else if low == "-property" && i + 1 < args.len() {
                        props.extend(parse_prop_list(&eval_atom(&args[i + 1], vars, None).as_string()));
                        i += 2;
                        continue;
                    }
                }
                props.extend(parse_prop_list(&eval_atom(&args[i], vars, None).as_string()));
                i += 1;
            }
            let explicit = if props.is_empty() { None } else { Some(props.as_slice()) };
            let formatted = format_ps_table(&input, explicit);
            Ok((Vec::new(), Some(formatted)))
        }
        other => Err(format!("The term '{}' is not recognized as a cmdlet.", other)),
    }
}

fn eval_pipeline(
    env: &mut AdminEnv,
    pipeline: &str,
    vars: &BTreeMap<String, PsValue>,
) -> Result<(Vec<PsValue>, Option<String>), String> {
    let stages = split_top_level(pipeline, '|');
    let mut current_objs: Vec<PsValue> = Vec::new();
    let mut rendered: Option<String> = None;

    for stage in stages {
        let (objs, text) = eval_stage(env, &stage, current_objs, vars)?;
        current_objs = objs;
        if text.is_some() {
            rendered = text;
        }
    }
    Ok((current_objs, rendered))
}

fn split_assignment(stmt: &str) -> Option<(String, String)> {
    let trimmed = stmt.trim();
    if !trimmed.starts_with('$') {
        return None;
    }
    let eq_pos = trimmed.find('=')?;
    // Ignore == or !=
    if trimmed.as_bytes().get(eq_pos + 1) == Some(&b'=') {
        return None;
    }
    let lhs = trimmed[1..eq_pos].trim();
    if lhs.is_empty() || !lhs.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return None;
    }
    let rhs = trimmed[eq_pos + 1..].trim().to_string();
    Some((lhs.to_string(), rhs))
}

pub fn run_powershell(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        return CliOutput::ok(
            "Windows PowerShell\nCopyright (C) Microsoft Corporation. All rights reserved.\n"
                .to_string(),
        );
    }

    // Parse CLI flags: -NoProfile, -NonInteractive, -ExecutionPolicy <pol>, -Command/-c <script>
    let mut i = 0;
    let mut script_parts: Vec<&str> = Vec::new();
    while i < args.len() {
        let low = args[i].to_ascii_lowercase();
        if low == "-noprofile" || low == "-noninteractive" || low == "-nologo" {
            i += 1;
        } else if (low == "-executionpolicy" || low == "-ep") && i + 1 < args.len() {
            i += 2;
        } else if low == "-command" || low == "-c" {
            script_parts.extend_from_slice(&args[i + 1..]);
            break;
        } else {
            script_parts.extend_from_slice(&args[i..]);
            break;
        }
    }

    let script = script_parts.join(" ");
    let mut vars: BTreeMap<String, PsValue> = BTreeMap::new();
    vars.insert("PWD".to_string(), PsValue::Str(env.cwd.clone()));
    vars.insert(
        "PSVersionTable".to_string(),
        PsValue::Str("7.4.6".to_string()),
    );

    let mut stdout = String::new();
    let statements: Vec<String> = script
        .split('\n')
        .flat_map(|line| split_top_level(line, ';'))
        .filter(|s| !s.is_empty())
        .collect();

    for stmt in statements {
        if let Some((var_name, rhs)) = split_assignment(&stmt) {
            match eval_pipeline(env, &rhs, &vars) {
                Ok((objs, _)) => {
                    let val = if objs.len() == 1 {
                        objs.into_iter().next().unwrap_or(PsValue::Null)
                    } else if objs.is_empty() {
                        PsValue::Null
                    } else {
                        PsValue::Str(
                            objs.iter()
                                .map(|v| v.as_string())
                                .collect::<Vec<_>>()
                                .join("\n"),
                        )
                    };
                    vars.insert(var_name, val);
                }
                Err(e) => return CliOutput::err(1, format!("{}\n", e)),
            }
        } else {
            match eval_pipeline(env, &stmt, &vars) {
                Ok((objs, rendered)) => {
                    if let Some(txt) = rendered {
                        stdout.push_str(&txt);
                    } else if !objs.is_empty() {
                        stdout.push_str(&format_ps_table(&objs, None));
                    }
                }
                Err(e) => return CliOutput::err(1, format!("{}\n", e)),
            }
        }
    }

    CliOutput::ok(stdout)
}
