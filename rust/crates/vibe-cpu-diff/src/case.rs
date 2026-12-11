//! A test case (code bytes plus input state) and the machine state recorded after each
//! instruction, with the JSON shapes src/dos/cpuDiffHarness.ts reads and writes.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

use crate::prng::mulberry_fill;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Page {
    pub addr: u64,
    pub seed: u32,
    /// (offset, bytes) written over the generated content: code bytes and operand edge values
    pub overlays: Vec<(u16, Vec<u8>)>,
}

impl Page {
    pub fn bytes(&self) -> Vec<u8> {
        let mut b = vec![0u8; 4096];
        mulberry_fill(self.seed, &mut b);
        for (off, data) in &self.overlays {
            let o = *off as usize;
            let end = (o + data.len()).min(4096);
            b[o..end].copy_from_slice(&data[..end - o]);
        }
        b
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FpuIn {
    pub cw: u16,
    pub sw: u16,
    /// abridged tag byte: bit p set when physical register p holds a value
    pub tw: u8,
    /// ST(0)..ST(7) as f64 bit patterns
    pub st: [u64; 8],
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Case {
    pub id: u64,
    pub mode: u8,
    pub code: Vec<u8>,
    /// instruction count of `code` (also the number of reference steps)
    pub n: u32,
    pub rip: u64,
    pub rflags: u64,
    pub gpr: [u64; 16],
    pub fs_base: u64,
    pub gs_base: u64,
    /// 16 registers x 32 bytes (ymm); None when the case does not touch vector state
    pub vec: Option<Vec<u8>>,
    pub mxcsr: u32,
    pub fpu: Option<FpuIn>,
    pub mm: Option<[u64; 8]>,
    pub pages: Vec<Page>,
    /// what to compare beyond integer state: v = vector, f = x87, m = mmx
    pub cmp: String,
    /// iced-x86 Code name of each instruction, for grouping and masks
    pub codes: Vec<String>,
    pub seed: u32,
    /// demand paging allowed (real code whose addresses are not steered)
    pub demand: bool,
    pub source: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct FpuOut {
    pub cw: u16,
    pub sw: u16,
    pub tw: u8,
    /// ST(i) as 80-bit values, little endian
    pub st: Vec<[u8; 10]>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct State {
    pub rip: u64,
    pub rflags: u64,
    pub gpr: Vec<u64>,
    pub sreg: [u16; 6],
    pub vec: Option<Vec<u8>>,
    pub mxcsr: Option<u32>,
    pub fpu: Option<FpuOut>,
    pub mm: Option<[u64; 8]>,
    /// bytes changed by this instruction: linear address -> new value
    pub mem: BTreeMap<u64, u8>,
    /// exception vector, or 0x100 | n for a software interrupt the harness intercepted
    pub fault: Option<u32>,
    pub msg: Option<String>,
}

pub fn hex(b: &[u8]) -> String {
    let mut s = String::with_capacity(b.len() * 2);
    for x in b {
        s.push_str(&format!("{x:02x}"));
    }
    s
}

pub fn unhex(s: &str) -> Vec<u8> {
    (0..s.len() / 2).map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap_or(0)).collect()
}

fn h64(v: u64) -> String {
    format!("{v:x}")
}

fn p64(v: &Value) -> u64 {
    v.as_str().and_then(|s| u64::from_str_radix(s, 16).ok()).unwrap_or(0)
}

impl Case {
    pub fn code_end(&self) -> u64 {
        self.rip + self.code.len() as u64
    }

    /// JSON line for the harness. `engine` is "x64" or "c16".
    pub fn to_harness(&self, engine: &str, jit: bool) -> String {
        let ngpr = if self.mode == 64 { 16 } else { 8 };
        let mut v = json!({
            "id": self.id,
            "eng": engine,
            "mode": self.mode,
            "jit": if jit { 1 } else { 0 },
            "n": self.n,
            "rip": h64(self.rip),
            "fl": h64(self.rflags),
            "g": self.gpr[..ngpr].iter().map(|g| h64(*g)).collect::<Vec<_>>(),
            "p": self.pages.iter().map(|p| json!({
                "a": h64(p.addr),
                "s": p.seed,
                "w": p.overlays.iter().map(|(o, d)| json!([o, hex(d)])).collect::<Vec<_>>(),
            })).collect::<Vec<_>>(),
            "cmp": self.cmp,
        });
        if self.mode == 64 {
            v["fsb"] = json!(h64(self.fs_base));
            v["gsb"] = json!(h64(self.gs_base));
        }
        if let Some(x) = &self.vec {
            v["x"] = json!(hex(x));
            v["mx"] = json!(format!("{:x}", self.mxcsr));
        }
        if let Some(f) = &self.fpu {
            v["f"] = json!({
                "cw": f.cw, "sw": f.sw, "tw": f.tw,
                "st": f.st.iter().map(|s| format!("{s:016x}")).collect::<Vec<_>>(),
            });
        }
        if let Some(mm) = &self.mm {
            let mut b = Vec::with_capacity(64);
            for m in mm {
                b.extend_from_slice(&m.to_le_bytes());
            }
            v["mm"] = json!(hex(&b));
        }
        v.to_string()
    }
}

pub struct HarnessResult {
    pub id: u64,
    pub states: Vec<State>,
    pub err: Option<String>,
    pub jit_ins: Option<u64>,
}

pub fn parse_harness(line: &str) -> Option<HarnessResult> {
    let v: Value = serde_json::from_str(line).ok()?;
    let id = v["id"].as_u64()?;
    let mut states = Vec::new();
    for s in v["s"].as_array().into_iter().flatten() {
        let mut st = State {
            rip: p64(&s["rip"]),
            rflags: p64(&s["fl"]),
            gpr: s["g"].as_array().map(|a| a.iter().map(p64).collect()).unwrap_or_default(),
            ..Default::default()
        };
        if let Some(sg) = s["sg"].as_array() {
            for (i, x) in sg.iter().take(6).enumerate() {
                st.sreg[i] = x.as_u64().unwrap_or(0) as u16;
            }
        }
        if let Some(x) = s["x"].as_str() {
            st.vec = Some(unhex(x));
        }
        if let Some(mx) = s["mx"].as_str() {
            st.mxcsr = u32::from_str_radix(mx, 16).ok();
        }
        if s["f"].is_object() {
            let f = &s["f"];
            let mut out = FpuOut {
                cw: f["cw"].as_u64().unwrap_or(0) as u16,
                sw: f["sw"].as_u64().unwrap_or(0) as u16,
                tw: f["tw"].as_u64().unwrap_or(0) as u8,
                st: Vec::new(),
            };
            for x in f["st"].as_array().into_iter().flatten() {
                // harness prints 80-bit values big endian
                let be = unhex(x.as_str().unwrap_or(""));
                let mut le = [0u8; 10];
                for i in 0..10.min(be.len()) {
                    le[i] = be[be.len() - 1 - i];
                }
                out.st.push(le);
            }
            st.fpu = Some(out);
        }
        if let Some(mm) = s["mm"].as_str() {
            let b = unhex(mm);
            let mut m = [0u64; 8];
            for (i, c) in b.chunks(8).take(8).enumerate() {
                m[i] = u64::from_le_bytes(c.try_into().unwrap_or([0; 8]));
            }
            st.mm = Some(m);
        }
        for w in s["m"].as_array().into_iter().flatten() {
            let addr = p64(&w[0]);
            for (i, b) in unhex(w[1].as_str().unwrap_or("")).into_iter().enumerate() {
                st.mem.insert(addr + i as u64, b);
            }
        }
        st.fault = s["e"].as_u64().map(|e| e as u32);
        st.msg = s["msg"].as_str().map(|m| m.to_string());
        states.push(st);
    }
    Some(HarnessResult {
        id,
        states,
        err: v["err"].as_str().map(|s| s.to_string()),
        jit_ins: v["jit"].as_u64(),
    })
}

/// Exact conversion of an f64 bit pattern to the x87 80-bit format (little endian).
pub fn f64_to_f80(bits: u64) -> [u8; 10] {
    let sign = (bits >> 63) as u16;
    let exp = ((bits >> 52) & 0x7FF) as i32;
    let frac = bits & 0x000F_FFFF_FFFF_FFFF;
    let (e80, m80): (u16, u64) = if exp == 0 {
        if frac == 0 {
            (0, 0)
        } else {
            // denormal f64: normalize into the wider exponent range
            let lz = frac.leading_zeros() as i32 - 11;
            let m = frac << (lz + 11);
            ((1 - 1023 + 16383 - lz) as u16, m)
        }
    } else if exp == 0x7FF {
        (0x7FFF, (1u64 << 63) | (frac << 11))
    } else {
        ((exp - 1023 + 16383) as u16, (1u64 << 63) | (frac << 11))
    };
    let mut out = [0u8; 10];
    out[..8].copy_from_slice(&m80.to_le_bytes());
    out[8..].copy_from_slice(&(e80 | (sign << 15)).to_le_bytes());
    out
}

/// Round an 80-bit value to f64 (nearest even); used to tell precision loss from wrong results.
pub fn f80_to_f64(b: &[u8; 10]) -> f64 {
    let m = u64::from_le_bytes(b[..8].try_into().unwrap());
    let se = u16::from_le_bytes([b[8], b[9]]);
    let sign = if se & 0x8000 != 0 { -1.0 } else { 1.0 };
    let e = (se & 0x7FFF) as i32;
    if e == 0 && m == 0 {
        return sign * 0.0;
    }
    if e == 0x7FFF {
        return if m << 1 == 0 { sign * f64::INFINITY } else { f64::NAN };
    }
    sign * ((m as f64) * 2f64.powi(-63)) * 2f64.powi(e - 16383)
}
