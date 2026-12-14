//! Recursive-descent AST parser for POSIX / GNU Bash 5.2.

use super::lexer::{is_valid_ident, RedirOp, Token, Word};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Script {
    pub items: Vec<ListItem>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListItem {
    pub list: AndOrList,
    pub background: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AndOrOp {
    And,
    Or,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AndOrList {
    pub first: Pipeline,
    pub rest: Vec<(AndOrOp, Pipeline)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pipeline {
    pub negated: bool,
    pub commands: Vec<Command>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Redirect {
    Out { fd: i32, target: Word, append: bool },
    OutBoth { target: Word, append: bool },
    In { fd: i32, target: Word },
    DupOut { fd: i32, target_fd: i32 },
    DupIn { fd: i32, target_fd: i32 },
    HereString { word: Word },
    HereDoc { body: String, expand: bool },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CaseArm {
    pub patterns: Vec<Word>,
    pub body: Vec<ListItem>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CondExpr {
    Or(Box<CondExpr>, Box<CondExpr>),
    And(Box<CondExpr>, Box<CondExpr>),
    Not(Box<CondExpr>),
    Unary(String, Word),
    Binary(Word, String, Word),
    Word(Word),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Simple {
        assignments: Vec<(String, Word)>,
        args: Vec<Word>,
        redirects: Vec<Redirect>,
    },
    If {
        branches: Vec<(Vec<ListItem>, Vec<ListItem>)>,
        else_branch: Option<Vec<ListItem>>,
        redirects: Vec<Redirect>,
    },
    For {
        var: String,
        words: Option<Vec<Word>>,
        body: Vec<ListItem>,
        redirects: Vec<Redirect>,
    },
    While {
        cond: Vec<ListItem>,
        body: Vec<ListItem>,
        redirects: Vec<Redirect>,
    },
    Until {
        cond: Vec<ListItem>,
        body: Vec<ListItem>,
        redirects: Vec<Redirect>,
    },
    Case {
        word: Word,
        arms: Vec<CaseArm>,
        redirects: Vec<Redirect>,
    },
    Group {
        body: Vec<ListItem>,
        redirects: Vec<Redirect>,
    },
    Subshell {
        body: Vec<ListItem>,
        redirects: Vec<Redirect>,
    },
    FunctionDef {
        name: String,
        body: Box<Command>,
    },
    ExtendedTest {
        expr: CondExpr,
        redirects: Vec<Redirect>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError {
    pub message: String,
}

impl ParseError {
    fn new(msg: impl Into<String>) -> Self {
        Self {
            message: msg.into(),
        }
    }
}

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
}

impl Parser {
    fn new(tokens: Vec<Token>) -> Self {
        Self { tokens, pos: 0 }
    }

    fn peek(&self) -> &Token {
        self.tokens.get(self.pos).unwrap_or(&Token::Eof)
    }

    fn peek_at(&self, offset: usize) -> &Token {
        self.tokens.get(self.pos + offset).unwrap_or(&Token::Eof)
    }

    fn bump(&mut self) -> Token {
        if self.pos < self.tokens.len() {
            let tok = self.tokens[self.pos].clone();
            self.pos += 1;
            tok
        } else {
            Token::Eof
        }
    }

    fn skip_newlines(&mut self) {
        while matches!(self.peek(), Token::Newline) {
            self.pos += 1;
        }
    }

    fn peek_keyword(&self) -> Option<&str> {
        if let Token::Word(w) = self.peek() {
            w.as_unquoted_literal()
        } else {
            None
        }
    }

    fn is_keyword(&self, kw: &str) -> bool {
        self.peek_keyword() == Some(kw)
    }

    fn expect_keyword(&mut self, kw: &str) -> Result<(), ParseError> {
        if self.is_keyword(kw) {
            self.pos += 1;
            Ok(())
        } else {
            Err(ParseError::new(format!(
                "syntax error: expected `{}', got {:?}",
                kw,
                self.peek()
            )))
        }
    }

    fn is_list_terminator(&self, stop_keywords: &[&str]) -> bool {
        match self.peek() {
            Token::Eof | Token::RParen | Token::DoubleSemi => true,
            Token::Word(w) => w
                .as_unquoted_literal()
                .map(|s| stop_keywords.contains(&s))
                .unwrap_or(false),
            _ => false,
        }
    }

    fn parse_list(&mut self, stop_keywords: &[&str]) -> Result<Vec<ListItem>, ParseError> {
        let mut items = Vec::new();
        loop {
            self.skip_newlines();
            if self.is_list_terminator(stop_keywords) {
                break;
            }
            let list = self.parse_and_or()?;
            let mut background = false;
            match self.peek() {
                Token::Amp => {
                    self.pos += 1;
                    background = true;
                }
                Token::Semi => {
                    self.pos += 1;
                }
                Token::Newline => {
                    self.pos += 1;
                }
                _ => {
                    items.push(ListItem { list, background });
                    break;
                }
            }
            items.push(ListItem { list, background });
        }
        Ok(items)
    }

    fn parse_and_or(&mut self) -> Result<AndOrList, ParseError> {
        let first = self.parse_pipeline()?;
        let mut rest = Vec::new();
        loop {
            let op = match self.peek() {
                Token::AndIf => AndOrOp::And,
                Token::OrIf => AndOrOp::Or,
                _ => break,
            };
            self.pos += 1;
            self.skip_newlines();
            let next = self.parse_pipeline()?;
            rest.push((op, next));
        }
        Ok(AndOrList { first, rest })
    }

    fn parse_pipeline(&mut self) -> Result<Pipeline, ParseError> {
        let mut negated = false;
        while self.is_keyword("!") {
            negated = !negated;
            self.pos += 1;
        }
        let mut commands = vec![self.parse_command()?];
        while matches!(self.peek(), Token::Pipe) {
            self.pos += 1;
            self.skip_newlines();
            commands.push(self.parse_command()?);
        }
        Ok(Pipeline { negated, commands })
    }

    fn parse_command(&mut self) -> Result<Command, ParseError> {
        match self.peek() {
            Token::LParen => return self.parse_subshell(),
            Token::Word(w) => {
                if let Some(kw) = w.as_unquoted_literal() {
                    match kw {
                        "if" => return self.parse_if(),
                        "for" => return self.parse_for(),
                        "while" => return self.parse_while(false),
                        "until" => return self.parse_while(true),
                        "case" => return self.parse_case(),
                        "{" => return self.parse_group(),
                        "[[" => return self.parse_extended_test(),
                        "function" => return self.parse_function_keyword(),
                        _ => {}
                    }
                    // Check `name() <compound>`
                    if is_valid_ident(kw)
                        && matches!(self.peek_at(1), Token::LParen)
                        && matches!(self.peek_at(2), Token::RParen)
                    {
                        let name = kw.to_string();
                        self.pos += 3;
                        self.skip_newlines();
                        let body = self.parse_command()?;
                        return Ok(Command::FunctionDef {
                            name,
                            body: Box::new(body),
                        });
                    }
                }
            }
            _ => {}
        }
        self.parse_simple_command()
    }

    fn parse_function_keyword(&mut self) -> Result<Command, ParseError> {
        self.pos += 1; // skip `function`
        let name = match self.bump() {
            Token::Word(w) => {
                let s = w.raw_text();
                if s.is_empty() {
                    return Err(ParseError::new("expected function name"));
                }
                s
            }
            other => {
                return Err(ParseError::new(format!(
                    "expected function name, got {:?}",
                    other
                )));
            }
        };
        if matches!(self.peek(), Token::LParen) && matches!(self.peek_at(1), Token::RParen) {
            self.pos += 2;
        }
        self.skip_newlines();
        let body = self.parse_command()?;
        Ok(Command::FunctionDef {
            name,
            body: Box::new(body),
        })
    }

    fn parse_if(&mut self) -> Result<Command, ParseError> {
        self.expect_keyword("if")?;
        let mut branches = Vec::new();
        let cond = self.parse_list(&["then"])?;
        self.expect_keyword("then")?;
        let body = self.parse_list(&["elif", "else", "fi"])?;
        branches.push((cond, body));

        while self.is_keyword("elif") {
            self.pos += 1;
            let c = self.parse_list(&["then"])?;
            self.expect_keyword("then")?;
            let b = self.parse_list(&["elif", "else", "fi"])?;
            branches.push((c, b));
        }

        let else_branch = if self.is_keyword("else") {
            self.pos += 1;
            Some(self.parse_list(&["fi"])?)
        } else {
            None
        };

        self.expect_keyword("fi")?;
        let redirects = self.parse_trailing_redirects()?;
        Ok(Command::If {
            branches,
            else_branch,
            redirects,
        })
    }

    fn parse_for(&mut self) -> Result<Command, ParseError> {
        self.expect_keyword("for")?;
        let var = match self.bump() {
            Token::Word(w) => {
                let s = w.raw_text();
                if !is_valid_ident(&s) {
                    return Err(ParseError::new(format!(
                        "`{}': not a valid identifier",
                        s
                    )));
                }
                s
            }
            other => {
                return Err(ParseError::new(format!(
                    "expected identifier after `for', got {:?}",
                    other
                )));
            }
        };

        self.skip_newlines();
        let words = if self.is_keyword("in") {
            self.pos += 1;
            let mut list = Vec::new();
            while let Token::Word(w) = self.peek() {
                list.push(w.clone());
                self.pos += 1;
            }
            if matches!(self.peek(), Token::Semi | Token::Newline) {
                self.pos += 1;
            }
            Some(list)
        } else {
            if matches!(self.peek(), Token::Semi | Token::Newline) {
                self.pos += 1;
            }
            None
        };

        self.skip_newlines();
        self.expect_keyword("do")?;
        let body = self.parse_list(&["done"])?;
        self.expect_keyword("done")?;
        let redirects = self.parse_trailing_redirects()?;
        Ok(Command::For {
            var,
            words,
            body,
            redirects,
        })
    }

    fn parse_while(&mut self, until: bool) -> Result<Command, ParseError> {
        self.pos += 1; // skip while / until
        let cond = self.parse_list(&["do"])?;
        self.expect_keyword("do")?;
        let body = self.parse_list(&["done"])?;
        self.expect_keyword("done")?;
        let redirects = self.parse_trailing_redirects()?;
        if until {
            Ok(Command::Until {
                cond,
                body,
                redirects,
            })
        } else {
            Ok(Command::While {
                cond,
                body,
                redirects,
            })
        }
    }

    fn parse_case(&mut self) -> Result<Command, ParseError> {
        self.expect_keyword("case")?;
        let word = match self.bump() {
            Token::Word(w) => w,
            other => {
                return Err(ParseError::new(format!(
                    "expected word after `case', got {:?}",
                    other
                )));
            }
        };
        self.skip_newlines();
        self.expect_keyword("in")?;
        let mut arms = Vec::new();

        loop {
            self.skip_newlines();
            if self.is_keyword("esac") {
                self.pos += 1;
                break;
            }
            if matches!(self.peek(), Token::Eof) {
                return Err(ParseError::new("syntax error: unexpected EOF in `case'"));
            }
            if matches!(self.peek(), Token::LParen) {
                self.pos += 1;
            }
            let mut patterns = Vec::new();
            loop {
                match self.bump() {
                    Token::Word(w) => patterns.push(w),
                    other => {
                        return Err(ParseError::new(format!(
                            "expected case pattern, got {:?}",
                            other
                        )));
                    }
                }
                if matches!(self.peek(), Token::Pipe) {
                    self.pos += 1;
                } else {
                    break;
                }
            }
            if !matches!(self.peek(), Token::RParen) {
                return Err(ParseError::new(format!(
                    "expected `)' after case pattern, got {:?}",
                    self.peek()
                )));
            }
            self.pos += 1;
            let body = self.parse_list(&["esac"])?;
            arms.push(CaseArm { patterns, body });
            if matches!(self.peek(), Token::DoubleSemi) {
                self.pos += 1;
            } else {
                self.skip_newlines();
                if self.is_keyword("esac") {
                    self.pos += 1;
                    break;
                }
                return Err(ParseError::new("expected `;;' or `esac' in `case'"));
            }
        }

        let redirects = self.parse_trailing_redirects()?;
        Ok(Command::Case {
            word,
            arms,
            redirects,
        })
    }

    fn parse_group(&mut self) -> Result<Command, ParseError> {
        self.expect_keyword("{")?;
        let body = self.parse_list(&["}"])?;
        self.expect_keyword("}")?;
        let redirects = self.parse_trailing_redirects()?;
        Ok(Command::Group { body, redirects })
    }

    fn parse_subshell(&mut self) -> Result<Command, ParseError> {
        self.pos += 1; // skip `(`
        let body = self.parse_list(&[])?;
        if !matches!(self.peek(), Token::RParen) {
            return Err(ParseError::new("expected `)' to close subshell"));
        }
        self.pos += 1;
        let redirects = self.parse_trailing_redirects()?;
        Ok(Command::Subshell { body, redirects })
    }

    fn parse_extended_test(&mut self) -> Result<Command, ParseError> {
        self.expect_keyword("[[")?;
        let expr = self.parse_cond_or()?;
        self.expect_keyword("]]")?;
        let redirects = self.parse_trailing_redirects()?;
        Ok(Command::ExtendedTest { expr, redirects })
    }

    fn parse_cond_or(&mut self) -> Result<CondExpr, ParseError> {
        let mut left = self.parse_cond_and()?;
        while matches!(self.peek(), Token::OrIf) {
            self.pos += 1;
            self.skip_newlines();
            let right = self.parse_cond_and()?;
            left = CondExpr::Or(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn parse_cond_and(&mut self) -> Result<CondExpr, ParseError> {
        let mut left = self.parse_cond_not()?;
        while matches!(self.peek(), Token::AndIf) {
            self.pos += 1;
            self.skip_newlines();
            let right = self.parse_cond_not()?;
            left = CondExpr::And(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn parse_cond_not(&mut self) -> Result<CondExpr, ParseError> {
        if self.is_keyword("!") {
            self.pos += 1;
            let inner = self.parse_cond_not()?;
            return Ok(CondExpr::Not(Box::new(inner)));
        }
        self.parse_cond_primary()
    }

    fn parse_cond_primary(&mut self) -> Result<CondExpr, ParseError> {
        if matches!(self.peek(), Token::LParen) {
            self.pos += 1;
            let inner = self.parse_cond_or()?;
            if !matches!(self.peek(), Token::RParen) {
                return Err(ParseError::new("expected `)' inside `[['"));
            }
            self.pos += 1;
            return Ok(inner);
        }

        // Unary operators like `-f`, `-d`, `-e`, `-z`, `-n`, `-r`, `-w`, `-x`, `-s`, `-L`
        if let Some(op) = self.peek_keyword().map(|s| s.to_string()) {
            if matches!(
                op.as_str(),
                "-z" | "-n" | "-e" | "-f" | "-d" | "-r" | "-w" | "-x" | "-s" | "-L" | "-h"
            ) {
                if !matches!(
                    self.peek_at(1),
                    Token::OrIf | Token::AndIf | Token::RParen | Token::Eof
                ) && self.peek_at_keyword(1) != Some("]]")
                {
                    self.pos += 1;
                    let arg = self.expect_word()?;
                    return Ok(CondExpr::Unary(op, arg));
                }
            }
        }

        let left = self.expect_word()?;
        let bin_op = match self.peek() {
            Token::Redir(RedirOp::In { fd: 0 }) => Some("<".to_string()),
            Token::Redir(RedirOp::Out {
                fd: 1,
                append: false,
            }) => Some(">".to_string()),
            Token::Word(w) => {
                if let Some(s) = w.as_unquoted_literal() {
                    if matches!(
                        s,
                        "=" | "=="
                            | "!="
                            | "=~"
                            | "-eq"
                            | "-ne"
                            | "-lt"
                            | "-le"
                            | "-gt"
                            | "-ge"
                    ) {
                        Some(s.to_string())
                    } else {
                        None
                    }
                } else {
                    None
                }
            }
            _ => None,
        };

        if let Some(op) = bin_op {
            self.pos += 1;
            let right = self.expect_word()?;
            return Ok(CondExpr::Binary(left, op, right));
        }

        Ok(CondExpr::Word(left))
    }

    fn peek_at_keyword(&self, offset: usize) -> Option<&str> {
        if let Token::Word(w) = self.peek_at(offset) {
            w.as_unquoted_literal()
        } else {
            None
        }
    }

    fn expect_word(&mut self) -> Result<Word, ParseError> {
        match self.bump() {
            Token::Word(w) => Ok(w),
            other => Err(ParseError::new(format!("expected word, got {:?}", other))),
        }
    }

    fn parse_simple_command(&mut self) -> Result<Command, ParseError> {
        let mut assignments = Vec::new();
        let mut args = Vec::new();
        let mut redirects = Vec::new();

        loop {
            match self.peek() {
                Token::Redir(_) => {
                    redirects.push(self.parse_redirect()?);
                }
                Token::Word(w) => {
                    let word = w.clone();
                    if args.is_empty() {
                        if let Some((name, val)) = word.split_assignment() {
                            self.pos += 1;
                            assignments.push((name, val));
                            continue;
                        }
                    }
                    self.pos += 1;
                    args.push(word);
                }
                _ => break,
            }
        }

        if assignments.is_empty() && args.is_empty() && redirects.is_empty() {
            return Err(ParseError::new(format!(
                "syntax error near unexpected token `{:?}'",
                self.peek()
            )));
        }

        Ok(Command::Simple {
            assignments,
            args,
            redirects,
        })
    }

    fn parse_trailing_redirects(&mut self) -> Result<Vec<Redirect>, ParseError> {
        let mut redirects = Vec::new();
        while matches!(self.peek(), Token::Redir(_)) {
            redirects.push(self.parse_redirect()?);
        }
        Ok(redirects)
    }

    fn parse_redirect(&mut self) -> Result<Redirect, ParseError> {
        let Token::Redir(op) = self.bump() else {
            return Err(ParseError::new("expected redirection"));
        };
        match op {
            RedirOp::Out { fd, append } => {
                let target = self.expect_word()?;
                Ok(Redirect::Out { fd, target, append })
            }
            RedirOp::OutBoth { append } => {
                let target = self.expect_word()?;
                Ok(Redirect::OutBoth { target, append })
            }
            RedirOp::In { fd } => {
                let target = self.expect_word()?;
                Ok(Redirect::In { fd, target })
            }
            RedirOp::DupOut { fd, target_fd } => Ok(Redirect::DupOut { fd, target_fd }),
            RedirOp::DupIn { fd, target_fd } => Ok(Redirect::DupIn { fd, target_fd }),
            RedirOp::HereString => {
                let word = self.expect_word()?;
                Ok(Redirect::HereString { word })
            }
            RedirOp::HereDoc { body, expand, .. } => Ok(Redirect::HereDoc { body, expand }),
        }
    }
}

pub fn parse(tokens: Vec<Token>) -> Result<Script, ParseError> {
    let mut parser = Parser::new(tokens);
    let items = parser.parse_list(&[])?;
    parser.skip_newlines();
    if !matches!(parser.peek(), Token::Eof) {
        return Err(ParseError::new(format!(
            "syntax error near unexpected token `{:?}'",
            parser.peek()
        )));
    }
    Ok(Script { items })
}
