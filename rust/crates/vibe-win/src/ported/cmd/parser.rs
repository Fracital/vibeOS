//! Lexer, variable expander, and recursive-descent parser for NT 5.1 `cmd.exe`.
//!
//! Ported 1:1 from `NT/base/cmd/clex.c` and `NT/base/cmd/cparse.c`.

use std::collections::BTreeMap;

// PORT-REF: cmd.exe:cmd.h:CMDEXTVERSION
pub const CMDEXTVERSION: i32 = 2;

// PORT-REF: cmd.exe:cmd.h:GT_NORMAL
const GT_NORMAL: u32 = 0;
const GT_ARGSTR: u32 = 1;
const LX_QUOTE: u32 = 2;
const GT_EQOK: u32 = 4;
const GT_LPOP: u32 = 8;
const GT_RPOP: u32 = 16;
const GT_REM: u32 = 32;

// PORT-REF: cmd.exe:cmd.h:CMDNODE_FLAG_IF_IGNCASE
pub const CMDNODE_FLAG_IF_IGNCASE: u32 = 0x0002;

// PORT-REF: cmd.exe:cmd.h:FOR_LOOP
pub const FOR_LOOP: u32 = 0x0001;
pub const FOR_MATCH_DIRONLY: u32 = 0x0002;
pub const FOR_MATCH_RECURSE: u32 = 0x0004;
pub const FOR_MATCH_PARSE: u32 = 0x0008;

// PORT-REF: cmd.exe:cmd.h:STDIN
pub const STDIN_HANDLE: u8 = 0;
pub const STDOUT_HANDLE: u8 = 1;
pub const STDERR_HANDLE: u8 = 2;

/// Token type returned by `Lex` / `GeToken`.
// PORT-REF: cmd.exe:cmd.h:TEXTOKEN
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TokenKind {
    Eos,
    Newline,
    Text,
    Op(char),
}

/// Redirection operation kind.
// PORT-REF: cmd.exe:cmd.h:relem
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RedirOp {
    Input,
    Output,
    Append,
}

/// Single I/O redirection target (`<`, `>`, `>>`, `2>&1`, etc.).
// PORT-REF: cmd.exe:cmd.h:relem
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RedirElem {
    pub handle: u8,
    pub op: RedirOp,
    /// Either a filename or `&<digit>` for handle duplication (e.g. `2>&1` -> `"&1"`).
    pub target: String,
}

/// Comparison operator for extended `IF` statements.
// PORT-REF: cmd.exe:cmd.h:CMDNODE_ARG_IF_EQU
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmpOp {
    Equ,
    Neq,
    Lss,
    Leq,
    Gtr,
    Geq,
}

/// Condition inside an `IF` node.
// PORT-REF: cmd.exe:cparse.c:ParseCond
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IfCond {
    Not(Box<IfCond>),
    ErrorLevel(String),
    CmdExtVersion(String),
    Defined(String),
    Exist(String),
    StrCmp {
        lhs: String,
        rhs: String,
        ignore_case: bool,
    },
    GenCmp {
        lhs: String,
        rhs: String,
        op: CmpOp,
        ignore_case: bool,
    },
}

/// Parse tree node matching NT 5.1 `struct node`, `cmdnode`, `fornode`, `ifnode`.
// PORT-REF: cmd.exe:cmd.h:node
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Node {
    Cmd {
        cmdline: String,
        argptr: String,
        rio: Vec<RedirElem>,
    },
    Rem {
        argptr: String,
    },
    Help {
        topic: String,
    },
    ComSep {
        lhs: Box<Node>,
        rhs: Box<Node>,
        is_lf: bool,
    },
    Or {
        lhs: Box<Node>,
        rhs: Box<Node>,
    },
    And {
        lhs: Box<Node>,
        rhs: Box<Node>,
    },
    Pipe {
        lhs: Box<Node>,
        rhs: Box<Node>,
    },
    Paren {
        inner: Box<Node>,
        rio: Vec<RedirElem>,
    },
    Silent {
        inner: Box<Node>,
        rio: Vec<RedirElem>,
    },
    If {
        cond: IfCond,
        ifbody: Box<Node>,
        elsebody: Option<Box<Node>>,
    },
    For {
        var: char,
        flags: u32,
        opts: Option<String>,
        arglist: String,
        body: Box<Node>,
    },
}

impl Node {
    pub fn redirs_mut(&mut self) -> Option<&mut Vec<RedirElem>> {
        match self {
            Node::Cmd { rio, .. } | Node::Paren { rio, .. } | Node::Silent { rio, .. } => Some(rio),
            _ => None,
        }
    }
}

/// Parser error mirroring `PSError` / `PError`.
// PORT-REF: cmd.exe:cparse.c:PSError
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError {
    pub message: String,
}

impl ParseError {
    pub fn unexpected(tok: &str) -> Self {
        if tok.is_empty() || tok == "\n" {
            Self {
                message: "The syntax of the command is incorrect.".to_string(),
            }
        } else {
            Self {
                message: format!("{tok} was unexpected at this time."),
            }
        }
    }

    pub fn syntax() -> Self {
        Self {
            message: "The syntax of the command is incorrect.".to_string(),
        }
    }
}

/// Dynamic environment lookup context for `%VAR%` and `!VAR!` expansion.
// PORT-REF: cmd.exe:cenv.c:GetEnvVar
pub trait EnvLookup {
    fn get_env(&self, name: &str) -> Option<String>;
    fn extensions_enabled(&self) -> bool;
    fn in_batch(&self) -> bool {
        false
    }
    fn batch_arg(&self, _idx: usize) -> Option<String> {
        None
    }
    fn batch_all_args(&self) -> Option<String> {
        None
    }
}

