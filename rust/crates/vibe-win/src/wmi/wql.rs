//! Zero-dependency WQL (WMI Query Language) lexer, parser, and evaluator.
//!
//! Supports:
//! - `SELECT * | col1, col2 FROM ClassName [WHERE expr]`
//! - Operators: `=`, `!=`, `<>`, `<`, `<=`, `>`, `>=`, `LIKE` (`%` and `_`), `IS [NOT] NULL`
//! - Boolean connectives: `AND`, `OR`, `NOT`, and arbitrary parenthesized grouping
//! - Case-insensitive keywords and identifiers
//! - String (single or double quoted), integer (decimal or hex), float, boolean, and `NULL` literals

use std::cmp::Ordering;

use super::{CimInstance, CimValue, WmiError, WmiResult};

// ---------------------------------------------------------------------------
// Lexer
// ---------------------------------------------------------------------------

/// Lexical token produced by [`tokenize`].
#[derive(Debug, Clone, PartialEq)]
pub enum Token {
    Select,
    From,
    Where,
    And,
    Or,
    Not,
    Like,
    Is,
    Null,
    True,
    False,
    Star,
    Comma,
    LParen,
    RParen,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    Ident(String),
    StringLit(String),
    IntLit(i64),
    FloatLit(f64),
}

/// Tokenizes a WQL query string into a sequence of [`Token`] values.
pub fn tokenize(input: &str) -> WmiResult<Vec<Token>> {
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut tokens = Vec::new();

    while i < len {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }

        match b {
            b'*' => {
                tokens.push(Token::Star);
                i += 1;
            }
            b',' => {
                tokens.push(Token::Comma);
                i += 1;
            }
            b'(' => {
                tokens.push(Token::LParen);
                i += 1;
            }
            b')' => {
                tokens.push(Token::RParen);
                i += 1;
            }
            b'=' => {
                tokens.push(Token::Eq);
                i += 1;
            }
            b'!' => {
                if i + 1 < len && bytes[i + 1] == b'=' {
                    tokens.push(Token::Ne);
                    i += 2;
                } else {
                    return Err(WmiError::InvalidSyntax(format!(
                        "unexpected '!' at offset {i}; expected '!='"
                    )));
                }
            }
            b'<' => {
                if i + 1 < len && bytes[i + 1] == b'=' {
                    tokens.push(Token::Le);
                    i += 2;
                } else if i + 1 < len && bytes[i + 1] == b'>' {
                    tokens.push(Token::Ne);
                    i += 2;
                } else {
                    tokens.push(Token::Lt);
                    i += 1;
                }
            }
            b'>' => {
                if i + 1 < len && bytes[i + 1] == b'=' {
                    tokens.push(Token::Ge);
                    i += 2;
                } else {
                    tokens.push(Token::Gt);
                    i += 1;
                }
            }
            b'\'' | b'"' => {
                let quote = b;
                i += 1;
                let mut s = String::new();
                let mut closed = false;
                while i < len {
                    let c = bytes[i];
                    if c == b'\\' && i + 1 < len {
                        let next = bytes[i + 1];
                        match next {
                            b'\\' => s.push('\\'),
                            b'\'' => s.push('\''),
                            b'"' => s.push('"'),
                            b'n' => s.push('\n'),
                            b'r' => s.push('\r'),
                            b't' => s.push('\t'),
                            _ => {
                                // Preserve literal backslash for Windows paths inside WQL strings.
                                s.push('\\');
                                s.push(next as char);
                            }
                        }
                        i += 2;
                        continue;
                    }
                    if c == quote {
                        // Doubled quote escape (SQL/WQL style)
                        if i + 1 < len && bytes[i + 1] == quote {
                            s.push(quote as char);
                            i += 2;
                            continue;
                        }
                        closed = true;
                        i += 1;
                        break;
                    }
                    // Safe UTF-8 character advance
                    let ch = input[i..].chars().next().ok_or_else(|| {
                        WmiError::InvalidSyntax("unexpected end of string literal".to_string())
                    })?;
                    s.push(ch);
                    i += ch.len_utf8();
                }
                if !closed {
                    return Err(WmiError::InvalidSyntax(
                        "unterminated string literal in WQL query".to_string(),
                    ));
                }
                tokens.push(Token::StringLit(s));
            }
            b'-' | b'0'..=b'9' => {
                let start = i;
                if b == b'-' {
                    i += 1;
                    if i >= len || !bytes[i].is_ascii_digit() {
                        return Err(WmiError::InvalidSyntax(format!(
                            "unexpected '-' at offset {start}"
                        )));
                    }
                }
                // Hex literal 0x...
                if bytes[start] == b'0'
                    && start + 1 < len
                    && (bytes[start + 1] == b'x' || bytes[start + 1] == b'X')
                {
                    i = start + 2;
                    let hex_start = i;
                    while i < len && bytes[i].is_ascii_hexdigit() {
                        i += 1;
                    }
                    if i == hex_start {
                        return Err(WmiError::InvalidSyntax(format!(
                            "invalid hex literal at offset {start}"
                        )));
                    }
                    let val = i64::from_str_radix(&input[hex_start..i], 16).map_err(|_| {
                        WmiError::InvalidSyntax(format!("hex integer overflow at offset {start}"))
                    })?;
                    tokens.push(Token::IntLit(val));
                } else {
                    while i < len && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                    let mut is_float = false;
                    if i < len && bytes[i] == b'.' && i + 1 < len && bytes[i + 1].is_ascii_digit() {
                        is_float = true;
                        i += 1;
                        while i < len && bytes[i].is_ascii_digit() {
                            i += 1;
                        }
                    }
                    let slice = &input[start..i];
                    if is_float {
                        let v: f64 = slice.parse().map_err(|_| {
                            WmiError::InvalidSyntax(format!("invalid float literal '{slice}'"))
                        })?;
                        tokens.push(Token::FloatLit(v));
                    } else {
                        let v: i64 = slice.parse().map_err(|_| {
                            WmiError::InvalidSyntax(format!("invalid integer literal '{slice}'"))
                        })?;
                        tokens.push(Token::IntLit(v));
                    }
                }
            }
            b'a'..=b'z' | b'A'..=b'Z' | b'_' => {
                let start = i;
                while i < len && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                let word = &input[start..i];
                let tok = match word.to_ascii_uppercase().as_str() {
                    "SELECT" => Token::Select,
                    "FROM" => Token::From,
                    "WHERE" => Token::Where,
                    "AND" => Token::And,
                    "OR" => Token::Or,
                    "NOT" => Token::Not,
                    "LIKE" => Token::Like,
                    "IS" => Token::Is,
                    "NULL" => Token::Null,
                    "TRUE" => Token::True,
                    "FALSE" => Token::False,
                    _ => Token::Ident(word.to_string()),
                };
                tokens.push(tok);
            }
            _ => {
                return Err(WmiError::InvalidSyntax(format!(
                    "unexpected character '{}' at offset {i}",
                    b as char
                )));
            }
        }
    }

    Ok(tokens)
}

