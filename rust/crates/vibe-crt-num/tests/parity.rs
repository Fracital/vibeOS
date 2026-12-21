//! Parity against tests/golden.tsv, generated from the TypeScript originals by gen-golden.mjs.
use vibe_crt_num::*;

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len() / 2).map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap()).collect()
}

#[test]
fn golden_parity() {
    let text = include_str!("golden.tsv");
    let (mut pass, mut fail) = ([0u32; 3], [0u32; 3]);
    for line in text.lines() {
        let f: Vec<&str> = line.split('\t').collect();
        let ok;
        let slot;
        match f[0] {
            "I" => {
                slot = 0;
                let s = unhex(f[1]);
                let r = parse_int_kind(&s, f[2].parse().unwrap(), f[3].parse().unwrap());
                ok = (r.value as u64).to_string() == f[4]
                    && r.end.to_string() == f[5]
                    && (r.overflow as u8).to_string() == f[6];
            }
            "F" => {
                slot = 1;
                let s = unhex(f[1]);
                let r = parse_float(&s);
                let v = if r.value.is_nan() { "nan".to_string() } else { r.value.to_bits().to_string() };
                ok = v == f[4] && r.end.to_string() == f[5] && (r.overflow as u8).to_string() == f[6];
            }
            _ => {
                slot = 2;
                let raw: u64 = f[1].parse().unwrap();
                let signed = f[3] == "1";
                let v = if signed { raw as i64 as i128 } else { raw as i128 };
                ok = format_int_radix(v, f[2].parse().unwrap(), signed).into_bytes() == unhex(f[4]);
            }
        }
        if ok { pass[slot] += 1 } else {
            fail[slot] += 1;
            eprintln!("MISMATCH {line}");
        }
    }
    eprintln!("strtoint {}/{}, strtod {}/{}, itoa {}/{}", pass[0], pass[0] + fail[0], pass[1], pass[1] + fail[1], pass[2], pass[2] + fail[2]);
    assert_eq!(fail, [0, 0, 0]);
    assert!(pass[0] >= 20 && pass[1] >= 20 && pass[2] >= 20);
}

#[test]
fn spot_checks() {
    assert_eq!(parse_int_kind(b"  -17", 10, 0).value, -17);
    assert_eq!(parse_int_kind(b"0xFF", 0, 1).value, 255);
    assert_eq!(parse_float(b"3.5e2x").end, 5);
}