/// Simple map-backed lookup for standalone parser tests.
pub struct MapEnv {
    pub vars: BTreeMap<String, String>,
    pub extensions: bool,
    pub in_batch: bool,
}

impl EnvLookup for MapEnv {
    fn get_env(&self, name: &str) -> Option<String> {
        for (k, v) in &self.vars {
            if k.eq_ignore_ascii_case(name) {
                return Some(v.clone());
            }
        }
        None
    }

    fn extensions_enabled(&self) -> bool {
        self.extensions
    }

    fn in_batch(&self) -> bool {
        self.in_batch
    }
}

/// Expand `%VAR%`, `%VAR:~start,len%`, `%VAR:old=new%`, and `%VAR:*old=new%`
/// on a raw command line before lexing.
// PORT-REF: cmd.exe:clex.c:SubVar
pub fn expand_percent_vars(input: &str, env: &dyn EnvLookup) -> Result<String, ParseError> {
    expand_vars_with_delim(input, '%', env)
}

/// Expand delayed `!VAR!` variables at command dispatch time.
// PORT-REF: cmd.exe:cmd.c:DelayedEnvVarSub
pub fn expand_delayed_vars(input: &str, env: &dyn EnvLookup) -> Result<String, ParseError> {
    expand_vars_with_delim(input, '!', env)
}

// PORT-REF: cmd.exe:clex.c:SubVar
fn expand_vars_with_delim(
    input: &str,
    delim: char,
    env: &dyn EnvLookup,
) -> Result<String, ParseError> {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < chars.len() {
        let c = chars[i];
        if c != delim {
            out.push(c);
            i += 1;
            continue;
        }
        i += 1;

        if i < chars.len() && chars[i] == delim && delim == '%' && env.in_batch() {
            out.push('%');
            i += 1;
            continue;
        }

        if delim == '%' && env.in_batch() && env.extensions_enabled() && i < chars.len() && chars[i] == '*' {
            if let Some(all) = env.batch_all_args() {
                out.push_str(&all);
            }
            i += 1;
            continue;
        }

        if delim == '%' && env.in_batch() && i < chars.len() && chars[i].is_ascii_digit() {
            let idx = (chars[i] as u8 - b'0') as usize;
            if let Some(val) = env.batch_arg(idx) {
                out.push_str(&val);
            }
            i += 1;
            continue;
        }

        match ms_env_var(&chars[i..], delim, env)? {
            Some((expanded, consumed)) => {
                out.push_str(&expanded);
                i += consumed;
            }
            None => {
                // Interactive mode keeps unmatched `%FOO%`; batch mode strips defined-syntax missing vars.
                if env.in_batch() || delim == '!' {
                    // Check if a closing delimiter exists on the same line; if so, consume it in batch/delayed mode.
                    if let Some(close_rel) = chars[i..].iter().position(|&ch| ch == delim || ch == '\n') {
                        if chars[i + close_rel] == delim && close_rel > 0 {
                            i += close_rel + 1;
                            continue;
                        }
                    }
                    if delim == '%' {
                        out.push(delim);
                    }
                } else {
                    out.push(delim);
                }
            }
        }
    }

    Ok(out)
}

/// Core variable expansion routine handling `:str1=str2`, `:*str1=str2`, and `:~off,len`.
// PORT-REF: cmd.exe:clex.c:MSEnvVar
fn ms_env_var(
    slice: &[char],
    delim: char,
    env: &dyn EnvLookup,
) -> Result<Option<(String, usize)>, ParseError> {
    let ext = env.extensions_enabled();
    let mut pos = 0;

    while pos < slice.len() {
        let ch = slice[pos];
        if ch == delim || ch == '\n' {
            break;
        }
        if ext && ch == ':' && slice.get(pos + 1).copied() != Some(delim) {
            break;
        }
        pos += 1;
    }

    if pos == 0 || pos >= slice.len() || slice[pos] == '\n' {
        return Ok(None);
    }

    let term = slice[pos];
    let var_name: String = slice[..pos].iter().collect();
    pos += 1;

    let Some(val) = env.get_env(&var_name) else {
        return Ok(None);
    };

    if !ext || term != ':' {
        return Ok(Some((val, pos)));
    }

    // Substring extraction: %VAR:~start[,len]%
    if slice.get(pos).copied() == Some('~') {
        pos += 1;
        let (off_raw, next_pos) = parse_signed_int(slice, pos);
        pos = next_pos;

        let val_chars: Vec<char> = val.chars().collect();
        let total = val_chars.len() as isize;
        let mut noff = off_raw;
        if noff < 0 {
            noff += total;
        }
        let noff = noff.clamp(0, total) as usize;
        let rem = (val_chars.len() - noff) as isize;

        let nlen = if slice.get(pos).copied() == Some(',') {
            pos += 1;
            let (len_raw, next_pos2) = parse_signed_int(slice, pos);
            pos = next_pos2;
            let mut l = len_raw;
            if l < 0 {
                l += rem;
            }
            l.clamp(0, rem) as usize
        } else {
            rem as usize
        };

        if slice.get(pos).copied() != Some(delim) {
            return Ok(None);
        }
        pos += 1;

        let sub: String = val_chars[noff..noff + nlen].iter().collect();
        return Ok(Some((sub, pos)));
    }

    // Search and replace: %VAR:[*]str1=str2%
    let prefix_match = if slice.get(pos).copied() == Some('*') {
        pos += 1;
        true
    } else {
        false
    };

    let search_start = pos;
    while pos < slice.len() && slice[pos] != '=' && slice[pos] != '\n' {
        pos += 1;
    }
    if pos >= slice.len() || slice[pos] != '=' {
        return Ok(None);
    }
    let search: String = slice[search_start..pos].iter().collect();
    if search.is_empty() {
        return Err(ParseError::unexpected("="));
    }
    pos += 1;

    let repl_start = pos;
    while pos < slice.len() && slice[pos] != delim && slice[pos] != '\n' {
        pos += 1;
    }
    if pos >= slice.len() || slice[pos] != delim {
        return Ok(None);
    }
    let repl: String = slice[repl_start..pos].iter().collect();
    pos += 1;

    if val.is_empty() {
        return Ok(Some((String::new(), pos)));
    }

    let replaced = replace_ci(&val, &search, &repl, prefix_match);
    Ok(Some((replaced, pos)))
}

