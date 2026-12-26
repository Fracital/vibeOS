//! Pocket Excel (`pxl`) grid storage, CSV parser, and formula evaluator.

pub const PXL_MAX_ROWS: usize = 64;
pub const PXL_MAX_COLS: usize = 16;

pub struct PxlSheet {
    pub cells: [f64; PXL_MAX_ROWS * PXL_MAX_COLS],
}

impl PxlSheet {
    pub const fn new() -> Self {
        Self {
            cells: [0.0; PXL_MAX_ROWS * PXL_MAX_COLS],
        }
    }

    pub fn clear(&mut self) {
        let mut i = 0;
        while i < self.cells.len() {
            self.cells[i] = 0.0;
            i += 1;
        }
    }

    #[inline]
    pub fn set(&mut self, row: usize, col: usize, val: f64) -> bool {
        if row < PXL_MAX_ROWS && col < PXL_MAX_COLS {
            self.cells[row * PXL_MAX_COLS + col] = val;
            true
        } else {
            false
        }
    }

    #[inline]
    pub fn get(&self, row: usize, col: usize) -> f64 {
        if row < PXL_MAX_ROWS && col < PXL_MAX_COLS {
            self.cells[row * PXL_MAX_COLS + col]
        } else {
            0.0
        }
    }
}

fn parse_cell_ref(s: &[u8]) -> Option<((usize, usize), usize)> {
    if s.is_empty() {
        return None;
    }
    let c0 = s[0] | 0x20;
    if !(b'a'..=b'z').contains(&c0) {
        return None;
    }
    let col = (c0 - b'a') as usize;
    if col >= PXL_MAX_COLS {
        return None;
    }
    let mut i = 1;
    let mut row = 0usize;
    let mut has_digit = false;
    while i < s.len() && s[i].is_ascii_digit() {
        has_digit = true;
        row = row.saturating_mul(10).saturating_add((s[i] - b'0') as usize);
        i += 1;
    }
    if !has_digit || row == 0 || row > PXL_MAX_ROWS {
        return None;
    }
    Some(((row - 1, col), i))
}

fn skip_ws(s: &[u8], mut i: usize) -> usize {
    while i < s.len() && (s[i] == b' ' || s[i] == b'\t') {
        i += 1;
    }
    i
}

fn eq_ci(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if (a[i] | 0x20) != (b[i] | 0x20) {
            return false;
        }
        i += 1;
    }
    true
}

struct Parser<'a> {
    src: &'a [u8],
    pos: usize,
    sheet: &'a PxlSheet,
    ok: bool,
}

impl<'a> Parser<'a> {
    fn parse_expr(&mut self) -> f64 {
        let mut lhs = self.parse_term();
        loop {
            self.pos = skip_ws(self.src, self.pos);
            if self.pos >= self.src.len() {
                break;
            }
            match self.src[self.pos] {
                b'+' => {
                    self.pos += 1;
                    lhs += self.parse_term();
                }
                b'-' => {
                    self.pos += 1;
                    lhs -= self.parse_term();
                }
                _ => break,
            }
        }
        lhs
    }

    fn parse_term(&mut self) -> f64 {
        let mut lhs = self.parse_unary();
        loop {
            self.pos = skip_ws(self.src, self.pos);
            if self.pos >= self.src.len() {
                break;
            }
            match self.src[self.pos] {
                b'*' => {
                    self.pos += 1;
                    lhs *= self.parse_unary();
                }
                b'/' => {
                    self.pos += 1;
                    let rhs = self.parse_unary();
                    if rhs == 0.0 {
                        self.ok = false;
                        return 0.0;
                    }
                    lhs /= rhs;
                }
                _ => break,
            }
        }
        lhs
    }

    fn parse_unary(&mut self) -> f64 {
        self.pos = skip_ws(self.src, self.pos);
        if self.pos < self.src.len() && self.src[self.pos] == b'-' {
            self.pos += 1;
            return -self.parse_unary();
        }
        if self.pos < self.src.len() && self.src[self.pos] == b'+' {
            self.pos += 1;
            return self.parse_unary();
        }
        self.parse_primary()
    }

