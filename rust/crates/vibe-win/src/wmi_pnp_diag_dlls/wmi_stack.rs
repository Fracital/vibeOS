#![forbid(unsafe_code)]

//! WMI stack: `wbemcomn.dll`, `fastprox.dll`, `wbemsvc.dll`, and `wbemprox.dll`.
//!
//! Provides WQL parsing and evaluation, `CWbemObject` property bags with CIM type
//! coercion, `IWbemClassObject` marshaling and qualifier sets, `IWbemServices`
//! with built-in `Win32_*` / `ROOT\WMI` / `ROOT\SecurityCenter2` providers, and
//! `IWbemLocator::ConnectServer` namespace routing.

use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// Authentic WBEM HRESULT codes
// ---------------------------------------------------------------------------

pub const WBEM_S_NO_ERROR: u32 = 0x0000_0000;
pub const WBEM_S_FALSE: u32 = 0x0000_0001;
pub const WBEM_E_FAILED: u32 = 0x8004_1001;
pub const WBEM_E_NOT_FOUND: u32 = 0x8004_1002;
pub const WBEM_E_ACCESS_DENIED: u32 = 0x8004_1003;
pub const WBEM_E_TYPE_MISMATCH: u32 = 0x8004_1005;
pub const WBEM_E_INVALID_PARAMETER: u32 = 0x8004_1008;
pub const WBEM_E_INVALID_NAMESPACE: u32 = 0x8004_100E;
pub const WBEM_E_INVALID_CLASS: u32 = 0x8004_1010;
pub const WBEM_E_INVALID_QUERY: u32 = 0x8004_1017;
pub const WBEM_E_INVALID_QUERY_TYPE: u32 = 0x8004_1018;
pub const WBEM_E_ALREADY_EXISTS: u32 = 0x8004_1019;
pub const WBEM_E_UNSUPPORTED_PUT_EXTENSION: u32 = 0x8004_1061;

pub const CLSID_WBEM_LOCATOR: &str = "{4590F811-1D3A-11D0-891F-00AA004B2E24}";
pub const IID_IWBEM_LOCATOR: &str = "{DC12A687-737F-11CF-884D-00AA004B2E24}";
pub const IID_IWBEM_SERVICES: &str = "{9556DC99-828C-11CF-A37E-00AA003240C7}";
pub const IID_IWBEM_CLASS_OBJECT: &str = "{DC12A681-737F-11CF-884D-00AA004B2E24}";

// WBEM enumeration flags
pub const WBEM_FLAG_RETURN_IMMEDIATELY: u32 = 0x0000_0010;
pub const WBEM_FLAG_FORWARD_ONLY: u32 = 0x0000_0020;
pub const WBEM_FLAG_DEEP: u32 = 0x0000_0000;
pub const WBEM_FLAG_SHALLOW: u32 = 0x0000_0001;
pub const WBEM_FLAG_NONSYSTEM_ONLY: u32 = 0x0000_0040;
pub const WBEM_FLAG_SYSTEM_ONLY: u32 = 0x0000_0030;

// WBEM qualifier flavor flags
pub const WBEM_FLAVOR_FLAG_PROPAGATE_TO_INSTANCE: u32 = 0x01;
pub const WBEM_FLAVOR_FLAG_PROPAGATE_TO_DERIVED_CLASS: u32 = 0x02;
pub const WBEM_FLAVOR_OVERRIDABLE: u32 = 0x00;
pub const WBEM_FLAVOR_NOT_OVERRIDABLE: u32 = 0x10;
pub const WBEM_FLAVOR_ORIGIN_LOCAL: u32 = 0x00;
pub const WBEM_FLAVOR_ORIGIN_PROPAGATED: u32 = 0x20;
pub const WBEM_FLAVOR_ORIGIN_SYSTEM: u32 = 0x40;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WbemError {
    pub code: u32,
    pub message: String,
}