fn parse_signed_int(slice: &[char], mut pos: usize) -> (isize, usize) {
    let mut neg = false;
    if slice.get(pos).copied() == Some('-') {
        neg = true;
        pos += 1;
    } else if slice.get(pos).copied() == Some('+') {
        pos += 1;
    }
    let start = pos;
    while pos < slice.len() && slice[pos].is_ascii_digit() {
        pos += 1;
    }
    let num: isize = if pos > start {
        slice[start..pos].iter().collect::<String>().parse().unwrap_or(0)
    } else {
        0
    };
    (if neg { -num } else { num }, pos)
}

fn replace_ci(haystack: &str, needle: &str, repl: &str, prefix_match: bool) -> String {
    let h_chars: Vec<char> = haystack.chars().collect();
    let n_chars: Vec<char> = needle.chars().collect();
    let n_len = n_chars.len();
    if n_len == 0 {
        return haystack.to_string();
    }

    let mut out = String::with_capacity(haystack.len());
    let mut i = 0;
    while i < h_chars.len() {
        if i + n_len <= h_chars.len()
            && h_chars[i..i + n_len]
                .iter()
                .zip(n_chars.iter())
                .all(|(a, b)| a.eq_ignore_ascii_case(b))
        {
            if prefix_match {
                let mut res = String::from(repl);
                for &ch in &h_chars[i + n_len..] {
                    res.push(ch);
                }
                return res;
            }
            out.push_str(repl);
            i += n_len;
        } else {
            out.push(h_chars[i]);
            i += 1;
        }
    }
    out
}

/// NT 5.1 command-line lexer mirroring `clex.c`.
// PORT-REF: cmd.exe:clex.c:Lex
struct Lexer {
    buf: Vec<char>,
    pos: usize,
    prev_pos: usize,
    at_is_token: bool,
    tok_buf: String,
    tok_kind: TokenKind,
}