    fn parse_range_or_args(&mut self, func: &[u8]) -> f64 {
        // Expect '(' already consumed.
        let mut vals = [0.0f64; 64];
        let mut count = 0usize;
        loop {
            self.pos = skip_ws(self.src, self.pos);
            if self.pos >= self.src.len() {
                self.ok = false;
                return 0.0;
            }
            if self.src[self.pos] == b')' {
                self.pos += 1;
                break;
            }
            // Check for A1:B3 range
            if let Some(((r1, c1), n1)) = parse_cell_ref(&self.src[self.pos..]) {
                let after = skip_ws(self.src, self.pos + n1);
                if after < self.src.len() && self.src[after] == b':' {
                    if let Some(((r2, c2), n2)) = parse_cell_ref(&self.src[after + 1..]) {
                        let rlo = r1.min(r2);
                        let rhi = r1.max(r2);
                        let clo = c1.min(c2);
                        let chi = c1.max(c2);
                        let mut r = rlo;
                        while r <= rhi {
                            let mut c = clo;
                            while c <= chi {
                                if count < vals.len() {
                                    vals[count] = self.sheet.get(r, c);
                                    count += 1;
                                }
                                c += 1;
                            }
                            r += 1;
                        }
                        self.pos = after + 1 + n2;
                    } else {
                        self.ok = false;
                        return 0.0;
                    }
                } else {
                    let v = self.parse_expr();
                    if count < vals.len() {
                        vals[count] = v;
                        count += 1;
                    }
                }
            } else {
                let v = self.parse_expr();
                if count < vals.len() {
                    vals[count] = v;
                    count += 1;
                }
            }
            self.pos = skip_ws(self.src, self.pos);
            if self.pos < self.src.len() && self.src[self.pos] == b',' {
                self.pos += 1;
            } else if self.pos < self.src.len() && self.src[self.pos] == b')' {
                self.pos += 1;
                break;
            }
        }

        if eq_ci(func, b"sum") {
            let mut acc = 0.0;
            let mut i = 0;
            while i < count {
                acc += vals[i];
                i += 1;
            }
            acc
        } else if eq_ci(func, b"avg") || eq_ci(func, b"average") {
            if count == 0 {
                return 0.0;
            }
            let mut acc = 0.0;
            let mut i = 0;
            while i < count {
                acc += vals[i];
                i += 1;
            }
            acc / (count as f64)
        } else if eq_ci(func, b"min") {
            if count == 0 {
                return 0.0;
            }
            let mut m = vals[0];
            let mut i = 1;
            while i < count {
                if vals[i] < m {
                    m = vals[i];
                }
                i += 1;
            }
            m
        } else if eq_ci(func, b"max") {
            if count == 0 {
                return 0.0;
            }
            let mut m = vals[0];
            let mut i = 1;
            while i < count {
                if vals[i] > m {
                    m = vals[i];
                }
                i += 1;
            }
            m
        } else if eq_ci(func, b"count") {
            count as f64
        } else if eq_ci(func, b"abs") {
            if count >= 1 { vals[0].abs() } else { 0.0 }
        } else if eq_ci(func, b"if") {
            if count >= 3 {
                if vals[0] != 0.0 { vals[1] } else { vals[2] }
            } else {
                self.ok = false;
                0.0
            }
        } else {
            self.ok = false;
            0.0
        }
    }

    fn parse_primary(&mut self) -> f64 {
        self.pos = skip_ws(self.src, self.pos);
        if self.pos >= self.src.len() {
            self.ok = false;
            return 0.0;
        }
        let b = self.src[self.pos];
        if b == b'(' {
            self.pos += 1;
            let v = self.parse_expr();
            self.pos = skip_ws(self.src, self.pos);
            if self.pos < self.src.len() && self.src[self.pos] == b')' {
                self.pos += 1;
            } else {
                self.ok = false;
            }
            return v;
        }
        if b.is_ascii_digit() || b == b'.' {
            let start = self.pos;
            let mut int_part = 0.0f64;
            while self.pos < self.src.len() && self.src[self.pos].is_ascii_digit() {
                int_part = int_part * 10.0 + ((self.src[self.pos] - b'0') as f64);
                self.pos += 1;
            }
            if self.pos < self.src.len() && self.src[self.pos] == b'.' {
                self.pos += 1;
                let mut frac = 0.1f64;
                while self.pos < self.src.len() && self.src[self.pos].is_ascii_digit() {
                    int_part += ((self.src[self.pos] - b'0') as f64) * frac;
                    frac *= 0.1;
                    self.pos += 1;
                }
            }
            if self.pos == start {
                self.ok = false;
            }
            return int_part;
        }
        if b.is_ascii_alphabetic() {
            let start = self.pos;
            while self.pos < self.src.len() && self.src[self.pos].is_ascii_alphabetic() {
                self.pos += 1;
            }
            let ident = &self.src[start..self.pos];
            let next = skip_ws(self.src, self.pos);
            if next < self.src.len() && self.src[next] == b'(' {
                self.pos = next + 1;
                return self.parse_range_or_args(ident);
            }
            // Cell reference
            if let Some(((r, c), n)) = parse_cell_ref(&self.src[start..]) {
                self.pos = start + n;
                return self.sheet.get(r, c);
            }
            self.ok = false;
            return 0.0;
        }
        self.ok = false;
        0.0
    }
}

/// Evaluate a Pocket Excel formula string (optional leading `=`).
pub fn eval_formula(sheet: &PxlSheet, formula: &[u8]) -> Option<f64> {
    let mut start = skip_ws(formula, 0);
    if start < formula.len() && formula[start] == b'=' {
        start += 1;
    }
    let mut p = Parser {
        src: formula,
        pos: start,
        sheet,
        ok: true,
    };
    let val = p.parse_expr();
    if p.ok { Some(val) } else { None }
}

/// Load a CSV buffer of numeric values into `sheet`, returning the number of cells loaded.
pub fn load_csv(sheet: &mut PxlSheet, csv: &[u8]) -> u32 {
    sheet.clear();
    let mut row = 0usize;
    let mut col = 0usize;
    let mut i = 0usize;
    let mut loaded = 0u32;
    while i < csv.len() && row < PXL_MAX_ROWS {
        let start = i;
        while i < csv.len() && csv[i] != b',' && csv[i] != b'\n' && csv[i] != b'\r' {
            i += 1;
        }
        let field = &csv[start..i];
        let fstart = skip_ws(field, 0);
        if fstart < field.len() && col < PXL_MAX_COLS {
            if let Some(v) = eval_formula(sheet, &field[fstart..]) {
                sheet.set(row, col, v);
                loaded += 1;
            }
        }
        if i < csv.len() && csv[i] == b',' {
            col += 1;
            i += 1;
        } else {
            row += 1;
            col = 0;
            if i < csv.len() && csv[i] == b'\r' {
                i += 1;
            }
            if i < csv.len() && csv[i] == b'\n' {
                i += 1;
            }
        }
    }
    loaded
}