// ---------------------------------------------------------------------------
// AST
// ---------------------------------------------------------------------------

/// Projection clause in a WQL `SELECT` statement.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Projection {
    All,
    Columns(Vec<String>),
}

/// Binary operator in a WQL `WHERE` expression.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinaryOp {
    And,
    Or,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    Like,
}

/// Expression node in a WQL `WHERE` clause.
#[derive(Debug, Clone, PartialEq)]
pub enum WqlExpr {
    Binary {
        left: Box<WqlExpr>,
        op: BinaryOp,
        right: Box<WqlExpr>,
    },
    Not(Box<WqlExpr>),
    IsNull {
        expr: Box<WqlExpr>,
        negated: bool,
    },
    Identifier(String),
    Literal(CimValue),
}

/// Parsed WQL query.
#[derive(Debug, Clone, PartialEq)]
pub struct WqlQuery {
    pub projection: Projection,
    pub class_name: String,
    pub filter: Option<WqlExpr>,
}

// ---------------------------------------------------------------------------
// Recursive-descent parser
// ---------------------------------------------------------------------------

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
}

impl Parser {
    fn new(tokens: Vec<Token>) -> Self {
        Self { tokens, pos: 0 }
    }

    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<Token> {
        if self.pos < self.tokens.len() {
            let tok = self.tokens[self.pos].clone();
            self.pos += 1;
            Some(tok)
        } else {
            None
        }
    }