impl Lexer {
    fn new(input: &str) -> Self {
        // Normalize CRLF -> LF as `clex.c:FillBuf` does.
        let mut buf = Vec::with_capacity(input.len() + 1);
        let mut chars = input.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '\r' && chars.peek() == Some(&'\n') {
                continue;
            }
            buf.push(c);
        }
        Self {
            buf,
            pos: 0,
            prev_pos: 0,
            at_is_token: false,
            tok_buf: String::new(),
            tok_kind: TokenKind::Eos,
        }
    }

    // PORT-REF: cmd.exe:clex.c:IsData
    fn is_data(&self) -> bool {
        self.pos < self.buf.len()
    }

    // PORT-REF: cmd.exe:clex.c:GetByte
    fn get_byte(&mut self) -> Option<char> {
        if self.pos < self.buf.len() {
            let c = self.buf[self.pos];
            self.pos += 1;
            Some(c)
        } else {
            self.pos += 1; // keep unget symmetric
            None
        }
    }

    // PORT-REF: cmd.exe:clex.c:UnGetByte
    fn unget_byte(&mut self) {
        if self.pos > 0 {
            self.pos -= 1;
        }
    }

    // PORT-REF: cmd.exe:clex.c:Lex (LX_UNGET)
    fn unget_token(&mut self) {
        self.pos = self.prev_pos;
    }

    fn is_delimiter(c: char, eq_ok: bool) -> bool {
        if eq_ok {
            matches!(c, ',' | ';')
        } else {
            matches!(c, '=' | ',' | ';')
        }
    }

    fn is_space_no_nl(c: char) -> bool {
        c == ' ' || c == '\t' || c == '\x0b' || c == '\x0c'
    }

    // PORT-REF: cmd.exe:clex.c:TextCheck
    fn text_check(&mut self, lflag: &mut u32) -> (Option<char>, bool) {
        let Some(mut c) = self.get_byte() else {
            *lflag &= !(LX_QUOTE | GT_REM);
            return (None, true);
        };

        let in_quote_or_rem = (*lflag & (LX_QUOTE | GT_REM)) != 0;

        match c {
            '@' => {
                if !in_quote_or_rem && self.at_is_token {
                    return (Some(c), true);
                }
            }
            '(' => {
                if !in_quote_or_rem && (*lflag & GT_LPOP) != 0 {
                    return (Some(c), true);
                }
            }
            ')' => {
                if !in_quote_or_rem && (*lflag & GT_RPOP) != 0 {
                    return (Some(c), true);
                }
            }
            '\n' => {
                *lflag &= !(LX_QUOTE | GT_REM);
                return (Some(c), true);
            }
            '&' | '<' | '|' | '>' => {
                if !in_quote_or_rem {
                    return (Some(c), true);
                }
            }
            _ => {}
        }

        // Caret escape `^` outside quotes and REM
        if c == '^' && !in_quote_or_rem {
            match self.get_byte() {
                Some('\n') => match self.get_byte() {
                    Some(next) => c = next,
                    None => return (None, true),
                },
                Some(next) => c = next,
                None => return (None, true),
            }
            return (Some(c), false);
        }

        if c == '"' {
            *lflag ^= LX_QUOTE;
        }

        if (*lflag & (GT_ARGSTR | LX_QUOTE | GT_REM)) == 0
            && (Self::is_space_no_nl(c) || Self::is_delimiter(c, (*lflag & GT_EQOK) != 0))
        {
            return (Some(c), true);
        }

        // Handle-specific redirection digit: `2>`, `2>>`, `2>&1`, `0<`
        if c.is_ascii_digit() && !in_quote_or_rem {
            let prev_ok = if self.pos < 2 {
                true
            } else {
                let prev = self.buf[self.pos - 2];
                Self::is_space_no_nl(prev) || matches!(prev, '(' | ')' | '|' | '&' | '=' | ',' | ';' | '"')
            };
            if prev_ok && matches!(self.buf.get(self.pos).copied(), Some('<' | '>')) {
                return (Some(c), true);
            }
        }

        (Some(c), false)
    }

    // PORT-REF: cmd.exe:clex.c:Lex
    fn lex(&mut self, mut lflag: u32) -> TokenKind {
        self.prev_pos = self.pos;
        self.tok_buf.clear();

        if (lflag & (GT_ARGSTR | GT_REM)) == 0 {
            let eq_ok = (lflag & GT_EQOK) != 0;
            loop {
                match self.get_byte() {
                    Some(c) if Self::is_space_no_nl(c) || Self::is_delimiter(c, eq_ok) => {}
                    _ => {
                        self.unget_byte();
                        break;
                    }
                }
            }
        }

        let (first_opt, is_delop) = self.text_check(&mut lflag);
        if is_delop {
            let Some(mut c) = first_opt else {
                self.tok_kind = TokenKind::Eos;
                return TokenKind::Eos;
            };
            self.tok_buf.push(c);

            if c.is_ascii_digit() {
                if let Some(next) = self.get_byte() {
                    c = next;
                    self.tok_buf.push(c);
                }
            }

            if matches!(c, '|' | '&' | '>' | '<') {
                let prev = c;
                let mut next = self.get_byte();
                if next == Some(prev) {
                    self.tok_buf.push(prev);
                    next = self.get_byte();
                }

                if matches!(prev, '>' | '<') {
                    if next == Some('&') {
                        self.tok_buf.push('&');
                        let mut d = self.get_byte();
                        while let Some(ch) = d {
                            if Self::is_space_no_nl(ch) || Self::is_delimiter(ch, false) {
                                d = self.get_byte();
                            } else {
                                break;
                            }
                        }
                        if let Some(ch) = d {
                            if ch.is_ascii_digit() {
                                self.tok_buf.push(ch);
                                let _ = self.get_byte();
                            }
                        }
                    }
                }
                self.unget_byte();
            }

            let kind = if self.tok_buf == "\n" {
                TokenKind::Newline
            } else {
                TokenKind::Op(self.tok_buf.chars().next().unwrap_or('\0'))
            };
            self.tok_kind = kind.clone();
            return kind;
        }

        if let Some(c) = first_opt {
            self.tok_buf.push(c);
        }
        self.at_is_token = false;

        loop {
            let (ch_opt, stop) = self.text_check(&mut lflag);
            if stop {
                self.unget_byte();
                break;
            }
            if let Some(ch) = ch_opt {
                self.tok_buf.push(ch);
            } else {
                break;
            }
        }

        self.tok_kind = TokenKind::Text;
        TokenKind::Text
    }
}

/// Recursive-descent parser mirroring `NT/base/cmd/cparse.c`.
// PORT-REF: cmd.exe:cparse.c:Parser
pub struct CmdParser {
    lex: Lexer,
    extensions: bool,
    stmt_stack: Vec<StmtContext>,
    pending_parens: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StmtContext {
    Top,
    Paren,
    If,
    For,
}

impl CmdParser {
    // PORT-REF: cmd.exe:cparse.c:Parser
    pub fn parse_line(input: &str, env: &dyn EnvLookup) -> Result<Option<Node>, ParseError> {
        let expanded = expand_percent_vars(input, env)?;
        let mut parser = Self {
            lex: Lexer::new(&expanded),
            extensions: env.extensions_enabled(),
            stmt_stack: Vec::new(),
            pending_parens: 0,
        };

        let node = parser.parse_statement(StmtContext::Top)?;
        if let Some(ref _n) = node {
            if parser.lex.is_data() {
                let kind = parser.get_token(GT_NORMAL);
                if kind != TokenKind::Newline && kind != TokenKind::Eos {
                    return Err(ParseError::unexpected(&parser.lex.tok_buf));
                }
            }
        }
        Ok(node)
    }

