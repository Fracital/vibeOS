//! POSIX / GNU Bash 5.2 lexer.
//!
//! Produces a stream of tokens preserving quoting boundaries, parameter
//! expansions, arithmetic expansions, command substitutions, redirections,
//! and heredoc bodies.

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VarOp {
    /// `:-` / `-`
    UseDefault,
    /// `:=` / `=`
    AssignDefault,
    /// `:+` / `+`
    UseAlternate,
    /// `:?` / `?`
    ErrorIfUnset,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReplaceMode {
    First,
    All,
    Prefix,
    Suffix,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VarExpansion {
    Simple(String),
    Length(String),
    Default {
        name: String,
        op: VarOp,
        colon: bool,
        word: Word,
    },
    Strip {
        name: String,
        suffix: bool,
        longest: bool,
        pattern: Word,
    },
    Replace {
        name: String,
        mode: ReplaceMode,
        pattern: Word,
        replacement: Word,
    },
    Slice {
        name: String,
        offset: String,
        length: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WordPart {
    /// Quoted literal text (from `'...'`, `$'...'`, `\x`, or literal segments inside `"..."`).
    Literal(String),
    /// Unquoted literal text (eligible for tilde expansion and pathname globbing).
    Unquoted(String),
    /// Double-quoted group `"..."` (expands inner parts without word splitting or globbing).
    DoubleQuoted(Vec<WordPart>),
    /// Variable or parameter expansion (`$VAR`, `${VAR...}`).
    Var(VarExpansion),
    /// Arithmetic expansion `$(( ... ))`.
    Arith(String),
    /// Command substitution `$( ... )` or `` `...` ``.
    CmdSubst(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Word {
    pub parts: Vec<WordPart>,
}

impl Word {
    pub fn new(parts: Vec<WordPart>) -> Self {
        Self { parts }
    }

    pub fn from_unquoted(s: impl Into<String>) -> Self {
        Self {
            parts: vec![WordPart::Unquoted(s.into())],
        }
    }

    pub fn from_literal(s: impl Into<String>) -> Self {
        Self {
            parts: vec![WordPart::Literal(s.into())],
        }
    }

    /// Returns the plain text only if the word is completely unquoted and has no expansions.
    pub fn as_unquoted_literal(&self) -> Option<&str> {
        if self.parts.len() == 1 {
            if let WordPart::Unquoted(s) = &self.parts[0] {
                return Some(s.as_str());
            }
        }
        None
    }

    /// Returns true if any part of this word was quoted (`'...'`, `"..."`, `\x`).
    pub fn has_quotes(&self) -> bool {
        self.parts
            .iter()
            .any(|p| matches!(p, WordPart::Literal(_) | WordPart::DoubleQuoted(_)))
    }

    /// Extracts raw literal text (used for heredoc delimiters and simple identifiers).
    pub fn raw_text(&self) -> String {
        let mut out = String::new();
        for p in &self.parts {
            match p {
                WordPart::Literal(s) | WordPart::Unquoted(s) => out.push_str(s),
                WordPart::DoubleQuoted(inner) => {
                    out.push_str(&Word::new(inner.clone()).raw_text());
                }
                WordPart::Var(VarExpansion::Simple(n)) => {
                    out.push('$');
                    out.push_str(n);
                }
                _ => {}
            }
        }
        out
    }

    /// Splits `NAME=VALUE` if the prefix before `=` is a valid unquoted shell identifier.
    pub fn split_assignment(&self) -> Option<(String, Word)> {
        let first = self.parts.first()?;
        let WordPart::Unquoted(s) = first else {
            return None;
        };
        let eq = s.find('=')?;
        let name = &s[..eq];
        if !is_valid_ident(name) {
            return None;
        }
        let mut val_parts = Vec::new();
        let rest = &s[eq + 1..];
        if !rest.is_empty() {
            val_parts.push(WordPart::Unquoted(rest.to_string()));
        }
        val_parts.extend_from_slice(&self.parts[1..]);
        Some((name.to_string(), Word::new(val_parts)))
    }
}

pub fn is_valid_ident(s: &str) -> bool {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == '_') {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RedirOp {
    Out { fd: i32, append: bool },
    OutBoth { append: bool },
    In { fd: i32 },
    DupOut { fd: i32, target_fd: i32 },
    DupIn { fd: i32, target_fd: i32 },
    HereString,
    HereDoc {
        body: String,
        expand: bool,
        strip_tabs: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Token {
    Word(Word),
    Pipe,
    OrIf,
    Amp,
    AndIf,
    Semi,
    DoubleSemi,
    LParen,
    RParen,
    Newline,
    Redir(RedirOp),
    Eof,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LexError {
    pub message: String,
}

impl LexError {
    fn new(msg: impl Into<String>) -> Self {
        Self {
            message: msg.into(),
        }
    }
}

struct PendingHereDoc {
    token_idx: usize,
    delim: String,
    expand: bool,
    strip_tabs: bool,
}

struct Lexer<'a> {
    src: &'a [u8],
    pos: usize,
}

impl<'a> Lexer<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            src: input.as_bytes(),
            pos: 0,
        }
    }

    fn peek(&self) -> Option<u8> {
        self.src.get(self.pos).copied()
    }

    fn peek_at(&self, offset: usize) -> Option<u8> {
        self.src.get(self.pos + offset).copied()
    }

    fn bump(&mut self) -> Option<u8> {
        let b = self.peek()?;
        self.pos += 1;
        Some(b)
    }

    fn starts_with(&self, s: &[u8]) -> bool {
        self.src[self.pos..].starts_with(s)
    }

    fn skip_hws(&mut self) {
        while let Some(b) = self.peek() {
            if b == b' ' || b == b'\t' || b == b'\r' {
                self.pos += 1;
            } else if b == b'\\' && self.peek_at(1) == Some(b'\n') {
                self.pos += 2;
            } else {
                break;
            }
        }
    }

    fn lex_all(&mut self) -> Result<Vec<Token>, LexError> {
        let mut tokens = Vec::new();
        let mut pending_heredocs: Vec<PendingHereDoc> = Vec::new();

        loop {
            self.skip_hws();
            let Some(b) = self.peek() else {
                if !pending_heredocs.is_empty() {
                    self.consume_heredocs(&mut tokens, &mut pending_heredocs);
                }
                tokens.push(Token::Eof);
                break;
            };

            if b == b'#' {
                while let Some(c) = self.peek() {
                    if c == b'\n' {
                        break;
                    }
                    self.pos += 1;
                }
                continue;
            }

            if b == b'\n' {
                self.pos += 1;
                tokens.push(Token::Newline);
                if !pending_heredocs.is_empty() {
                    self.consume_heredocs(&mut tokens, &mut pending_heredocs);
                }
                continue;
            }

            if let Some(tok) = self.try_lex_operator(&mut tokens, &mut pending_heredocs)? {
                tokens.push(tok);
                continue;
            }

            let word = self.lex_word(None)?;
            tokens.push(Token::Word(word));
        }

        Ok(tokens)
    }

    fn consume_heredocs(
        &mut self,
        tokens: &mut [Token],
        pending: &mut Vec<PendingHereDoc>,
    ) {
        let items = std::mem::take(pending);
        for hd in items {
            let mut body = String::new();
            while self.pos < self.src.len() {
                let line_start = self.pos;
                while self.pos < self.src.len() && self.src[self.pos] != b'\n' {
                    self.pos += 1;
                }
                let line_end = self.pos;
                let has_nl = self.pos < self.src.len() && self.src[self.pos] == b'\n';
                if has_nl {
                    self.pos += 1;
                }
                let mut line = String::from_utf8_lossy(&self.src[line_start..line_end]).into_owned();
                if line.ends_with('\r') {
                    line.pop();
                }
                let check = if hd.strip_tabs {
                    line.trim_start_matches('\t')
                } else {
                    line.as_str()
                };
                if check == hd.delim {
                    break;
                }
                if hd.strip_tabs {
                    body.push_str(check);
                } else {
                    body.push_str(&line);
                }
                if has_nl {
                    body.push('\n');
                }
            }
            tokens[hd.token_idx] = Token::Redir(RedirOp::HereDoc {
                body,
                expand: hd.expand,
                strip_tabs: hd.strip_tabs,
            });
        }
    }

    fn try_lex_operator(
        &mut self,
        tokens: &[Token],
        pending_heredocs: &mut Vec<PendingHereDoc>,
    ) -> Result<Option<Token>, LexError> {
        let b = self.peek().unwrap();

        // Check for fd-prefixed redirection like `2>`, `2>>`, `2>&1`, `0<`.
        if b.is_ascii_digit() {
            let mut i = 0;
            while let Some(c) = self.peek_at(i) {
                if c.is_ascii_digit() {
                    i += 1;
                } else {
                    break;
                }
            }
            if matches!(self.peek_at(i), Some(b'>') | Some(b'<')) {
                let fd_str = std::str::from_utf8(&self.src[self.pos..self.pos + i]).unwrap_or("1");
                if let Ok(fd) = fd_str.parse::<i32>() {
                    self.pos += i;
                    return self.lex_redir_after_fd(Some(fd), tokens.len(), pending_heredocs).map(Some);
                }
            }
        }

        match b {
            b'|' => {
                self.pos += 1;
                if self.peek() == Some(b'|') {
                    self.pos += 1;
                    Ok(Some(Token::OrIf))
                } else {
                    Ok(Some(Token::Pipe))
                }
            }
            b'&' => {
                if self.starts_with(b"&&") {
                    self.pos += 2;
                    Ok(Some(Token::AndIf))
                } else if self.starts_with(b"&>>") {
                    self.pos += 3;
                    Ok(Some(Token::Redir(RedirOp::OutBoth { append: true })))
                } else if self.starts_with(b"&>") {
                    self.pos += 2;
                    Ok(Some(Token::Redir(RedirOp::OutBoth { append: false })))
                } else {
                    self.pos += 1;
                    Ok(Some(Token::Amp))
                }
            }
            b';' => {
                self.pos += 1;
                if self.peek() == Some(b';') {
                    self.pos += 1;
                    Ok(Some(Token::DoubleSemi))
                } else {
                    Ok(Some(Token::Semi))
                }
            }
            b'(' => {
                self.pos += 1;
                Ok(Some(Token::LParen))
            }
            b')' => {
                self.pos += 1;
                Ok(Some(Token::RParen))
            }
            b'>' | b'<' => self
                .lex_redir_after_fd(None, tokens.len(), pending_heredocs)
                .map(Some),
            _ => Ok(None),
        }
    }

    fn lex_redir_after_fd(
        &mut self,
        explicit_fd: Option<i32>,
        token_idx: usize,
        pending_heredocs: &mut Vec<PendingHereDoc>,
    ) -> Result<Token, LexError> {
        if self.starts_with(b"<<<") {
            self.pos += 3;
            return Ok(Token::Redir(RedirOp::HereString));
        }
        if self.starts_with(b"<<-") || self.starts_with(b"<<") {
            let strip_tabs = self.starts_with(b"<<-");
            self.pos += if strip_tabs { 3 } else { 2 };
            self.skip_hws();
            let delim_word = self.lex_word(None)?;
            let delim = delim_word.raw_text();
            if delim.is_empty() {
                return Err(LexError::new("syntax error near unexpected token `newline'"));
            }
            let expand = !delim_word.has_quotes();
            pending_heredocs.push(PendingHereDoc {
                token_idx,
                delim,
                expand,
                strip_tabs,
            });
            return Ok(Token::Redir(RedirOp::HereDoc {
                body: String::new(),
                expand,
                strip_tabs,
            }));
        }
        if self.starts_with(b">&") {
            let fd = explicit_fd.unwrap_or(1);
            self.pos += 2;
            let target_fd = self.read_fd_number()?;
            return Ok(Token::Redir(RedirOp::DupOut { fd, target_fd }));
        }
        if self.starts_with(b"<&") {
            let fd = explicit_fd.unwrap_or(0);
            self.pos += 2;
            let target_fd = self.read_fd_number()?;
            return Ok(Token::Redir(RedirOp::DupIn { fd, target_fd }));
        }
        if self.starts_with(b">>") {
            let fd = explicit_fd.unwrap_or(1);
            self.pos += 2;
            return Ok(Token::Redir(RedirOp::Out { fd, append: true }));
        }
        if self.starts_with(b">") {
            let fd = explicit_fd.unwrap_or(1);
            self.pos += 1;
            // `>|` noclobber override behaves like `>`
            if self.peek() == Some(b'|') {
                self.pos += 1;
            }
            return Ok(Token::Redir(RedirOp::Out { fd, append: false }));
        }
        if self.starts_with(b"<") {
            let fd = explicit_fd.unwrap_or(0);
            self.pos += 1;
            return Ok(Token::Redir(RedirOp::In { fd }));
        }
        Err(LexError::new("unexpected redirection operator"))
    }

    fn read_fd_number(&mut self) -> Result<i32, LexError> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
            return Ok(-1);
        }
        while let Some(c) = self.peek() {
            if c.is_ascii_digit() {
                self.pos += 1;
            } else {
                break;
            }
        }
        let s = std::str::from_utf8(&self.src[start..self.pos]).unwrap_or("");
        s.parse::<i32>()
            .map_err(|_| LexError::new(format!("ambiguous redirect: {}", s)))
    }

    fn lex_word(&mut self, stop_at: Option<&[u8]>) -> Result<Word, LexError> {
        let mut parts = Vec::new();
        let mut cur_unquoted = String::new();

        let flush_unquoted = |cur: &mut String, parts: &mut Vec<WordPart>| {
            if !cur.is_empty() {
                parts.push(WordPart::Unquoted(std::mem::take(cur)));
            }
        };

        while let Some(b) = self.peek() {
            if let Some(stops) = stop_at {
                if stops.contains(&b) {
                    break;
                }
            } else if matches!(
                b,
                b' ' | b'\t' | b'\r' | b'\n' | b'|' | b'&' | b';' | b'(' | b')' | b'<' | b'>'
            ) {
                break;
            }

            match b {
                b'\'' => {
                    flush_unquoted(&mut cur_unquoted, &mut parts);
                    let s = self.lex_single_quoted()?;
                    parts.push(WordPart::Literal(s));
                }
                b'"' => {
                    flush_unquoted(&mut cur_unquoted, &mut parts);
                    let dq = self.lex_double_quoted()?;
                    parts.push(WordPart::DoubleQuoted(dq));
                }
                b'\\' => {
                    self.pos += 1;
                    match self.bump() {
                        Some(b'\n') => {}
                        Some(c) => {
                            flush_unquoted(&mut cur_unquoted, &mut parts);
                            parts.push(WordPart::Literal((c as char).to_string()));
                        }
                        None => {
                            flush_unquoted(&mut cur_unquoted, &mut parts);
                            parts.push(WordPart::Literal("\\".to_string()));
                        }
                    }
                }
                b'$' => {
                    if self.peek_at(1) == Some(b'\'') {
                        flush_unquoted(&mut cur_unquoted, &mut parts);
                        let s = self.lex_ansi_c_quoted()?;
                        parts.push(WordPart::Literal(s));
                    } else {
                        flush_unquoted(&mut cur_unquoted, &mut parts);
                        let part = self.lex_dollar()?;
                        parts.push(part);
                    }
                }
                b'`' => {
                    flush_unquoted(&mut cur_unquoted, &mut parts);
                    let cmd = self.lex_backtick(false)?;
                    parts.push(WordPart::CmdSubst(cmd));
                }
                _ => {
                    let ch = self.next_char();
                    cur_unquoted.push(ch);
                }
            }
        }

        flush_unquoted(&mut cur_unquoted, &mut parts);
        Ok(Word::new(parts))
    }

    fn next_char(&mut self) -> char {
        let s = std::str::from_utf8(&self.src[self.pos..]).unwrap_or("");
        if let Some(ch) = s.chars().next() {
            self.pos += ch.len_utf8();
            ch
        } else {
            let b = self.src[self.pos];
            self.pos += 1;
            b as char
        }
    }

    fn lex_single_quoted(&mut self) -> Result<String, LexError> {
        self.pos += 1; // skip opening '
        let start = self.pos;
        while let Some(b) = self.peek() {
            if b == b'\'' {
                let s = String::from_utf8_lossy(&self.src[start..self.pos]).into_owned();
                self.pos += 1;
                return Ok(s);
            }
            self.pos += 1;
        }
        Err(LexError::new("unexpected EOF while looking for matching `''"))
    }

    fn lex_ansi_c_quoted(&mut self) -> Result<String, LexError> {
        self.pos += 2; // skip $'
        let mut out = String::new();
        while let Some(b) = self.peek() {
            if b == b'\'' {
                self.pos += 1;
                return Ok(out);
            }
            if b == b'\\' {
                self.pos += 1;
                let Some(esc) = self.bump() else {
                    return Err(LexError::new("unexpected EOF in ANSI-C quote"));
                };
                match esc {
                    b'n' => out.push('\n'),
                    b't' => out.push('\t'),
                    b'r' => out.push('\r'),
                    b'\\' => out.push('\\'),
                    b'\'' => out.push('\''),
                    b'"' => out.push('"'),
                    b'a' => out.push('\x07'),
                    b'b' => out.push('\x08'),
                    b'e' | b'E' => out.push('\x1b'),
                    b'f' => out.push('\x0c'),
                    b'v' => out.push('\x0b'),
                    b'x' => {
                        let mut val = 0u32;
                        let mut count = 0;
                        while count < 2 {
                            if let Some(d) = self.peek().and_then(|c| (c as char).to_digit(16)) {
                                val = val * 16 + d;
                                self.pos += 1;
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
                    b'u' | b'U' => {
                        let max_digits = if esc == b'u' { 4 } else { 8 };
                        let mut val = 0u32;
                        let mut count = 0;
                        while count < max_digits {
                            if let Some(d) = self.peek().and_then(|c| (c as char).to_digit(16)) {
                                val = val * 16 + d;
                                self.pos += 1;
                                count += 1;
                            } else {
                                break;
                            }
                        }
                        if count > 0 {
                            out.push(char::from_u32(val).unwrap_or('\u{FFFD}'));
                        }
                    }
                    b'0'..=b'7' => {
                        let mut val = (esc - b'0') as u32;
                        let mut count = 1;
                        while count < 3 {
                            if let Some(c) = self.peek() {
                                if (b'0'..=b'7').contains(&c) {
                                    val = val * 8 + (c - b'0') as u32;
                                    self.pos += 1;
                                    count += 1;
                                    continue;
                                }
                            }
                            break;
                        }
                        out.push((val & 0xff) as u8 as char);
                    }
                    other => {
                        out.push('\\');
                        out.push(other as char);
                    }
                }
            } else {
                out.push(self.next_char());
            }
        }
        Err(LexError::new("unexpected EOF while looking for matching `''"))
    }

    fn lex_double_quoted(&mut self) -> Result<Vec<WordPart>, LexError> {
        self.pos += 1; // skip opening "
        let mut parts = Vec::new();
        let mut cur = String::new();

        let flush = |cur: &mut String, parts: &mut Vec<WordPart>| {
            if !cur.is_empty() {
                parts.push(WordPart::Literal(std::mem::take(cur)));
            }
        };

        while let Some(b) = self.peek() {
            match b {
                b'"' => {
                    self.pos += 1;
                    flush(&mut cur, &mut parts);
                    return Ok(parts);
                }
                b'\\' => {
                    self.pos += 1;
                    match self.peek() {
                        Some(b'\n') => {
                            self.pos += 1;
                        }
                        Some(c @ (b'$' | b'`' | b'"' | b'\\')) => {
                            self.pos += 1;
                            cur.push(c as char);
                        }
                        Some(_) => {
                            cur.push('\\');
                            cur.push(self.next_char());
                        }
                        None => {
                            return Err(LexError::new(
                                "unexpected EOF while looking for matching `\"'",
                            ));
                        }
                    }
                }
                b'$' => {
                    flush(&mut cur, &mut parts);
                    let part = self.lex_dollar()?;
                    parts.push(part);
                }
                b'`' => {
                    flush(&mut cur, &mut parts);
                    let cmd = self.lex_backtick(true)?;
                    parts.push(WordPart::CmdSubst(cmd));
                }
                _ => {
                    cur.push(self.next_char());
                }
            }
        }
        Err(LexError::new("unexpected EOF while looking for matching `\"'"))
    }

    fn lex_dollar(&mut self) -> Result<WordPart, LexError> {
        self.pos += 1; // skip $
        let Some(b) = self.peek() else {
            return Ok(WordPart::Literal("$".to_string()));
        };

        if self.starts_with(b"((") {
            self.pos += 2;
            let expr = self.scan_arith_inner()?;
            return Ok(WordPart::Arith(expr));
        }
        if b == b'(' {
            self.pos += 1;
            let cmd = self.scan_cmd_subst_inner()?;
            return Ok(WordPart::CmdSubst(cmd));
        }
        if b == b'{' {
            self.pos += 1;
            let exp = self.lex_braced_var()?;
            return Ok(WordPart::Var(exp));
        }
        if matches!(b, b'?' | b'$' | b'#' | b'@' | b'*' | b'!' | b'-') || b.is_ascii_digit() {
            self.pos += 1;
            return Ok(WordPart::Var(VarExpansion::Simple((b as char).to_string())));
        }
        if b.is_ascii_alphabetic() || b == b'_' {
            let start = self.pos;
            while let Some(c) = self.peek() {
                if c.is_ascii_alphanumeric() || c == b'_' {
                    self.pos += 1;
                } else {
                    break;
                }
            }
            let name = std::str::from_utf8(&self.src[start..self.pos])
                .unwrap_or("")
                .to_string();
            return Ok(WordPart::Var(VarExpansion::Simple(name)));
        }

        Ok(WordPart::Literal("$".to_string()))
    }

    fn scan_arith_inner(&mut self) -> Result<String, LexError> {
        let start = self.pos;
        let mut depth = 0usize;
        while let Some(b) = self.peek() {
            if b == b'(' {
                depth += 1;
                self.pos += 1;
            } else if b == b')' {
                if depth == 0 && self.peek_at(1) == Some(b')') {
                    let s = String::from_utf8_lossy(&self.src[start..self.pos]).into_owned();
                    self.pos += 2;
                    return Ok(s);
                }
                if depth > 0 {
                    depth -= 1;
                }
                self.pos += 1;
            } else if b == b'\'' {
                let _ = self.lex_single_quoted()?;
            } else if b == b'"' {
                self.pos += 1;
                while let Some(c) = self.peek() {
                    if c == b'\\' {
                        self.pos += 2.min(self.src.len() - self.pos);
                    } else if c == b'"' {
                        self.pos += 1;
                        break;
                    } else {
                        self.pos += 1;
                    }
                }
            } else {
                self.pos += 1;
            }
        }
        Err(LexError::new("unexpected EOF while looking for matching `))'"))
    }

    fn scan_cmd_subst_inner(&mut self) -> Result<String, LexError> {
        let start = self.pos;
        let mut depth = 1usize;
        while let Some(b) = self.peek() {
            match b {
                b'\'' => {
                    let _ = self.lex_single_quoted()?;
                }
                b'"' => {
                    self.pos += 1;
                    while let Some(c) = self.peek() {
                        if c == b'\\' {
                            self.pos += 2.min(self.src.len() - self.pos);
                        } else if c == b'"' {
                            self.pos += 1;
                            break;
                        } else {
                            self.pos += 1;
                        }
                    }
                }
                b'\\' => {
                    self.pos += 2.min(self.src.len() - self.pos);
                }
                b'(' => {
                    depth += 1;
                    self.pos += 1;
                }
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        let s = String::from_utf8_lossy(&self.src[start..self.pos]).into_owned();
                        self.pos += 1;
                        return Ok(s);
                    }
                    self.pos += 1;
                }
                _ => {
                    self.pos += 1;
                }
            }
        }
        Err(LexError::new("unexpected EOF while looking for matching `)'"))
    }

    fn lex_backtick(&mut self, in_double_quotes: bool) -> Result<String, LexError> {
        self.pos += 1; // skip opening `
        let mut out = String::new();
        while let Some(b) = self.peek() {
            if b == b'`' {
                self.pos += 1;
                return Ok(out);
            }
            if b == b'\\' {
                self.pos += 1;
                if let Some(c) = self.bump() {
                    if c == b'$' || c == b'`' || c == b'\\' || (in_double_quotes && c == b'"') {
                        out.push(c as char);
                    } else {
                        out.push('\\');
                        out.push(c as char);
                    }
                }
            } else {
                out.push(self.next_char());
            }
        }
        Err(LexError::new("unexpected EOF while looking for matching ``'"))
    }

    fn lex_braced_var(&mut self) -> Result<VarExpansion, LexError> {
        // Check `${#VAR}`
        if self.peek() == Some(b'#') && self.peek_at(1) != Some(b'}') {
            self.pos += 1;
            let name = self.read_var_name();
            if self.peek() != Some(b'}') {
                return Err(LexError::new("bad substitution"));
            }
            self.pos += 1;
            return Ok(VarExpansion::Length(name));
        }

        let name = self.read_var_name();
        if name.is_empty() {
            return Err(LexError::new("bad substitution"));
        }

        let Some(b) = self.peek() else {
            return Err(LexError::new("unexpected EOF while looking for matching `}'"));
        };

        if b == b'}' {
            self.pos += 1;
            return Ok(VarExpansion::Simple(name));
        }

        // `${VAR:-word}`, `${VAR:=word}`, `${VAR:+word}`, `${VAR:?word}` and non-colon variants
        if b == b':' {
            if let Some(next) = self.peek_at(1) {
                let op = match next {
                    b'-' => Some(VarOp::UseDefault),
                    b'=' => Some(VarOp::AssignDefault),
                    b'+' => Some(VarOp::UseAlternate),
                    b'?' => Some(VarOp::ErrorIfUnset),
                    _ => None,
                };
                if let Some(op) = op {
                    self.pos += 2;
                    let word = self.lex_word(Some(b"}"))?;
                    self.expect_byte(b'}')?;
                    return Ok(VarExpansion::Default {
                        name,
                        op,
                        colon: true,
                        word,
                    });
                }
            }
            // Otherwise `${VAR:off}` or `${VAR:off:len}`
            self.pos += 1;
            let mut offset = String::new();
            let mut length = None;
            let mut depth = 0usize;
            while let Some(c) = self.peek() {
                if c == b'(' {
                    depth += 1;
                    offset.push('(');
                    self.pos += 1;
                } else if c == b')' {
                    depth = depth.saturating_sub(1);
                    offset.push(')');
                    self.pos += 1;
                } else if c == b':' && depth == 0 {
                    self.pos += 1;
                    let mut len_s = String::new();
                    while let Some(c2) = self.peek() {
                        if c2 == b'}' {
                            break;
                        }
                        len_s.push(self.next_char());
                    }
                    length = Some(len_s);
                    break;
                } else if c == b'}' && depth == 0 {
                    break;
                } else {
                    offset.push(self.next_char());
                }
            }
            self.expect_byte(b'}')?;
            return Ok(VarExpansion::Slice {
                name,
                offset,
                length,
            });
        }

        if let Some(op) = match b {
            b'-' => Some(VarOp::UseDefault),
            b'=' => Some(VarOp::AssignDefault),
            b'+' => Some(VarOp::UseAlternate),
            b'?' => Some(VarOp::ErrorIfUnset),
            _ => None,
        } {
            self.pos += 1;
            let word = self.lex_word(Some(b"}"))?;
            self.expect_byte(b'}')?;
            return Ok(VarExpansion::Default {
                name,
                op,
                colon: false,
                word,
            });
        }

        if b == b'#' || b == b'%' {
            let suffix = b == b'%';
            self.pos += 1;
            let longest = if self.peek() == Some(b) {
                self.pos += 1;
                true
            } else {
                false
            };
            let pattern = self.lex_word(Some(b"}"))?;
            self.expect_byte(b'}')?;
            return Ok(VarExpansion::Strip {
                name,
                suffix,
                longest,
                pattern,
            });
        }

        if b == b'/' {
            self.pos += 1;
            let mode = match self.peek() {
                Some(b'/') => {
                    self.pos += 1;
                    ReplaceMode::All
                }
                Some(b'#') => {
                    self.pos += 1;
                    ReplaceMode::Prefix
                }
                Some(b'%') => {
                    self.pos += 1;
                    ReplaceMode::Suffix
                }
                _ => ReplaceMode::First,
            };
            let pattern = self.lex_word(Some(b"/}"))?;
            let replacement = if self.peek() == Some(b'/') {
                self.pos += 1;
                self.lex_word(Some(b"}"))?
            } else {
                Word::default()
            };
            self.expect_byte(b'}')?;
            return Ok(VarExpansion::Replace {
                name,
                mode,
                pattern,
                replacement,
            });
        }

        Err(LexError::new("bad substitution"))
    }

    fn read_var_name(&mut self) -> String {
        let Some(b) = self.peek() else {
            return String::new();
        };
        if matches!(b, b'?' | b'$' | b'#' | b'@' | b'*' | b'!' | b'-') {
            self.pos += 1;
            return (b as char).to_string();
        }
        if b.is_ascii_digit() {
            let start = self.pos;
            while let Some(c) = self.peek() {
                if c.is_ascii_digit() {
                    self.pos += 1;
                } else {
                    break;
                }
            }
            return std::str::from_utf8(&self.src[start..self.pos])
                .unwrap_or("")
                .to_string();
        }
        if b.is_ascii_alphabetic() || b == b'_' {
            let start = self.pos;
            while let Some(c) = self.peek() {
                if c.is_ascii_alphanumeric() || c == b'_' {
                    self.pos += 1;
                } else {
                    break;
                }
            }
            return std::str::from_utf8(&self.src[start..self.pos])
                .unwrap_or("")
                .to_string();
        }
        String::new()
    }

    fn expect_byte(&mut self, expected: u8) -> Result<(), LexError> {
        if self.peek() == Some(expected) {
            self.pos += 1;
            Ok(())
        } else {
            Err(LexError::new(format!(
                "unexpected EOF while looking for matching `{}'",
                expected as char
            )))
        }
    }
}

pub fn lex(input: &str) -> Result<Vec<Token>, LexError> {
    let mut lexer = Lexer::new(input);
    lexer.lex_all()
}