    fn expect(&mut self, expected: &Token) -> WmiResult<()> {
        match self.next() {
            Some(ref tok) if tok == expected => Ok(()),
            Some(other) => Err(WmiError::InvalidQuery(format!(
                "expected {expected:?}, found {other:?}"
            ))),
            None => Err(WmiError::InvalidQuery(format!(
                "unexpected end of query; expected {expected:?}"
            ))),
        }
    }

    fn parse_query(&mut self) -> WmiResult<WqlQuery> {
        self.expect(&Token::Select)?;

        let projection = if matches!(self.peek(), Some(Token::Star)) {
            self.next();
            Projection::All
        } else {
            let mut cols = Vec::new();
            loop {
                match self.next() {
                    Some(Token::Ident(name)) => cols.push(name),
                    Some(other) => {
                        return Err(WmiError::InvalidQuery(format!(
                            "expected column identifier in SELECT list, found {other:?}"
                        )));
                    }
                    None => {
                        return Err(WmiError::InvalidQuery(
                            "unexpected end of query in SELECT list".to_string(),
                        ));
                    }
                }
                if matches!(self.peek(), Some(Token::Comma)) {
                    self.next();
                } else {
                    break;
                }
            }
            Projection::Columns(cols)
        };

        self.expect(&Token::From)?;

        let class_name = match self.next() {
            Some(Token::Ident(name)) => name,
            Some(other) => {
                return Err(WmiError::InvalidQuery(format!(
                    "expected class name after FROM, found {other:?}"
                )));
            }
            None => {
                return Err(WmiError::InvalidQuery(
                    "expected class name after FROM".to_string(),
                ));
            }
        };

        let filter = if matches!(self.peek(), Some(Token::Where)) {
            self.next();
            Some(self.parse_or()?)
        } else {
            None
        };

        if let Some(extra) = self.peek() {
            return Err(WmiError::InvalidQuery(format!(
                "unexpected trailing token {extra:?}"
            )));
        }

        Ok(WqlQuery {
            projection,
            class_name,
            filter,
        })
    }