    // PORT-REF: cmd.exe:cparse.c:GeToken
    fn get_token(&mut self, mut flag: u32) -> TokenKind {
        if self.pending_parens != 0 {
            flag |= GT_RPOP;
        }
        self.lex.lex(flag)
    }

    // PORT-REF: cmd.exe:cparse.c:GeTexTok
    fn get_text_token(&mut self, flag: u32) -> Result<String, ParseError> {
        if self.get_token(flag) != TokenKind::Text {
            return Err(ParseError::unexpected(&self.lex.tok_buf));
        }
        Ok(self.lex.tok_buf.clone())
    }

    // PORT-REF: cmd.exe:cparse.c:GetCheckStr
    fn get_check_str(&mut self, expected: &str) -> Result<(), ParseError> {
        self.get_token(GT_NORMAL);
        if !self.lex.tok_buf.eq_ignore_ascii_case(expected) {
            return Err(ParseError::unexpected(&self.lex.tok_buf));
        }
        Ok(())
    }

    // PORT-REF: cmd.exe:cparse.c:ParseStatement
    fn parse_statement(&mut self, ctx: StmtContext) -> Result<Option<Node>, ParseError> {
        self.stmt_stack.push(ctx);
        if ctx == StmtContext::Paren {
            self.pending_parens += 1;
        }

        self.lex.at_is_token = true;
        let kind = self.get_token(GT_LPOP);
        self.lex.at_is_token = false;

        if kind == TokenKind::Eos {
            self.stmt_stack.pop();
            if ctx == StmtContext::Paren {
                self.pending_parens -= 1;
            }
            return Ok(None);
        }

        let res = self.parse_s0();
        self.stmt_stack.pop();
        if ctx == StmtContext::Paren {
            self.pending_parens -= 1;
        }
        res
    }

    // PORT-REF: cmd.exe:cparse.c:ParseS0
    fn parse_s0(&mut self) -> Result<Option<Node>, ParseError> {
        let in_paren = self.stmt_stack.last().copied() == Some(StmtContext::Paren);

        // Batch label `:label`
        if self.lex.tok_kind == TokenKind::Text && self.lex.tok_buf.starts_with(':') {
            while self.lex.tok_kind != TokenKind::Eos && self.lex.tok_kind != TokenKind::Newline {
                self.get_token(GT_NORMAL);
            }
            if !in_paren {
                return Ok(None);
            }
            self.get_token(GT_NORMAL);
        }

        if !in_paren {
            if self.lex.tok_kind == TokenKind::Text && self.lex.tok_buf == ")" {
                while self.lex.tok_kind != TokenKind::Eos && self.lex.tok_kind != TokenKind::Newline {
                    self.get_token(GT_NORMAL);
                }
            }
            if self.lex.tok_kind == TokenKind::Newline || self.lex.tok_kind == TokenKind::Eos {
                return Ok(None);
            }
        }

        self.binary_operator("&", BinOp::ComSep, Self::parse_s0, Self::parse_s1)
    }

    // PORT-REF: cmd.exe:cparse.c:ParseS1
    fn parse_s1(&mut self) -> Result<Option<Node>, ParseError> {
        self.binary_operator("||", BinOp::Or, Self::parse_s1, Self::parse_s2)
    }

    // PORT-REF: cmd.exe:cparse.c:ParseS2
    fn parse_s2(&mut self) -> Result<Option<Node>, ParseError> {
        self.binary_operator("&&", BinOp::And, Self::parse_s2, Self::parse_s3)
    }

    // PORT-REF: cmd.exe:cparse.c:ParseS3
    fn parse_s3(&mut self) -> Result<Option<Node>, ParseError> {
        self.binary_operator("|", BinOp::Pipe, Self::parse_s3, Self::parse_s4)
    }

    // PORT-REF: cmd.exe:cparse.c:BinaryOperator
    fn binary_operator(
        &mut self,
        opstr: &str,
        op: BinOp,
        op_prod: fn(&mut Self) -> Result<Option<Node>, ParseError>,
        left_prod: fn(&mut Self) -> Result<Option<Node>, ParseError>,
    ) -> Result<Option<Node>, ParseError> {
        let Some(lhs) = left_prod(self)? else {
            return Ok(None);
        };

        if !self.lex.is_data() {
            return Ok(Some(lhs));
        }

        self.get_token(GT_NORMAL);
        let in_paren = self.stmt_stack.last().copied() == Some(StmtContext::Paren);
        let is_nl_sep = in_paren && opstr == "&" && self.lex.tok_kind == TokenKind::Newline;

        if self.lex.tok_buf == opstr || is_nl_sep {
            let mut is_lf = false;
            if is_nl_sep {
                loop {
                    self.get_token(GT_NORMAL);
                    if self.lex.tok_kind != TokenKind::Newline {
                        break;
                    }
                }
                self.lex.unget_token();
                if self.lex.tok_buf == ")" {
                    return Ok(Some(lhs));
                }
                is_lf = true;
            }

            self.lex.at_is_token = true;
            self.get_token(GT_LPOP);
            self.lex.at_is_token = false;

            let Some(rhs) = op_prod(self)? else {
                return Err(ParseError::syntax());
            };

            let node = match op {
                BinOp::ComSep => Node::ComSep {
                    lhs: Box::new(lhs),
                    rhs: Box::new(rhs),
                    is_lf,
                },
                BinOp::Or => Node::Or {
                    lhs: Box::new(lhs),
                    rhs: Box::new(rhs),
                },
                BinOp::And => Node::And {
                    lhs: Box::new(lhs),
                    rhs: Box::new(rhs),
                },
                BinOp::Pipe => Node::Pipe {
                    lhs: Box::new(lhs),
                    rhs: Box::new(rhs),
                },
            };
            Ok(Some(node))
        } else {
            self.lex.unget_token();
            Ok(Some(lhs))
        }
    }