impl WbemError {
    pub fn new(code: u32, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

pub type WbemResult<T> = Result<T, WbemError>;

// ===========================================================================
// 1. wbemcomn.dll: CIM types, coercion, CWbemObject, WQL parser & evaluator
// ===========================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum CimType {
    Empty = 0,
    SInt8 = 16,
    UInt8 = 17,
    SInt16 = 2,
    UInt16 = 18,
    SInt32 = 3,
    UInt32 = 19,
    SInt64 = 20,
    UInt64 = 21,
    Real32 = 4,
    Real64 = 5,
    Boolean = 11,
    String = 8,
    DateTime = 101,
    Reference = 102,
    Char16 = 103,
    Object = 13,
    StringArray = 0x2008,
    UInt32Array = 0x2013,
}

impl CimType {
    pub fn from_u32(v: u32) -> Option<Self> {
        match v {
            0 => Some(Self::Empty),
            16 => Some(Self::SInt8),
            17 => Some(Self::UInt8),
            2 => Some(Self::SInt16),
            18 => Some(Self::UInt16),
            3 => Some(Self::SInt32),
            19 => Some(Self::UInt32),
            20 => Some(Self::SInt64),
            21 => Some(Self::UInt64),
            4 => Some(Self::Real32),
            5 => Some(Self::Real64),
            11 => Some(Self::Boolean),
            8 => Some(Self::String),
            101 => Some(Self::DateTime),
            102 => Some(Self::Reference),
            103 => Some(Self::Char16),
            13 => Some(Self::Object),
            0x2008 => Some(Self::StringArray),
            0x2013 => Some(Self::UInt32Array),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum CimValue {
    Null,
    SInt8(i8),
    UInt8(u8),
    SInt16(i16),
    UInt16(u16),
    SInt32(i32),
    UInt32(u32),
    SInt64(i64),
    UInt64(u64),
    Real32(f32),
    Real64(f64),
    Boolean(bool),
    String(String),
    DateTime(String),
    Reference(String),
    StringArray(Vec<String>),
    UInt32Array(Vec<u32>),
}

impl CimValue {
    pub fn cim_type(&self) -> CimType {
        match self {
            Self::Null => CimType::Empty,
            Self::SInt8(_) => CimType::SInt8,
            Self::UInt8(_) => CimType::UInt8,
            Self::SInt16(_) => CimType::SInt16,
            Self::UInt16(_) => CimType::UInt16,
            Self::SInt32(_) => CimType::SInt32,
            Self::UInt32(_) => CimType::UInt32,
            Self::SInt64(_) => CimType::SInt64,
            Self::UInt64(_) => CimType::UInt64,
            Self::Real32(_) => CimType::Real32,
            Self::Real64(_) => CimType::Real64,
            Self::Boolean(_) => CimType::Boolean,
            Self::String(_) => CimType::String,
            Self::DateTime(_) => CimType::DateTime,
            Self::Reference(_) => CimType::Reference,
            Self::StringArray(_) => CimType::StringArray,
            Self::UInt32Array(_) => CimType::UInt32Array,
        }
    }

    pub fn as_i64(&self) -> Option<i64> {
        match self {
            Self::SInt8(v) => Some(*v as i64),
            Self::UInt8(v) => Some(*v as i64),
            Self::SInt16(v) => Some(*v as i64),
            Self::UInt16(v) => Some(*v as i64),
            Self::SInt32(v) => Some(*v as i64),
            Self::UInt32(v) => Some(*v as i64),
            Self::SInt64(v) => Some(*v),
            Self::UInt64(v) => i64::try_from(*v).ok(),
            Self::Boolean(b) => Some(if *b { 1 } else { 0 }),
            Self::String(s) => s.trim().parse::<i64>().ok(),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Real32(v) => Some(*v as f64),
            Self::Real64(v) => Some(*v),
            Self::UInt64(v) => Some(*v as f64),
            Self::String(s) => s.trim().parse::<f64>().ok(),
            other => other.as_i64().map(|v| v as f64),
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Boolean(b) => Some(*b),
            Self::String(s) => match s.trim().to_ascii_lowercase().as_str() {
                "true" | "1" | "yes" => Some(true),
                "false" | "0" | "no" => Some(false),
                _ => None,
            },
            other => other.as_i64().map(|v| v != 0),
        }
    }

    pub fn to_cim_string(&self) -> String {
        match self {
            Self::Null => String::new(),
            Self::SInt8(v) => v.to_string(),
            Self::UInt8(v) => v.to_string(),
            Self::SInt16(v) => v.to_string(),
            Self::UInt16(v) => v.to_string(),
            Self::SInt32(v) => v.to_string(),
            Self::UInt32(v) => v.to_string(),
            Self::SInt64(v) => v.to_string(),
            Self::UInt64(v) => v.to_string(),
            Self::Real32(v) => v.to_string(),
            Self::Real64(v) => v.to_string(),
            Self::Boolean(b) => {
                if *b {
                    "TRUE".to_string()
                } else {
                    "FALSE".to_string()
                }
            }
            Self::String(s) | Self::DateTime(s) | Self::Reference(s) => s.clone(),
            Self::StringArray(arr) => arr.join(", "),
            Self::UInt32Array(arr) => arr
                .iter()
                .map(|n| n.to_string())
                .collect::<Vec<_>>()
                .join(", "),
        }
    }

    /// Coerce a `CimValue` into the requested `CimType` following wbemcomn rules.
    pub fn coerce_to(&self, target: CimType) -> WbemResult<CimValue> {
        if matches!(self, Self::Null) {
            return Ok(Self::Null);
        }
        match target {
            CimType::Empty => Ok(Self::Null),
            CimType::SInt8 => self
                .as_i64()
                .and_then(|v| i8::try_from(v).ok())
                .map(Self::SInt8)
                .ok_or_else(|| WbemError::new(WBEM_E_TYPE_MISMATCH, "cannot coerce to SInt8")),
            CimType::UInt8 => self
                .as_i64()
                .and_then(|v| u8::try_from(v).ok())
                .map(Self::UInt8)
                .ok_or_else(|| WbemError::new(WBEM_E_TYPE_MISMATCH, "cannot coerce to UInt8")),
            CimType::SInt16 => self
                .as_i64()
                .and_then(|v| i16::try_from(v).ok())
                .map(Self::SInt16)
                .ok_or_else(|| WbemError::new(WBEM_E_TYPE_MISMATCH, "cannot coerce to SInt16")),
            CimType::UInt16 => self
                .as_i64()
                .and_then(|v| u16::try_from(v).ok())
                .map(Self::UInt16)
                .ok_or_else(|| WbemError::new(WBEM_E_TYPE_MISMATCH, "cannot coerce to UInt16")),
            CimType::SInt32 => self
                .as_i64()
                .and_then(|v| i32::try_from(v).ok())
                .map(Self::SInt32)
                .ok_or_else(|| WbemError::new(WBEM_E_TYPE_MISMATCH, "cannot coerce to SInt32")),
            CimType::UInt32 => self
                .as_i64()
                .and_then(|v| u32::try_from(v).ok())
                .map(Self::UInt32)
                .ok_or_else(|| WbemError::new(WBEM_E_TYPE_MISMATCH, "cannot coerce to UInt32")),
            CimType::SInt64 => self
                .as_i64()
                .map(Self::SInt64)
                .ok_or_else(|| WbemError::new(WBEM_E_TYPE_MISMATCH, "cannot coerce to SInt64")),
            CimType::UInt64 => match self {
                Self::UInt64(v) => Ok(Self::UInt64(*v)),
                Self::String(s) => s
                    .trim()
                    .parse::<u64>()
                    .map(Self::UInt64)
                    .map_err(|_| WbemError::new(WBEM_E_TYPE_MISMATCH, "cannot coerce to UInt64")),
                other => other
                    .as_i64()
                    .and_then(|v| u64::try_from(v).ok())
                    .map(Self::UInt64)
                    .ok_or_else(|| WbemError::new(WBEM_E_TYPE_MISMATCH, "cannot coerce to UInt64")),
            },
            CimType::Real32 => self
                .as_f64()
                .map(|v| Self::Real32(v as f32))
                .ok_or_else(|| WbemError::new(WBEM_E_TYPE_MISMATCH, "cannot coerce to Real32")),
            CimType::Real64 => self
                .as_f64()
                .map(Self::Real64)
                .ok_or_else(|| WbemError::new(WBEM_E_TYPE_MISMATCH, "cannot coerce to Real64")),
            CimType::Boolean => self
                .as_bool()
                .map(Self::Boolean)
                .ok_or_else(|| WbemError::new(WBEM_E_TYPE_MISMATCH, "cannot coerce to Boolean")),
            CimType::String => Ok(Self::String(self.to_cim_string())),
            CimType::DateTime => Ok(Self::DateTime(self.to_cim_string())),
            CimType::Reference => Ok(Self::Reference(self.to_cim_string())),
            CimType::StringArray => match self {
                Self::StringArray(a) => Ok(Self::StringArray(a.clone())),
                other => Ok(Self::StringArray(vec![other.to_cim_string()])),
            },
            CimType::UInt32Array => match self {
                Self::UInt32Array(a) => Ok(Self::UInt32Array(a.clone())),
                other => other
                    .as_i64()
                    .and_then(|v| u32::try_from(v).ok())
                    .map(|v| Self::UInt32Array(vec![v]))
                    .ok_or_else(|| {
                        WbemError::new(WBEM_E_TYPE_MISMATCH, "cannot coerce to UInt32Array")
                    }),
            },
            CimType::Char16 | CimType::Object => {
                Err(WbemError::new(WBEM_E_TYPE_MISMATCH, "unsupported target CIM type"))
            }
        }
    }
}

/// Property bag representing `CWbemObject` in `wbemcomn.dll`.
#[derive(Debug, Clone, PartialEq)]
pub struct CWbemObject {
    pub class_name: String,
    pub namespace: String,
    pub relpath: String,
    properties: BTreeMap<String, (String, CimValue)>,
}

impl CWbemObject {
    pub fn new(
        namespace: impl Into<String>,
        class_name: impl Into<String>,
        relpath: impl Into<String>,
    ) -> Self {
        let ns = namespace.into();
        let cls = class_name.into();
        let rp = relpath.into();
        let mut obj = Self {
            class_name: cls.clone(),
            namespace: ns.clone(),
            relpath: rp.clone(),
            properties: BTreeMap::new(),
        };
        obj.set_property("__CLASS", CimValue::String(cls));
        obj.set_property("__NAMESPACE", CimValue::String(ns));
        obj.set_property("__RELPATH", CimValue::String(rp));
        obj.set_property("__GENUS", CimValue::SInt32(2)); // WBEM_GENUS_INSTANCE
        obj
    }

    pub fn set_property(&mut self, name: impl Into<String>, value: CimValue) {
        let orig = name.into();
        let key = orig.to_ascii_lowercase();
        self.properties.insert(key, (orig, value));
    }

    pub fn get_property(&self, name: &str) -> Option<&CimValue> {
        self.properties
            .get(&name.to_ascii_lowercase())
            .map(|(_, v)| v)
    }

    pub fn delete_property(&mut self, name: &str) -> bool {
        self.properties.remove(&name.to_ascii_lowercase()).is_some()
    }

    pub fn property_names(&self, flags: u32) -> Vec<String> {
        let mut out = Vec::new();
        for (_, (orig, _)) in &self.properties {
            let is_sys = orig.starts_with("__");
            if (flags & WBEM_FLAG_NONSYSTEM_ONLY) != 0 && is_sys {
                continue;
            }
            if (flags & WBEM_FLAG_SYSTEM_ONLY) != 0 && !is_sys {
                continue;
            }
            out.push(orig.clone());
        }
        out
    }

    pub fn project(&self, columns: &[String]) -> Self {
        if columns.iter().any(|c| c == "*") {
            return self.clone();
        }
        let mut projected = Self::new(
            self.namespace.clone(),
            self.class_name.clone(),
            self.relpath.clone(),
        );
        for col in columns {
            if let Some(val) = self.get_property(col) {
                projected.set_property(col.clone(), val.clone());
            }
        }
        projected
    }
}

// ---------------------------------------------------------------------------
// WQL parser and evaluator (`wbemcomn.dll`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum WqlOp {
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    Like,
}

#[derive(Debug, Clone, PartialEq)]
pub enum WqlLiteral {
    String(String),
    Number(f64),
    Bool(bool),
    Null,
}

#[derive(Debug, Clone, PartialEq)]
pub enum WqlExpr {
    Compare {
        property: String,
        op: WqlOp,
        value: WqlLiteral,
    },
    IsNull {
        property: String,
        negated: bool,
    },
    And(Box<WqlExpr>, Box<WqlExpr>),
    Or(Box<WqlExpr>, Box<WqlExpr>),
    Not(Box<WqlExpr>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct WqlQuery {
    pub columns: Vec<String>,
    pub from_class: String,
    pub where_clause: Option<WqlExpr>,
}

#[derive(Debug, Clone, PartialEq)]
enum WqlToken {
    Ident(String),
    StringLit(String),
    Number(f64),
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
}

fn tokenize_wql(input: &str) -> WbemResult<Vec<WqlToken>> {
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    let mut tokens = Vec::new();

    while i < chars.len() {
        let ch = chars[i];
        if ch.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        match ch {
            '*' => {
                tokens.push(WqlToken::Star);
                i += 1;
            }
            ',' => {
                tokens.push(WqlToken::Comma);
                i += 1;
            }
            '(' => {
                tokens.push(WqlToken::LParen);
                i += 1;
            }
            ')' => {
                tokens.push(WqlToken::RParen);
                i += 1;
            }
            '=' => {
                tokens.push(WqlToken::Eq);
                i += 1;
            }
            '!' if i + 1 < chars.len() && chars[i + 1] == '=' => {
                tokens.push(WqlToken::Ne);
                i += 2;
            }
            '<' => {
                if i + 1 < chars.len() && chars[i + 1] == '=' {
                    tokens.push(WqlToken::Le);
                    i += 2;
                } else if i + 1 < chars.len() && chars[i + 1] == '>' {
                    tokens.push(WqlToken::Ne);
                    i += 2;
                } else {
                    tokens.push(WqlToken::Lt);
                    i += 1;
                }
            }
            '>' => {
                if i + 1 < chars.len() && chars[i + 1] == '=' {
                    tokens.push(WqlToken::Ge);
                    i += 2;
                } else {
                    tokens.push(WqlToken::Gt);
                    i += 1;
                }
            }
            '\'' | '"' => {
                let quote = ch;
                i += 1;
                let mut s = String::new();
                let mut closed = false;
                while i < chars.len() {
                    if chars[i] == '\\' && i + 1 < chars.len() {
                        s.push(chars[i + 1]);
                        i += 2;
                    } else if chars[i] == quote {
                        closed = true;
                        i += 1;
                        break;
                    } else {
                        s.push(chars[i]);
                        i += 1;
                    }
                }
                if !closed {
                    return Err(WbemError::new(
                        WBEM_E_INVALID_QUERY,
                        "unterminated string literal in WQL",
                    ));
                }
                tokens.push(WqlToken::StringLit(s));
            }
            c if c.is_ascii_digit()
                || (c == '-' && i + 1 < chars.len() && chars[i + 1].is_ascii_digit()) =>
            {
                let start = i;
                if c == '-' {
                    i += 1;
                }
                while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                    i += 1;
                }
                let raw: String = chars[start..i].iter().collect();
                let num = raw.parse::<f64>().map_err(|_| {
                    WbemError::new(WBEM_E_INVALID_QUERY, format!("invalid number: {raw}"))
                })?;
                tokens.push(WqlToken::Number(num));
            }
            c if c.is_ascii_alphabetic() || c == '_' => {
                let start = i;
                while i < chars.len()
                    && (chars[i].is_ascii_alphanumeric() || chars[i] == '_' || chars[i] == '.')
                {
                    i += 1;
                }
                let ident: String = chars[start..i].iter().collect();
                tokens.push(WqlToken::Ident(ident));
            }
            other => {
                return Err(WbemError::new(
                    WBEM_E_INVALID_QUERY,
                    format!("unexpected character in WQL: '{other}'"),
                ));
            }
        }
    }

    Ok(tokens)
}

struct WqlParser {
    tokens: Vec<WqlToken>,
    pos: usize,
}

impl WqlParser {
    fn peek(&self) -> Option<&WqlToken> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<WqlToken> {
        if self.pos < self.tokens.len() {
            let tok = self.tokens[self.pos].clone();
            self.pos += 1;
            Some(tok)
        } else {
            None
        }
    }

    fn expect_keyword(&mut self, kw: &str) -> WbemResult<()> {
        match self.next() {
            Some(WqlToken::Ident(s)) if s.eq_ignore_ascii_case(kw) => Ok(()),
            _ => Err(WbemError::new(
                WBEM_E_INVALID_QUERY,
                format!("expected keyword {kw}"),
            )),
        }
    }

    fn peek_keyword(&self, kw: &str) -> bool {
        matches!(self.peek(), Some(WqlToken::Ident(s)) if s.eq_ignore_ascii_case(kw))
    }

    fn parse_query(&mut self) -> WbemResult<WqlQuery> {
        self.expect_keyword("SELECT")?;
        let mut columns = Vec::new();
        loop {
            match self.next() {
                Some(WqlToken::Star) => columns.push("*".to_string()),
                Some(WqlToken::Ident(name)) => columns.push(name),
                _ => {
                    return Err(WbemError::new(
                        WBEM_E_INVALID_QUERY,
                        "expected column name or '*'",
                    ))
                }
            }
            if matches!(self.peek(), Some(WqlToken::Comma)) {
                self.next();
            } else {
                break;
            }
        }

        self.expect_keyword("FROM")?;
        let from_class = match self.next() {
            Some(WqlToken::Ident(cls)) => cls,
            _ => {
                return Err(WbemError::new(
                    WBEM_E_INVALID_QUERY,
                    "expected class name after FROM",
                ))
            }
        };

        let where_clause = if self.peek_keyword("WHERE") {
            self.next();
            Some(self.parse_or()?)
        } else {
            None
        };

        if self.peek().is_some() {
            return Err(WbemError::new(
                WBEM_E_INVALID_QUERY,
                "trailing tokens in WQL query",
            ));
        }

        Ok(WqlQuery {
            columns,
            from_class,
            where_clause,
        })
    }

    fn parse_or(&mut self) -> WbemResult<WqlExpr> {
        let mut left = self.parse_and()?;
        while self.peek_keyword("OR") {
            self.next();
            let right = self.parse_and()?;
            left = WqlExpr::Or(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn parse_and(&mut self) -> WbemResult<WqlExpr> {
        let mut left = self.parse_not()?;
        while self.peek_keyword("AND") {
            self.next();
            let right = self.parse_not()?;
            left = WqlExpr::And(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn parse_not(&mut self) -> WbemResult<WqlExpr> {
        if self.peek_keyword("NOT") {
            self.next();
            let inner = self.parse_not()?;
            return Ok(WqlExpr::Not(Box::new(inner)));
        }
        self.parse_primary()
    }

    fn parse_primary(&mut self) -> WbemResult<WqlExpr> {
        if matches!(self.peek(), Some(WqlToken::LParen)) {
            self.next();
            let expr = self.parse_or()?;
            if !matches!(self.next(), Some(WqlToken::RParen)) {
                return Err(WbemError::new(
                    WBEM_E_INVALID_QUERY,
                    "missing closing parenthesis in WQL",
                ));
            }
            return Ok(expr);
        }

        let property = match self.next() {
            Some(WqlToken::Ident(name)) => name,
            _ => {
                return Err(WbemError::new(
                    WBEM_E_INVALID_QUERY,
                    "expected property identifier in WHERE clause",
                ))
            }
        };

        if self.peek_keyword("IS") {
            self.next();
            let negated = if self.peek_keyword("NOT") {
                self.next();
                true
            } else {
                false
            };
            self.expect_keyword("NULL")?;
            return Ok(WqlExpr::IsNull { property, negated });
        }

        let op = match self.next() {
            Some(WqlToken::Eq) => WqlOp::Eq,
            Some(WqlToken::Ne) => WqlOp::Ne,
            Some(WqlToken::Lt) => WqlOp::Lt,
            Some(WqlToken::Le) => WqlOp::Le,
            Some(WqlToken::Gt) => WqlOp::Gt,
            Some(WqlToken::Ge) => WqlOp::Ge,
            Some(WqlToken::Ident(s)) if s.eq_ignore_ascii_case("LIKE") => WqlOp::Like,
            _ => {
                return Err(WbemError::new(
                    WBEM_E_INVALID_QUERY,
                    "expected comparison operator in WHERE clause",
                ))
            }
        };

        let value = match self.next() {
            Some(WqlToken::StringLit(s)) => WqlLiteral::String(s),
            Some(WqlToken::Number(n)) => WqlLiteral::Number(n),
            Some(WqlToken::Ident(s)) if s.eq_ignore_ascii_case("TRUE") => WqlLiteral::Bool(true),
            Some(WqlToken::Ident(s)) if s.eq_ignore_ascii_case("FALSE") => WqlLiteral::Bool(false),
            Some(WqlToken::Ident(s)) if s.eq_ignore_ascii_case("NULL") => WqlLiteral::Null,
            _ => {
                return Err(WbemError::new(
                    WBEM_E_INVALID_QUERY,
                    "expected literal value in WHERE clause",
                ))
            }
        };

        Ok(WqlExpr::Compare {
            property,
            op,
            value,
        })
    }
}

pub fn parse_wql(query: &str) -> WbemResult<WqlQuery> {
    let tokens = tokenize_wql(query)?;
    let mut parser = WqlParser { tokens, pos: 0 };
    parser.parse_query()
}

fn wql_like_match(text: &str, pattern: &str) -> bool {
    let t: Vec<char> = text.to_ascii_lowercase().chars().collect();
    let p: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let (m, n) = (t.len(), p.len());
    let mut dp = vec![vec![false; n + 1]; m + 1];
    dp[0][0] = true;
    for j in 1..=n {
        if p[j - 1] == '%' {
            dp[0][j] = dp[0][j - 1];
        }
    }
    for i in 1..=m {
        for j in 1..=n {
            if p[j - 1] == '%' {
                dp[i][j] = dp[i - 1][j] || dp[i][j - 1];
            } else if p[j - 1] == '_' || p[j - 1] == t[i - 1] {
                dp[i][j] = dp[i - 1][j - 1];
            }
        }
    }
    dp[m][n]
}

pub fn eval_wql_expr(expr: &WqlExpr, obj: &CWbemObject) -> bool {
    match expr {
        WqlExpr::And(a, b) => eval_wql_expr(a, obj) && eval_wql_expr(b, obj),
        WqlExpr::Or(a, b) => eval_wql_expr(a, obj) || eval_wql_expr(b, obj),
        WqlExpr::Not(inner) => !eval_wql_expr(inner, obj),
        WqlExpr::IsNull { property, negated } => {
            let is_null = matches!(obj.get_property(property), None | Some(CimValue::Null));
            if *negated {
                !is_null
            } else {
                is_null
            }
        }
        WqlExpr::Compare {
            property,
            op,
            value,
        } => {
            let Some(prop_val) = obj.get_property(property) else {
                return false;
            };
            match value {
                WqlLiteral::Null => match op {
                    WqlOp::Eq => matches!(prop_val, CimValue::Null),
                    WqlOp::Ne => !matches!(prop_val, CimValue::Null),
                    _ => false,
                },
                WqlLiteral::Bool(b) => {
                    let Some(pv) = prop_val.as_bool() else {
                        return false;
                    };
                    match op {
                        WqlOp::Eq => pv == *b,
                        WqlOp::Ne => pv != *b,
                        _ => false,
                    }
                }
                WqlLiteral::Number(rhs) => {
                    let Some(lhs) = prop_val.as_f64() else {
                        return false;
                    };
                    match op {
                        WqlOp::Eq => (lhs - rhs).abs() < 1e-9,
                        WqlOp::Ne => (lhs - rhs).abs() >= 1e-9,
                        WqlOp::Lt => lhs < *rhs,
                        WqlOp::Le => lhs <= *rhs,
                        WqlOp::Gt => lhs > *rhs,
                        WqlOp::Ge => lhs >= *rhs,
                        WqlOp::Like => wql_like_match(&prop_val.to_cim_string(), &rhs.to_string()),
                    }
                }
                WqlLiteral::String(rhs) => {
                    let lhs = prop_val.to_cim_string();
                    match op {
                        WqlOp::Eq => lhs.eq_ignore_ascii_case(rhs),
                        WqlOp::Ne => !lhs.eq_ignore_ascii_case(rhs),
                        WqlOp::Lt => lhs.to_ascii_lowercase() < rhs.to_ascii_lowercase(),
                        WqlOp::Le => lhs.to_ascii_lowercase() <= rhs.to_ascii_lowercase(),
                        WqlOp::Gt => lhs.to_ascii_lowercase() > rhs.to_ascii_lowercase(),
                        WqlOp::Ge => lhs.to_ascii_lowercase() >= rhs.to_ascii_lowercase(),
                        WqlOp::Like => wql_like_match(&lhs, rhs),
                    }
                }
            }
        }
    }
}

// ===========================================================================
// 2. fastprox.dll: IWbemClassObject, QualifierSet, marshaling, enumerator
// ===========================================================================

#[derive(Debug, Clone, PartialEq)]
pub struct WbemQualifier {
    pub name: String,
    pub value: CimValue,
    pub flavor: u32,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct WbemQualifierSet {
    qualifiers: BTreeMap<String, WbemQualifier>,
}

impl WbemQualifierSet {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn put(&mut self, name: impl Into<String>, value: CimValue, flavor: u32) -> WbemResult<()> {
        let orig = name.into();
        if orig.is_empty() {
            return Err(WbemError::new(
                WBEM_E_INVALID_PARAMETER,
                "qualifier name cannot be empty",
            ));
        }
        let key = orig.to_ascii_lowercase();
        self.qualifiers.insert(
            key,
            WbemQualifier {
                name: orig,
                value,
                flavor,
            },
        );
        Ok(())
    }

    pub fn get(&self, name: &str) -> WbemResult<&WbemQualifier> {
        self.qualifiers
            .get(&name.to_ascii_lowercase())
            .ok_or_else(|| {
                WbemError::new(WBEM_E_NOT_FOUND, format!("qualifier '{name}' not found"))
            })
    }

    pub fn delete(&mut self, name: &str) -> WbemResult<()> {
        self.qualifiers
            .remove(&name.to_ascii_lowercase())
            .map(|_| ())
            .ok_or_else(|| WbemError::new(WBEM_E_NOT_FOUND, format!("qualifier '{name}' not found")))
    }

    pub fn get_names(&self) -> Vec<String> {
        self.qualifiers.values().map(|q| q.name.clone()).collect()
    }
}

/// `IWbemClassObject` proxy backed by `CWbemObject` and qualifier sets (`fastprox.dll`).
#[derive(Debug, Clone, PartialEq)]
pub struct FastProxObject {
    pub inner: CWbemObject,
    pub class_qualifiers: WbemQualifierSet,
    pub property_qualifiers: BTreeMap<String, WbemQualifierSet>,
    enum_cursor: Option<(Vec<String>, usize)>,
}

impl FastProxObject {
    pub fn from_wbem_object(inner: CWbemObject) -> Self {
        let mut class_qualifiers = WbemQualifierSet::new();
        let _ = class_qualifiers.put(
            "dynamic",
            CimValue::Boolean(true),
            WBEM_FLAVOR_FLAG_PROPAGATE_TO_INSTANCE,
        );
        Self {
            inner,
            class_qualifiers,
            property_qualifiers: BTreeMap::new(),
            enum_cursor: None,
        }
    }

    pub fn get(&self, name: &str) -> WbemResult<(CimValue, CimType, u32)> {
        let val = self
            .inner
            .get_property(name)
            .ok_or_else(|| WbemError::new(WBEM_E_NOT_FOUND, format!("property '{name}' not found")))?;
        let flavor = if name.starts_with("__") {
            WBEM_FLAVOR_ORIGIN_SYSTEM
        } else {
            WBEM_FLAVOR_ORIGIN_LOCAL
        };
        Ok((val.clone(), val.cim_type(), flavor))
    }

    pub fn put(
        &mut self,
        name: &str,
        value: CimValue,
        expected_type: Option<CimType>,
    ) -> WbemResult<()> {
        if name.is_empty() {
            return Err(WbemError::new(
                WBEM_E_INVALID_PARAMETER,
                "property name cannot be empty",
            ));
        }
        let coerced = match expected_type {
            Some(t) => value.coerce_to(t)?,
            None => value,
        };
        self.inner.set_property(name, coerced);
        Ok(())
    }

    pub fn delete(&mut self, name: &str) -> WbemResult<()> {
        if self.inner.delete_property(name) {
            self.property_qualifiers.remove(&name.to_ascii_lowercase());
            Ok(())
        } else {
            Err(WbemError::new(
                WBEM_E_NOT_FOUND,
                format!("property '{name}' not found"),
            ))
        }
    }

    pub fn begin_enumeration(&mut self, flags: u32) -> WbemResult<()> {
        let names = self.inner.property_names(flags);
        self.enum_cursor = Some((names, 0));
        Ok(())
    }

    pub fn next(&mut self) -> WbemResult<Option<(String, CimValue, CimType, u32)>> {
        let Some((names, idx)) = self.enum_cursor.as_mut() else {
            return Err(WbemError::new(
                WBEM_E_INVALID_PARAMETER,
                "BeginEnumeration must be called before Next",
            ));
        };
        if *idx >= names.len() {
            return Ok(None);
        }
        let name = names[*idx].clone();
        *idx += 1;
        let (val, ty, flavor) = self.get(&name)?;
        Ok(Some((name, val, ty, flavor)))
    }

    pub fn end_enumeration(&mut self) -> WbemResult<()> {
        self.enum_cursor = None;
        Ok(())
    }

    pub fn get_qualifier_set(&self) -> &WbemQualifierSet {
        &self.class_qualifiers
    }

    pub fn get_qualifier_set_mut(&mut self) -> &mut WbemQualifierSet {
        &mut self.class_qualifiers
    }

    pub fn get_property_qualifier_set_mut(&mut self, name: &str) -> WbemResult<&mut WbemQualifierSet> {
        if self.inner.get_property(name).is_none() {
            return Err(WbemError::new(
                WBEM_E_NOT_FOUND,
                format!("property '{name}' not found"),
            ));
        }
        Ok(self
            .property_qualifiers
            .entry(name.to_ascii_lowercase())
            .or_default())
    }

    pub fn spawn_instance(&self) -> Self {
        let mut copy = self.clone();
        copy.enum_cursor = None;
        copy
    }

    /// Marshal object into a deterministic `fastprox.dll` wire packet (`FPX1`).
    pub fn marshal(&self) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"FPX1");
        write_str(&mut out, &self.inner.namespace);
        write_str(&mut out, &self.inner.class_name);
        write_str(&mut out, &self.inner.relpath);

        let names = self.inner.property_names(0);
        out.extend_from_slice(&(names.len() as u32).to_le_bytes());
        for name in names {
            if let Some(val) = self.inner.get_property(&name) {
                write_str(&mut out, &name);
                out.extend_from_slice(&(val.cim_type() as u32).to_le_bytes());
                write_str(&mut out, &val.to_cim_string());
            }
        }
        out
    }

    /// Unmarshal a `FPX1` wire packet back into a `FastProxObject`.
    pub fn unmarshal(bytes: &[u8]) -> WbemResult<Self> {
        if bytes.len() < 4 || &bytes[..4] != b"FPX1" {
            return Err(WbemError::new(
                WBEM_E_INVALID_PARAMETER,
                "invalid fastprox marshal header",
            ));
        }
        let mut cursor = 4usize;
        let namespace = read_str(bytes, &mut cursor)?;
        let class_name = read_str(bytes, &mut cursor)?;
        let relpath = read_str(bytes, &mut cursor)?;
        let count = read_u32(bytes, &mut cursor)? as usize;

        let mut obj = CWbemObject::new(namespace, class_name, relpath);
        for _ in 0..count {
            let name = read_str(bytes, &mut cursor)?;
            let ty_raw = read_u32(bytes, &mut cursor)?;
            let raw_val = read_str(bytes, &mut cursor)?;
            let ty = CimType::from_u32(ty_raw).unwrap_or(CimType::String);
            let coerced = if matches!(ty, CimType::Empty) {
                CimValue::Null
            } else {
                CimValue::String(raw_val)
                    .coerce_to(ty)
                    .unwrap_or(CimValue::Null)
            };
            obj.set_property(name, coerced);
        }
        Ok(Self::from_wbem_object(obj))
    }
}

fn write_str(out: &mut Vec<u8>, s: &str) {
    let b = s.as_bytes();
    out.extend_from_slice(&(b.len() as u32).to_le_bytes());
    out.extend_from_slice(b);
}

fn read_u32(buf: &[u8], cursor: &mut usize) -> WbemResult<u32> {
    if *cursor + 4 > buf.len() {
        return Err(WbemError::new(
            WBEM_E_INVALID_PARAMETER,
            "truncated fastprox buffer",
        ));
    }
    let v = u32::from_le_bytes([
        buf[*cursor],
        buf[*cursor + 1],
        buf[*cursor + 2],
        buf[*cursor + 3],
    ]);
    *cursor += 4;
    Ok(v)
}

fn read_str(buf: &[u8], cursor: &mut usize) -> WbemResult<String> {
    let len = read_u32(buf, cursor)? as usize;
    if *cursor + len > buf.len() {
        return Err(WbemError::new(
            WBEM_E_INVALID_PARAMETER,
            "truncated fastprox string",
        ));
    }
    let s = String::from_utf8(buf[*cursor..*cursor + len].to_vec())
        .map_err(|_| WbemError::new(WBEM_E_INVALID_PARAMETER, "invalid UTF-8 in fastprox"))?;
    *cursor += len;
    Ok(s)
}

/// `IEnumWbemClassObject` cursor returned by `ExecQuery` and `CreateInstanceEnum`.
#[derive(Debug, Clone)]
pub struct EnumWbemClassObject {
    items: Vec<FastProxObject>,
    cursor: usize,
}

impl EnumWbemClassObject {
    pub fn new(items: Vec<FastProxObject>) -> Self {
        Self { items, cursor: 0 }
    }

    pub fn next(&mut self, count: usize) -> (Vec<FastProxObject>, u32) {
        let mut out = Vec::new();
        while out.len() < count && self.cursor < self.items.len() {
            out.push(self.items[self.cursor].clone());
            self.cursor += 1;
        }
        let hr = if out.len() == count {
            WBEM_S_NO_ERROR
        } else {
            WBEM_S_FALSE
        };
        (out, hr)
    }

    pub fn reset(&mut self) -> u32 {
        self.cursor = 0;
        WBEM_S_NO_ERROR
    }

    pub fn skip(&mut self, count: usize) -> u32 {
        if self.cursor + count <= self.items.len() {
            self.cursor += count;
            WBEM_S_NO_ERROR
        } else {
            self.cursor = self.items.len();
            WBEM_S_FALSE
        }
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }
}

// ===========================================================================
// 3. wbemsvc.dll: IWbemServices and built-in Win32_* providers
// ===========================================================================

#[derive(Debug, Clone)]
pub struct WbemServices {
    pub namespace: String,
    classes: BTreeMap<String, Vec<FastProxObject>>,
}

impl WbemServices {
    pub fn new(namespace: impl Into<String>) -> Self {
        Self {
            namespace: namespace.into(),
            classes: BTreeMap::new(),
        }
    }

    pub fn register_instance(&mut self, obj: FastProxObject) {
        let key = obj.inner.class_name.to_ascii_lowercase();
        self.classes.entry(key).or_default().push(obj);
    }

    pub fn create_instance_enum(&self, class_name: &str, _flags: u32) -> WbemResult<EnumWbemClassObject> {
        let key = class_name.to_ascii_lowercase();
        let items = self.classes.get(&key).ok_or_else(|| {
            WbemError::new(
                WBEM_E_INVALID_CLASS,
                format!("class '{class_name}' not found in {}", self.namespace),
            )
        })?;
        Ok(EnumWbemClassObject::new(items.clone()))
    }

    pub fn exec_query(
        &self,
        query_language: &str,
        query: &str,
        _flags: u32,
    ) -> WbemResult<EnumWbemClassObject> {
        if !query_language.eq_ignore_ascii_case("WQL") {
            return Err(WbemError::new(
                WBEM_E_INVALID_QUERY_TYPE,
                format!("unsupported query language '{query_language}'"),
            ));
        }
        let parsed = parse_wql(query)?;
        let key = parsed.from_class.to_ascii_lowercase();
        let instances = self.classes.get(&key).ok_or_else(|| {
            WbemError::new(
                WBEM_E_INVALID_CLASS,
                format!(
                    "class '{}' not found in {}",
                    parsed.from_class, self.namespace
                ),
            )
        })?;

        let mut matched = Vec::new();
        for inst in instances {
            let keep = match &parsed.where_clause {
                Some(expr) => eval_wql_expr(expr, &inst.inner),
                None => true,
            };
            if keep {
                let projected = inst.inner.project(&parsed.columns);
                let mut fpx = FastProxObject::from_wbem_object(projected);
                fpx.class_qualifiers = inst.class_qualifiers.clone();
                matched.push(fpx);
            }
        }
        Ok(EnumWbemClassObject::new(matched))
    }

    pub fn get_object(&self, object_path: &str) -> WbemResult<FastProxObject> {
        let path_norm = object_path.trim();
        // Match by exact relpath first (case-insensitive)
        for instances in self.classes.values() {
            for inst in instances {
                if inst.inner.relpath.eq_ignore_ascii_case(path_norm) {
                    return Ok(inst.clone());
                }
            }
        }
        // Fallback: class name only returns first template instance
        if let Some(instances) = self.classes.get(&path_norm.to_ascii_lowercase()) {
            if let Some(first) = instances.first() {
                return Ok(first.clone());
            }
        }
        Err(WbemError::new(
            WBEM_E_NOT_FOUND,
            format!("object '{object_path}' not found"),
        ))
    }

    pub fn put_instance(&mut self, obj: FastProxObject) -> WbemResult<u32> {
        let key = obj.inner.class_name.to_ascii_lowercase();
        let list = self.classes.entry(key).or_default();
        if let Some(existing) = list
            .iter_mut()
            .find(|i| i.inner.relpath.eq_ignore_ascii_case(&obj.inner.relpath))
        {
            *existing = obj;
        } else {
            list.push(obj);
        }
        Ok(WBEM_S_NO_ERROR)
    }

    pub fn delete_instance(&mut self, relpath: &str) -> WbemResult<u32> {
        for instances in self.classes.values_mut() {
            if let Some(idx) = instances
                .iter()
                .position(|i| i.inner.relpath.eq_ignore_ascii_case(relpath))
            {
                instances.remove(idx);
                return Ok(WBEM_S_NO_ERROR);
            }
        }
        Err(WbemError::new(
            WBEM_E_NOT_FOUND,
            format!("instance '{relpath}' not found"),
        ))
    }
}

fn build_default_cimv2() -> WbemServices {
    let ns = "ROOT\\CIMV2";
    let mut svc = WbemServices::new(ns);

    // Win32_OperatingSystem
    let mut os = CWbemObject::new(ns, "Win32_OperatingSystem", "Win32_OperatingSystem=@");
    os.set_property("Caption", CimValue::String("Microsoft Windows 11 Pro".into()));
    os.set_property("Version", CimValue::String("10.0.22631".into()));
    os.set_property("BuildNumber", CimValue::String("22631".into()));
    os.set_property("OSArchitecture", CimValue::String("64-bit".into()));
    os.set_property("CSName", CimValue::String("VIBEOS-PC".into()));
    os.set_property("SystemDrive", CimValue::String("C:".into()));
    os.set_property("WindowsDirectory", CimValue::String("C:\\Windows".into()));
    os.set_property("TotalVisibleMemorySize", CimValue::UInt64(16_777_216));
    os.set_property("FreePhysicalMemory", CimValue::UInt64(12_582_912));
    os.set_property("OSType", CimValue::UInt16(18)); // WINNT
    os.set_property("ProductType", CimValue::UInt32(1)); // Workstation
    os.set_property("Status", CimValue::String("OK".into()));
    svc.register_instance(FastProxObject::from_wbem_object(os));

    // Win32_Processor
    let mut cpu = CWbemObject::new(ns, "Win32_Processor", "Win32_Processor.DeviceID=\"CPU0\"");
    cpu.set_property("DeviceID", CimValue::String("CPU0".into()));
    cpu.set_property("Name", CimValue::String("vibeOS Virtual x86_64 Processor".into()));
    cpu.set_property("Manufacturer", CimValue::String("AuthenticAMD".into()));
    cpu.set_property("NumberOfCores", CimValue::UInt32(4));
    cpu.set_property("NumberOfLogicalProcessors", CimValue::UInt32(4));
    cpu.set_property("MaxClockSpeed", CimValue::UInt32(3600));
    cpu.set_property("CurrentClockSpeed", CimValue::UInt32(3600));
    cpu.set_property("AddressWidth", CimValue::UInt16(64));
    cpu.set_property("Architecture", CimValue::UInt16(9)); // x64
    cpu.set_property("LoadPercentage", CimValue::UInt16(8));
    svc.register_instance(FastProxObject::from_wbem_object(cpu));

    // Win32_ComputerSystem
    let mut cs = CWbemObject::new(
        ns,
        "Win32_ComputerSystem",
        "Win32_ComputerSystem.Name=\"VIBEOS-PC\"",
    );
    cs.set_property("Name", CimValue::String("VIBEOS-PC".into()));
    cs.set_property("Domain", CimValue::String("WORKGROUP".into()));
    cs.set_property("Manufacturer", CimValue::String("vibeOS Project".into()));
    cs.set_property("Model", CimValue::String("vibeBox Virtual Machine".into()));
    cs.set_property("NumberOfProcessors", CimValue::UInt32(1));
    cs.set_property("NumberOfLogicalProcessors", CimValue::UInt32(4));
    cs.set_property("TotalPhysicalMemory", CimValue::UInt64(17_179_869_184));
    cs.set_property("PartOfDomain", CimValue::Boolean(false));
    cs.set_property("UserName", CimValue::String("VIBEOS-PC\\User".into()));
    svc.register_instance(FastProxObject::from_wbem_object(cs));

    // Win32_VideoController
    let mut gpu = CWbemObject::new(
        ns,
        "Win32_VideoController",
        "Win32_VideoController.DeviceID=\"VideoController1\"",
    );
    gpu.set_property("DeviceID", CimValue::String("VideoController1".into()));
    gpu.set_property("Name", CimValue::String("vibeOS WDDM Display Adapter".into()));
    gpu.set_property("AdapterCompatibility", CimValue::String("vibeOS".into()));
    gpu.set_property("AdapterRAM", CimValue::UInt32(1_073_741_824));
    gpu.set_property("CurrentHorizontalResolution", CimValue::UInt32(1920));
    gpu.set_property("CurrentVerticalResolution", CimValue::UInt32(1080));
    gpu.set_property("CurrentBitsPerPixel", CimValue::UInt32(32));
    gpu.set_property("CurrentRefreshRate", CimValue::UInt32(60));
    gpu.set_property("DriverVersion", CimValue::String("10.0.22631.1".into()));
    gpu.set_property("Status", CimValue::String("OK".into()));
    svc.register_instance(FastProxObject::from_wbem_object(gpu));

    // Win32_DiskDrive
    let mut disk = CWbemObject::new(
        ns,
        "Win32_DiskDrive",
        "Win32_DiskDrive.DeviceID=\"\\\\\\\\.\\\\PHYSICALDRIVE0\"",
    );
    disk.set_property("DeviceID", CimValue::String("\\\\.\\PHYSICALDRIVE0".into()));
    disk.set_property("Index", CimValue::UInt32(0));
    disk.set_property("Model", CimValue::String("vibeOS Virtual NVMe Disk".into()));
    disk.set_property("InterfaceType", CimValue::String("SCSI".into()));
    disk.set_property("MediaType", CimValue::String("Fixed hard disk media".into()));
    disk.set_property("Size", CimValue::UInt64(68_719_476_736));
    disk.set_property("Partitions", CimValue::UInt32(2));
    disk.set_property("BytesPerSector", CimValue::UInt32(512));
    disk.set_property("Status", CimValue::String("OK".into()));
    svc.register_instance(FastProxObject::from_wbem_object(disk));

    // Win32_NetworkAdapter
    let mut nic = CWbemObject::new(
        ns,
        "Win32_NetworkAdapter",
        "Win32_NetworkAdapter.DeviceID=\"1\"",
    );
    nic.set_property("DeviceID", CimValue::String("1".into()));
    nic.set_property("Index", CimValue::UInt32(1));
    nic.set_property("Name", CimValue::String("vibeOS VirtIO Ethernet Adapter".into()));
    nic.set_property("NetConnectionID", CimValue::String("Ethernet".into()));
    nic.set_property("MACAddress", CimValue::String("52:54:00:12:34:56".into()));
    nic.set_property("AdapterType", CimValue::String("Ethernet 802.3".into()));
    nic.set_property("NetEnabled", CimValue::Boolean(true));
    nic.set_property("PhysicalAdapter", CimValue::Boolean(true));
    nic.set_property("Speed", CimValue::UInt64(1_000_000_000));
    nic.set_property("NetConnectionStatus", CimValue::UInt16(2)); // Connected
    svc.register_instance(FastProxObject::from_wbem_object(nic));

    svc
}

fn build_default_root_wmi() -> WbemServices {
    let ns = "ROOT\\WMI";
    let mut svc = WbemServices::new(ns);

    let mut thermal = CWbemObject::new(
        ns,
        "MSAcpi_ThermalZoneTemperature",
        "MSAcpi_ThermalZoneTemperature.InstanceName=\"ACPI\\ThermalZone\\TZ00_0\"",
    );
    thermal.set_property("Active", CimValue::Boolean(true));
    thermal.set_property("CurrentTemperature", CimValue::UInt32(3132)); // 40.0 C in tenths of Kelvin
    thermal.set_property("CriticalTripPoint", CimValue::UInt32(3782));
    svc.register_instance(FastProxObject::from_wbem_object(thermal));

    let mut batt = CWbemObject::new(
        ns,
        "BatteryStatus",
        "BatteryStatus.InstanceName=\"ACPI\\PNP0C0A\\0\"",
    );
    batt.set_property("Active", CimValue::Boolean(true));
    batt.set_property("PowerOnline", CimValue::Boolean(true));
    batt.set_property("Charging", CimValue::Boolean(false));
    batt.set_property("Discharging", CimValue::Boolean(false));
    batt.set_property("RemainingCapacity", CimValue::UInt32(50_000));
    svc.register_instance(FastProxObject::from_wbem_object(batt));

    svc
}

fn build_default_security_center2() -> WbemServices {
    let ns = "ROOT\\SecurityCenter2";
    let mut svc = WbemServices::new(ns);

    let mut av = CWbemObject::new(
        ns,
        "AntiVirusProduct",
        "AntiVirusProduct.instanceGuid=\"{D68DDC3A-831F-4fae-9E44-DA132C1ACF46}\"",
    );
    av.set_property("displayName", CimValue::String("Windows Defender".into()));
    av.set_property(
        "instanceGuid",
        CimValue::String("{D68DDC3A-831F-4fae-9E44-DA132C1ACF46}".into()),
    );
    av.set_property("productState", CimValue::UInt32(397_568)); // Enabled, up to date
    svc.register_instance(FastProxObject::from_wbem_object(av));

    let mut fw = CWbemObject::new(
        ns,
        "FirewallProduct",
        "FirewallProduct.instanceGuid=\"{E1234567-89AB-CDEF-0123-456789ABCDEF}\"",
    );
    fw.set_property("displayName", CimValue::String("Windows Firewall".into()));
    fw.set_property("productState", CimValue::UInt32(266_240));
    svc.register_instance(FastProxObject::from_wbem_object(fw));

    svc
}

// ===========================================================================
// 4. wbemprox.dll: CLSID_WbemLocator and IWbemLocator::ConnectServer
// ===========================================================================

fn normalize_namespace(raw: &str) -> String {
    let mut s = raw.trim().replace('/', "\\");
    if let Some(rest) = s.strip_prefix("\\\\") {
        // Strip machine prefix (e.g. `\\.\ROOT\CIMV2` or `\\localhost\ROOT\CIMV2`)
        if let Some(idx) = rest.find('\\') {
            s = rest[idx + 1..].to_string();
        }
    }
    s.trim_start_matches('\\').to_ascii_uppercase()
}

/// `IWbemLocator` implementation (`wbemprox.dll`).
#[derive(Debug, Clone)]
pub struct WbemLocator {
    namespaces: BTreeMap<String, WbemServices>,
}

impl Default for WbemLocator {
    fn default() -> Self {
        Self::new()
    }
}

impl WbemLocator {
    pub fn new() -> Self {
        let mut namespaces = BTreeMap::new();
        namespaces.insert("ROOT\\CIMV2".to_string(), build_default_cimv2());
        namespaces.insert("ROOT\\WMI".to_string(), build_default_root_wmi());
        namespaces.insert(
            "ROOT\\SECURITYCENTER2".to_string(),
            build_default_security_center2(),
        );
        Self { namespaces }
    }

    pub fn clsid() -> &'static str {
        CLSID_WBEM_LOCATOR
    }

    pub fn register_namespace(&mut self, svc: WbemServices) {
        let key = normalize_namespace(&svc.namespace);
        self.namespaces.insert(key, svc);
    }

    pub fn connect_server(
        &self,
        network_resource: &str,
        _user: Option<&str>,
        _password: Option<&str>,
        _locale: Option<&str>,
        _security_flags: u32,
        _authority: Option<&str>,
    ) -> WbemResult<&WbemServices> {
        let key = normalize_namespace(network_resource);
        self.namespaces.get(&key).ok_or_else(|| {
            WbemError::new(
                WBEM_E_INVALID_NAMESPACE,
                format!("WMI namespace '{network_resource}' not found"),
            )
        })
    }

    pub fn connect_server_mut(&mut self, network_resource: &str) -> WbemResult<&mut WbemServices> {
        let key = normalize_namespace(network_resource);
        self.namespaces.get_mut(&key).ok_or_else(|| {
            WbemError::new(
                WBEM_E_INVALID_NAMESPACE,
                format!("WMI namespace '{network_resource}' not found"),
            )
        })
    }

    pub fn list_namespaces(&self) -> Vec<String> {
        self.namespaces
            .values()
            .map(|s| s.namespace.clone())
            .collect()
    }
}