    fn parse_or(&mut self) -> WmiResult<WqlExpr> {
        let mut left = self.parse_and()?;
        while matches!(self.peek(), Some(Token::Or)) {
            self.next();
            let right = self.parse_and()?;
            left = WqlExpr::Binary {
                left: Box::new(left),
                op: BinaryOp::Or,
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_and(&mut self) -> WmiResult<WqlExpr> {
        let mut left = self.parse_not()?;
        while matches!(self.peek(), Some(Token::And)) {
            self.next();
            let right = self.parse_not()?;
            left = WqlExpr::Binary {
                left: Box::new(left),
                op: BinaryOp::And,
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_not(&mut self) -> WmiResult<WqlExpr> {
        if matches!(self.peek(), Some(Token::Not)) {
            self.next();
            let inner = self.parse_not()?;
            return Ok(WqlExpr::Not(Box::new(inner)));
        }
        self.parse_comparison()
    }

    fn parse_comparison(&mut self) -> WmiResult<WqlExpr> {
        let left = self.parse_primary()?;

        if matches!(self.peek(), Some(Token::Is)) {
            self.next();
            let negated = if matches!(self.peek(), Some(Token::Not)) {
                self.next();
                true
            } else {
                false
            };
            self.expect(&Token::Null)?;
            return Ok(WqlExpr::IsNull {
                expr: Box::new(left),
                negated,
            });
        }

        // Support `field NOT LIKE pattern`
        if matches!(self.peek(), Some(Token::Not))
            && matches!(self.tokens.get(self.pos + 1), Some(Token::Like))
        {
            self.next();
            self.next();
            let right = self.parse_primary()?;
            return Ok(WqlExpr::Not(Box::new(WqlExpr::Binary {
                left: Box::new(left),
                op: BinaryOp::Like,
                right: Box::new(right),
            })));
        }

        let op = match self.peek() {
            Some(Token::Eq) => Some(BinaryOp::Eq),
            Some(Token::Ne) => Some(BinaryOp::Ne),
            Some(Token::Lt) => Some(BinaryOp::Lt),
            Some(Token::Le) => Some(BinaryOp::Le),
            Some(Token::Gt) => Some(BinaryOp::Gt),
            Some(Token::Ge) => Some(BinaryOp::Ge),
            Some(Token::Like) => Some(BinaryOp::Like),
            _ => None,
        };

        if let Some(op) = op {
            self.next();
            let right = self.parse_primary()?;
            return Ok(WqlExpr::Binary {
                left: Box::new(left),
                op,
                right: Box::new(right),
            });
        }

        Ok(left)
    }

    fn parse_primary(&mut self) -> WmiResult<WqlExpr> {
        match self.next() {
            Some(Token::LParen) => {
                let expr = self.parse_or()?;
                self.expect(&Token::RParen)?;
                Ok(expr)
            }
            Some(Token::Ident(name)) => Ok(WqlExpr::Identifier(name)),
            Some(Token::StringLit(s)) => Ok(WqlExpr::Literal(CimValue::String(s))),
            Some(Token::IntLit(n)) => Ok(WqlExpr::Literal(CimValue::Int(n))),
            Some(Token::FloatLit(f)) => Ok(WqlExpr::Literal(CimValue::Float(f))),
            Some(Token::True) => Ok(WqlExpr::Literal(CimValue::Bool(true))),
            Some(Token::False) => Ok(WqlExpr::Literal(CimValue::Bool(false))),
            Some(Token::Null) => Ok(WqlExpr::Literal(CimValue::Null)),
            Some(other) => Err(WmiError::InvalidQuery(format!(
                "unexpected token {other:?} in WHERE expression"
            ))),
            None => Err(WmiError::InvalidQuery(
                "unexpected end of WHERE expression".to_string(),
            )),
        }
    }
}

/// Parses a WQL query string into a [`WqlQuery`].
pub fn parse_wql(query: &str) -> WmiResult<WqlQuery> {
    let tokens = tokenize(query)?;
    if tokens.is_empty() {
        return Err(WmiError::InvalidQuery("empty WQL query".to_string()));
    }
    let mut parser = Parser::new(tokens);
    parser.parse_query()
}

// ---------------------------------------------------------------------------
// Evaluator
// ---------------------------------------------------------------------------

/// Case-insensitive WQL `LIKE` wildcard matcher supporting `%` (0+ chars) and `_` (1 char).
///
/// Uses an iterative two-pointer algorithm so pathological patterns never backtrack exponentially.
pub fn wql_like_match(text: &str, pattern: &str) -> bool {
    let t: Vec<char> = text.chars().map(|c| c.to_ascii_lowercase()).collect();
    let p: Vec<char> = pattern.chars().map(|c| c.to_ascii_lowercase()).collect();

    let (mut ti, mut pi) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_ti: usize = 0;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '_' || p[pi] == t[ti]) {
            ti += 1;
            pi += 1;
        } else if pi < p.len() && p[pi] == '%' {
            star_pi = Some(pi);
            pi += 1;
            star_ti = ti;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }

    while pi < p.len() && p[pi] == '%' {
        pi += 1;
    }

    pi == p.len()
}

fn eval_value(expr: &WqlExpr, instance: &CimInstance) -> WmiResult<CimValue> {
    match expr {
        WqlExpr::Identifier(name) => Ok(instance.get(name).unwrap_or(CimValue::Null)),
        WqlExpr::Literal(val) => Ok(val.clone()),
        _ => Ok(CimValue::Bool(eval_expr(expr, instance)?)),
    }
}

/// Evaluates a WQL boolean expression against a [`CimInstance`].
pub fn eval_expr(expr: &WqlExpr, instance: &CimInstance) -> WmiResult<bool> {
    match expr {
        WqlExpr::Not(inner) => Ok(!eval_expr(inner, instance)?),
        WqlExpr::IsNull { expr, negated } => {
            let val = eval_value(expr, instance)?;
            Ok(if *negated {
                !val.is_null()
            } else {
                val.is_null()
            })
        }
        WqlExpr::Binary { left, op, right } => match op {
            BinaryOp::And => Ok(eval_expr(left, instance)? && eval_expr(right, instance)?),
            BinaryOp::Or => Ok(eval_expr(left, instance)? || eval_expr(right, instance)?),
            BinaryOp::Like => {
                let lv = eval_value(left, instance)?;
                let rv = eval_value(right, instance)?;
                match (lv.as_str(), rv.as_str()) {
                    (Some(text), Some(pat)) => Ok(wql_like_match(text, pat)),
                    _ => Ok(false),
                }
            }
            BinaryOp::Eq => {
                let lv = eval_value(left, instance)?;
                let rv = eval_value(right, instance)?;
                Ok(lv.wql_cmp(&rv) == Some(Ordering::Equal))
            }
            BinaryOp::Ne => {
                let lv = eval_value(left, instance)?;
                let rv = eval_value(right, instance)?;
                if lv.is_null() && rv.is_null() {
                    Ok(false)
                } else if lv.is_null() || rv.is_null() {
                    Ok(true)
                } else {
                    Ok(lv.wql_cmp(&rv) != Some(Ordering::Equal))
                }
            }
            BinaryOp::Lt => {
                let lv = eval_value(left, instance)?;
                let rv = eval_value(right, instance)?;
                Ok(lv.wql_cmp(&rv) == Some(Ordering::Less))
            }
            BinaryOp::Le => {
                let lv = eval_value(left, instance)?;
                let rv = eval_value(right, instance)?;
                Ok(matches!(
                    lv.wql_cmp(&rv),
                    Some(Ordering::Less | Ordering::Equal)
                ))
            }
            BinaryOp::Gt => {
                let lv = eval_value(left, instance)?;
                let rv = eval_value(right, instance)?;
                Ok(lv.wql_cmp(&rv) == Some(Ordering::Greater))
            }
            BinaryOp::Ge => {
                let lv = eval_value(left, instance)?;
                let rv = eval_value(right, instance)?;
                Ok(matches!(
                    lv.wql_cmp(&rv),
                    Some(Ordering::Greater | Ordering::Equal)
                ))
            }
        },
        WqlExpr::Identifier(name) => {
            let val = instance.get(name).unwrap_or(CimValue::Null);
            Ok(match val {
                CimValue::Bool(b) => b,
                CimValue::Int(n) => n != 0,
                CimValue::Uint(n) => n != 0,
                _ => false,
            })
        }
        WqlExpr::Literal(val) => Ok(match val {
            CimValue::Bool(b) => *b,
            CimValue::Int(n) => *n != 0,
            CimValue::Uint(n) => *n != 0,
            _ => false,
        }),
    }
}

/// Evaluates a parsed [`WqlQuery`] against a slice of candidate instances,
/// filtering by `WHERE` and applying column projection.
pub fn eval_query(query: &WqlQuery, instances: &[CimInstance]) -> WmiResult<Vec<CimInstance>> {
    let mut out = Vec::new();
    for inst in instances {
        let matched = match &query.filter {
            Some(expr) => eval_expr(expr, inst)?,
            None => true,
        };
        if matched {
            let projected = match &query.projection {
                Projection::All => inst.clone(),
                Projection::Columns(cols) => inst.project(cols),
            };
            out.push(projected);
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_instances() -> Vec<CimInstance> {
        vec![
            CimInstance::new("Win32_Process", r"root\cimv2")
                .with_prop("Name", "System")
                .with_prop("ProcessId", 4u32)
                .with_prop("WorkingSetSize", 262_144u64)
                .with_prop("Elevated", true)
                .with_prop("ExecutablePath", CimValue::Null),
            CimInstance::new("Win32_Process", r"root\cimv2")
                .with_prop("Name", "svchost.exe")
                .with_prop("ProcessId", 620u32)
                .with_prop("WorkingSetSize", 24_000_000u64)
                .with_prop("Elevated", true)
                .with_prop("ExecutablePath", r"C:\Windows\System32\svchost.exe"),
            CimInstance::new("Win32_Process", r"root\cimv2")
                .with_prop("Name", "explorer.exe")
                .with_prop("ProcessId", 1420u32)
                .with_prop("WorkingSetSize", 68_000_000u64)
                .with_prop("Elevated", false)
                .with_prop("ExecutablePath", r"C:\Windows\explorer.exe"),
        ]
    }

    #[test]
    fn parse_select_star_and_columns_case_insensitive() {
        let q1 = parse_wql("select * from win32_process").expect("parse");
        assert_eq!(q1.projection, Projection::All);
        assert_eq!(q1.class_name, "win32_process");
        assert!(q1.filter.is_none());

        let q2 = parse_wql("SELECT Name, ProcessId FROM Win32_Process WHERE ProcessId >= 620")
            .expect("parse");
        assert_eq!(
            q2.projection,
            Projection::Columns(vec!["Name".to_string(), "ProcessId".to_string()])
        );
        assert!(q2.filter.is_some());
    }

    #[test]
    fn eval_comparisons_and_boolean_precedence() {
        let insts = sample_instances();

        // AND binds tighter than OR
        let q = parse_wql(
            "SELECT Name FROM Win32_Process WHERE ProcessId = 4 OR Elevated = FALSE AND WorkingSetSize > 50000000",
        )
        .expect("parse");
        let res = eval_query(&q, &insts).expect("eval");
        assert_eq!(res.len(), 2);
        assert_eq!(res[0].get_str("Name"), Some("System"));
        assert_eq!(res[1].get_str("Name"), Some("explorer.exe"));

        // Parentheses override precedence
        let q2 = parse_wql(
            "SELECT Name FROM Win32_Process WHERE (ProcessId = 4 OR Elevated = FALSE) AND WorkingSetSize > 50000000",
        )
        .expect("parse");
        let res2 = eval_query(&q2, &insts).expect("eval");
        assert_eq!(res2.len(), 1);
        assert_eq!(res2[0].get_str("Name"), Some("explorer.exe"));
    }

    #[test]
    fn eval_not_ne_and_null_checks() {
        let insts = sample_instances();

        let q1 = parse_wql("SELECT Name FROM Win32_Process WHERE ExecutablePath IS NULL").unwrap();
        let r1 = eval_query(&q1, &insts).unwrap();
        assert_eq!(r1.len(), 1);
        assert_eq!(r1[0].get_str("Name"), Some("System"));

        let q2 =
            parse_wql("SELECT Name FROM Win32_Process WHERE ExecutablePath != NULL AND Name <> 'svchost.exe'")
                .unwrap();
        let r2 = eval_query(&q2, &insts).unwrap();
        assert_eq!(r2.len(), 1);
        assert_eq!(r2[0].get_str("Name"), Some("explorer.exe"));

        let q3 = parse_wql("SELECT Name FROM Win32_Process WHERE NOT (ProcessId <= 620)").unwrap();
        let r3 = eval_query(&q3, &insts).unwrap();
        assert_eq!(r3.len(), 1);
        assert_eq!(r3[0].get_str("Name"), Some("explorer.exe"));
    }

    #[test]
    fn like_wildcards_percent_and_underscore() {
        assert!(wql_like_match("svchost.exe", "SVC%.EXE"));
        assert!(wql_like_match("svchost.exe", "svc____.exe"));
        assert!(!wql_like_match("svchost.exe", "svc___.exe"));
        assert!(wql_like_match("Win32_Process", "%process"));
        assert!(wql_like_match("anything", "%%%"));

        let insts = sample_instances();
        let q = parse_wql("SELECT Name FROM Win32_Process WHERE Name LIKE '___host%'").unwrap();
        let res = eval_query(&q, &insts).unwrap();
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].get_str("Name"), Some("svchost.exe"));
    }

    #[test]
    fn invalid_queries_return_errors() {
        assert!(parse_wql("").is_err());
        assert!(parse_wql("DELETE FROM Win32_Process").is_err());
        assert!(parse_wql("SELECT * FROM Win32_Process WHERE Name = 'unterminated").is_err());
        assert!(parse_wql("SELECT * FROM Win32_Process WHERE (ProcessId = 1").is_err());
    }
}