    // PORT-REF: cmd.exe:cparse.c:ParseS4
    fn parse_s4(&mut self) -> Result<Option<Node>, ParseError> {
        let mut leading = Vec::new();
        if self.parse_redir(&mut leading)? {
            self.get_token(GT_LPOP);
        }

        let Some(mut node) = self.parse_s5()? else {
            return Ok(None);
        };

        if !leading.is_empty() {
            if matches!(node, Node::For { .. } | Node::If { .. }) {
                return Err(ParseError::syntax());
            }
            if let Some(rio) = node.redirs_mut() {
                let mut combined = leading;
                combined.append(rio);
                *rio = combined;
            }
        }

        if self.lex.is_data() {
            self.get_token(GT_NORMAL);
            let mut trailing = Vec::new();
            if self.parse_redir(&mut trailing)? {
                if let Some(rio) = node.redirs_mut() {
                    rio.append(&mut trailing);
                }
            } else {
                self.lex.unget_token();
            }
        }

        // Deduplicate redirections for the same handle, keeping the later one (cparse.c:ParseS4).
        if let Some(rio) = node.redirs_mut() {
            let mut deduped: Vec<RedirElem> = Vec::with_capacity(rio.len());
            for elem in rio.drain(..) {
                deduped.retain(|existing| existing.handle != elem.handle);
                deduped.push(elem);
            }
            *rio = deduped;
        }

        Ok(Some(node))
    }

    // PORT-REF: cmd.exe:cparse.c:ParseS5
    fn parse_s5(&mut self) -> Result<Option<Node>, ParseError> {
        if self.lex.tok_kind == TokenKind::Text {
            if self.lex.tok_buf.eq_ignore_ascii_case("FOR")
                || self.lex.tok_buf.eq_ignore_ascii_case("FOR/?")
            {
                return self.parse_for().map(Some);
            }
            if self.lex.tok_buf.eq_ignore_ascii_case("IF")
                || self.lex.tok_buf.eq_ignore_ascii_case("IF/?")
            {
                return self.parse_if().map(Some);
            }
            if self.lex.tok_buf.eq_ignore_ascii_case("REM")
                || self.lex.tok_buf.eq_ignore_ascii_case("REM/?")
            {
                return self.parse_rem().map(Some);
            }
            return self.parse_cmd().map(Some);
        }

        if self.lex.tok_buf == "(" {
            loop {
                self.get_token(GT_NORMAL | GT_RPOP);
                if self.lex.tok_kind != TokenKind::Newline {
                    break;
                }
            }
            self.lex.unget_token();
            let Some(inner) = self.parse_statement(StmtContext::Paren)? else {
                return Err(ParseError::syntax());
            };
            if self.get_token(GT_RPOP) != TokenKind::Op(')') {
                return Err(ParseError::unexpected(&self.lex.tok_buf));
            }
            return Ok(Some(Node::Paren {
                inner: Box::new(inner),
                rio: Vec::new(),
            }));
        }

        if self.lex.tok_buf == "@" {
            let Some(inner) = self.parse_statement(StmtContext::Top)? else {
                return Ok(None);
            };
            return Ok(Some(Node::Silent {
                inner: Box::new(inner),
                rio: Vec::new(),
            }));
        }

        Err(ParseError::unexpected(&self.lex.tok_buf))
    }

    // PORT-REF: cmd.exe:cparse.c:ParseCmd
    fn parse_cmd(&mut self) -> Result<Node, ParseError> {
        let cmdline = self.lex.tok_buf.clone();
        let mut argptr = String::new();
        let mut rio = Vec::new();

        while self.lex.is_data() {
            if self.get_token(GT_ARGSTR) == TokenKind::Text {
                argptr.push_str(&self.lex.tok_buf);
            } else if self.parse_redir(&mut rio)? {
                // Redirection appended to `rio`.
            } else {
                self.lex.unget_token();
                break;
            }
        }

        Ok(Node::Cmd {
            cmdline,
            argptr,
            rio,
        })
    }

    // PORT-REF: cmd.exe:cparse.c:ParseRem
    fn parse_rem(&mut self) -> Result<Node, ParseError> {
        let is_help = self.lex.tok_buf.eq_ignore_ascii_case("REM/?");
        if is_help {
            return Ok(Node::Help {
                topic: "REM".to_string(),
            });
        }

        self.get_token(GT_NORMAL);
        if self.lex.tok_buf == "/?" {
            return Ok(Node::Help {
                topic: "REM".to_string(),
            });
        }
        self.lex.unget_token();

        let mut argptr = String::new();
        if self.lex.is_data() {
            if self.get_token(GT_REM) == TokenKind::Text {
                argptr = self.lex.tok_buf.clone();
            } else {
                self.lex.unget_token();
            }
        }
        Ok(Node::Rem { argptr })
    }

    // PORT-REF: cmd.exe:cparse.c:ParseIf
    fn parse_if(&mut self) -> Result<Node, ParseError> {
        if self.lex.tok_buf.eq_ignore_ascii_case("IF/?") {
            return Ok(Node::Help {
                topic: "IF".to_string(),
            });
        }

        self.get_token(GT_NORMAL);
        if self.lex.tok_buf == "/?" {
            return Ok(Node::Help {
                topic: "IF".to_string(),
            });
        }

        let ignore_case = if self.extensions && self.lex.tok_buf.eq_ignore_ascii_case("/I") {
            true
        } else {
            self.lex.unget_token();
            false
        };

        let mut cond = self.parse_cond(false)?;
        if ignore_case {
            apply_ignore_case(&mut cond);
        }

        let Some(ifbody) = self.parse_statement(StmtContext::If)? else {
            return Err(ParseError::syntax());
        };

        let mut elsebody = None;
        if self.lex.is_data() {
            self.get_token(GT_NORMAL);
            if self.lex.tok_buf.eq_ignore_ascii_case("ELSE") {
                let Some(eb) = self.parse_statement(StmtContext::If)? else {
                    return Err(ParseError::syntax());
                };
                elsebody = Some(Box::new(eb));
            } else {
                self.lex.unget_token();
            }
        }

        Ok(Node::If {
            cond,
            ifbody: Box::new(ifbody),
            elsebody,
        })
    }

    // PORT-REF: cmd.exe:cparse.c:ParseCond
    fn parse_cond(&mut self, no_nots: bool) -> Result<IfCond, ParseError> {
        if self.get_token(GT_NORMAL) != TokenKind::Text {
            return Err(ParseError::unexpected(&self.lex.tok_buf));
        }

        let tok = self.lex.tok_buf.clone();
        if tok.eq_ignore_ascii_case("ERRORLEVEL") {
            let arg = self.get_text_token(GT_NORMAL)?;
            return Ok(IfCond::ErrorLevel(arg));
        }
        if tok.eq_ignore_ascii_case("EXIST") {
            let arg = self.get_text_token(GT_NORMAL)?;
            return Ok(IfCond::Exist(arg));
        }
        if self.extensions && tok.eq_ignore_ascii_case("CMDEXTVERSION") {
            let arg = self.get_text_token(GT_NORMAL)?;
            return Ok(IfCond::CmdExtVersion(arg));
        }
        if self.extensions && tok.eq_ignore_ascii_case("DEFINED") {
            let arg = self.get_text_token(GT_NORMAL)?;
            return Ok(IfCond::Defined(arg));
        }
        if tok.eq_ignore_ascii_case("NOT") {
            if no_nots {
                return Err(ParseError::unexpected(&tok));
            }
            let inner = self.parse_cond(true)?;
            return Ok(IfCond::Not(Box::new(inner)));
        }

        self.lex.unget_token();
        self.parse_arg_eq_arg()
    }

    // PORT-REF: cmd.exe:cparse.c:ParseArgEqArg
    fn parse_arg_eq_arg(&mut self) -> Result<IfCond, ParseError> {
        let lhs = self.get_text_token(GT_NORMAL)?;
        if self.get_token(GT_EQOK) != TokenKind::Text {
            return Err(ParseError::unexpected(&self.lex.tok_buf));
        }

        let op_tok = self.lex.tok_buf.clone();
        if op_tok == "==" {
            let rhs = self.get_text_token(GT_NORMAL)?;
            return Ok(IfCond::StrCmp {
                lhs,
                rhs,
                ignore_case: false,
            });
        }
        if let Some(rest) = op_tok.strip_prefix("==") {
            if !rest.is_empty() {
                return Ok(IfCond::StrCmp {
                    lhs,
                    rhs: rest.to_string(),
                    ignore_case: false,
                });
            }
        }

        if self.extensions {
            let cmp_op = if op_tok.eq_ignore_ascii_case("EQU") {
                CmpOp::Equ
            } else if op_tok.eq_ignore_ascii_case("NEQ") {
                CmpOp::Neq
            } else if op_tok.eq_ignore_ascii_case("LSS") {
                CmpOp::Lss
            } else if op_tok.eq_ignore_ascii_case("LEQ") {
                CmpOp::Leq
            } else if op_tok.eq_ignore_ascii_case("GTR") {
                CmpOp::Gtr
            } else if op_tok.eq_ignore_ascii_case("GEQ") {
                CmpOp::Geq
            } else {
                return Err(ParseError::unexpected(&op_tok));
            };
            let rhs = self.get_text_token(GT_NORMAL)?;
            return Ok(IfCond::GenCmp {
                lhs,
                rhs,
                op: cmp_op,
                ignore_case: false,
            });
        }

        Err(ParseError::unexpected(&op_tok))
    }

    // PORT-REF: cmd.exe:cparse.c:ParseFor
    fn parse_for(&mut self) -> Result<Node, ParseError> {
        if self.lex.tok_buf.eq_ignore_ascii_case("FOR/?") {
            return Ok(Node::Help {
                topic: "FOR".to_string(),
            });
        }

        self.get_token(GT_NORMAL);
        if self.lex.tok_buf == "/?" {
            return Ok(Node::Help {
                topic: "FOR".to_string(),
            });
        }

        let mut flags = 0u32;
        let mut opts: Option<String> = None;

        if self.extensions {
            loop {
                if self.lex.tok_buf.eq_ignore_ascii_case("/L") {
                    flags |= FOR_LOOP;
                    self.get_token(GT_NORMAL);
                } else if self.lex.tok_buf.eq_ignore_ascii_case("/D") {
                    flags |= FOR_MATCH_DIRONLY;
                    self.get_token(GT_NORMAL);
                } else if self.lex.tok_buf.eq_ignore_ascii_case("/F") {
                    flags |= FOR_MATCH_PARSE;
                    self.get_token(GT_NORMAL);
                    if !self.lex.tok_buf.starts_with('%') && !self.lex.tok_buf.starts_with('/') {
                        if opts.is_some() {
                            return Err(ParseError::unexpected(&self.lex.tok_buf));
                        }
                        opts = Some(self.lex.tok_buf.clone());
                        self.get_token(GT_NORMAL);
                    }
                } else if self.lex.tok_buf.eq_ignore_ascii_case("/R") {
                    flags |= FOR_MATCH_RECURSE;
                    self.get_token(GT_NORMAL);
                    if !self.lex.tok_buf.starts_with('%') && !self.lex.tok_buf.starts_with('/') {
                        if opts.is_some() {
                            return Err(ParseError::unexpected(&self.lex.tok_buf));
                        }
                        opts = Some(self.lex.tok_buf.clone());
                        self.get_token(GT_NORMAL);
                    }
                } else {
                    break;
                }
            }

            let valid = flags == 0
                || flags == FOR_LOOP
                || flags == FOR_MATCH_DIRONLY
                || flags == (FOR_MATCH_DIRONLY | FOR_MATCH_RECURSE)
                || flags == FOR_MATCH_PARSE
                || flags == FOR_MATCH_RECURSE;
            if !valid {
                return Err(ParseError::syntax());
            }
        }

        let var_chars: Vec<char> = self.lex.tok_buf.chars().collect();
        if var_chars.len() != 2 || var_chars[0] != '%' || var_chars[1].is_whitespace() {
            return Err(ParseError::unexpected(&self.lex.tok_buf));
        }
        let var = var_chars[1];

        self.get_check_str("IN")?;
        let arglist = self.build_arg_list()?;
        self.get_check_str("DO")?;

        let Some(body) = self.parse_statement(StmtContext::For)? else {
            return Err(ParseError::syntax());
        };

        Ok(Node::For {
            var,
            flags,
            opts,
            arglist,
            body: Box::new(body),
        })
    }

    // PORT-REF: cmd.exe:cparse.c:BuildArgList
    fn build_arg_list(&mut self) -> Result<String, ParseError> {
        if self.get_token(GT_LPOP) != TokenKind::Op('(') {
            return Err(ParseError::unexpected(&self.lex.tok_buf));
        }

        let mut args = String::new();
        loop {
            match self.get_token(GT_RPOP) {
                TokenKind::Text => {
                    if !args.is_empty() {
                        args.push(' ');
                    }
                    args.push_str(&self.lex.tok_buf);
                }
                TokenKind::Newline => continue,
                TokenKind::Op(')') => return Ok(args),
                _ => return Err(ParseError::unexpected(&self.lex.tok_buf)),
            }
        }
    }

    // PORT-REF: cmd.exe:cparse.c:ParseRedir
    fn parse_redir(&mut self, out: &mut Vec<RedirElem>) -> Result<bool, ParseError> {
        let mut did = 0usize;
        let mut getcnt = 0usize;

        loop {
            let chars: Vec<char> = self.lex.tok_buf.chars().collect();
            if chars.is_empty() {
                break;
            }
            let (handle, idx) = if chars[0].is_ascii_digit() {
                if matches!(chars.get(1).copied(), Some('<' | '>')) {
                    ((chars[0] as u8) - b'0', 1)
                } else {
                    break;
                }
            } else if matches!(chars[0], '<' | '>') {
                let h = if chars[0] == '>' {
                    STDOUT_HANDLE
                } else {
                    STDIN_HANDLE
                };
                (h, 0)
            } else {
                break;
            };

            did += 1;
            let rdop = chars[idx];
            let mut pos = idx;
            let op = if chars.get(pos + 1).copied() == Some(rdop) {
                if rdop == '<' {
                    return Err(ParseError::unexpected(&self.lex.tok_buf));
                }
                pos += 1;
                RedirOp::Append
            } else if rdop == '>' {
                RedirOp::Output
            } else {
                RedirOp::Input
            };
            pos += 1;

            let target = if chars.get(pos).copied() == Some('&') {
                if chars.len() == pos + 2 && chars[pos + 1].is_ascii_digit() {
                    format!("&{}", chars[pos + 1])
                } else {
                    return Err(ParseError::unexpected(&self.lex.tok_buf));
                }
            } else {
                self.get_text_token(GT_NORMAL)?
            };

            out.push(RedirElem { handle, op, target });

            if self.lex.is_data() {
                self.get_token(GT_NORMAL);
                getcnt += 1;
            } else {
                break;
            }
        }

        if did > 0 {
            if getcnt == did {
                self.lex.unget_token();
            }
            Ok(true)
        } else {
            Ok(false)
        }
    }
}

#[derive(Debug, Clone, Copy)]
enum BinOp {
    ComSep,
    Or,
    And,
    Pipe,
}

fn apply_ignore_case(cond: &mut IfCond) {
    match cond {
        IfCond::Not(inner) => apply_ignore_case(inner),
        IfCond::StrCmp { ignore_case, .. } | IfCond::GenCmp { ignore_case, .. } => {
            *ignore_case = true;
        }
        _ => {}
    }
}

/// Strip matching surrounding quotes (matching `ctools1.c:StripQuotes`).
// PORT-REF: cmd.exe:ctools1.c:StripQuotes
pub fn strip_quotes(s: &str) -> String {
    s.chars().filter(|&c| c != '"').collect()
}
