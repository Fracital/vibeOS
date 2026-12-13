use super::{AdminEnv, CertEntry, CliOutput};

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = data.to_vec();
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 64];
    for chunk in padded.chunks_exact(64) {
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let mut a = h[0];
        let mut b = h[1];
        let mut c = h[2];
        let mut d = h[3];
        let mut e = h[4];
        let mut f = h[5];
        let mut g = h[6];
        let mut hh = h[7];

        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

pub fn sha1_bytes(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = data.to_vec();
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 80];
    for chunk in padded.chunks_exact(64) {
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }

        let mut a = h[0];
        let mut b = h[1];
        let mut c = h[2];
        let mut d = h[3];
        let mut e = h[4];

        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5a827999u32),
                20..=39 => (b ^ c ^ d, 0x6ed9eba1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8f1bbcdcu32),
                _ => (b ^ c ^ d, 0xca62c1d6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }

    let mut out = [0u8; 20];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

const MD5_S: [u32; 64] = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9,
    14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15,
    21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K: [u32; 64] = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];

pub fn md5_bytes(data: &[u8]) -> [u8; 16] {
    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = data.to_vec();
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_le_bytes());

    let mut m = [0u32; 16];
    for chunk in padded.chunks_exact(64) {
        for i in 0..16 {
            m[i] = u32::from_le_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }

        let mut a = a0;
        let mut b = b0;
        let mut c = c0;
        let mut d = d0;

        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let f_val = f
                .wrapping_add(a)
                .wrapping_add(MD5_K[i])
                .wrapping_add(m[g]);
            a = d;
            d = c;
            c = b;
            b = b.wrapping_add(f_val.rotate_left(MD5_S[i]));
        }

        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

pub fn to_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0x0f) as usize] as char);
    }
    s
}

pub fn sha256_hex(data: &[u8]) -> String {
    to_hex(&sha256_bytes(data))
}

pub fn sha1_hex(data: &[u8]) -> String {
    to_hex(&sha1_bytes(data))
}

pub fn md5_hex(data: &[u8]) -> String {
    to_hex(&md5_bytes(data))
}

const B64_CHARS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn base64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut i = 0;
    while i < input.len() {
        let b0 = input[i] as u32;
        let b1 = if i + 1 < input.len() {
            input[i + 1] as u32
        } else {
            0
        };
        let b2 = if i + 2 < input.len() {
            input[i + 2] as u32
        } else {
            0
        };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_CHARS[((triple >> 18) & 0x3f) as usize] as char);
        out.push(B64_CHARS[((triple >> 12) & 0x3f) as usize] as char);
        if i + 1 < input.len() {
            out.push(B64_CHARS[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < input.len() {
            out.push(B64_CHARS[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

pub fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut vals = Vec::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            vals.push(64u8);
            continue;
        }
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err(format!("Invalid Base64 character: 0x{:02x}", b)),
        };
        vals.push(v);
    }
    if vals.len() % 4 != 0 {
        return Err("Invalid Base64 length".to_string());
    }
    let mut out = Vec::with_capacity((vals.len() / 4) * 3);
    for chunk in vals.chunks_exact(4) {
        let a = chunk[0] as u32;
        let b = chunk[1] as u32;
        let c = chunk[2];
        let d = chunk[3];
        if a == 64 || b == 64 {
            return Err("Invalid Base64 padding".to_string());
        }
        out.push(((a << 2) | (b >> 4)) as u8);
        if c != 64 {
            out.push((((b & 0x0f) << 4) | ((c as u32) >> 2)) as u8);
            if d != 64 {
                out.push(((((c as u32) & 0x03) << 6) | (d as u32)) as u8);
            }
        }
    }
    Ok(out)
}

fn format_pem_block(b64: &str) -> String {
    let mut out = String::from("-----BEGIN CERTIFICATE-----\r\n");
    let bytes = b64.as_bytes();
    let mut idx = 0;
    while idx < bytes.len() {
        let end = (idx + 64).min(bytes.len());
        if let Ok(slice) = std::str::from_utf8(&bytes[idx..end]) {
            out.push_str(slice);
            out.push_str("\r\n");
        }
        idx = end;
    }
    out.push_str("-----END CERTIFICATE-----\r\n");
    out
}

fn strip_pem_headers(text: &str) -> String {
    let mut body = String::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("-----BEGIN ") || trimmed.starts_with("-----END ") {
            continue;
        }
        body.push_str(trimmed);
    }
    body
}

pub fn run_certutil(env: &mut AdminEnv, args: &[&str]) -> CliOutput {
    if args.is_empty() {
        return CliOutput::err(
            1,
            "Usage: certutil -hashfile <file> [MD5|SHA1|SHA256] | -encode <in> <out> | -decode <in> <out> | -store [store]"
                .to_string(),
        );
    }

    let verb = args[0].to_ascii_lowercase();
    match verb.as_str() {
        "-hashfile" => {
            if args.len() < 2 {
                return CliOutput::err(
                    1,
                    "CertUtil: -hashfile command FAILED: 0x80070057 (WIN32: 87 ERROR_INVALID_PARAMETER)\n"
                        .to_string(),
                );
            }
            let path = env.resolve_path(args[1]);
            let alg = args.get(2).copied().unwrap_or("SHA1").to_ascii_uppercase();
            let Some(data) = env.vfs.read_file(&path) else {
                return CliOutput::err(
                    2,
                    format!(
                        "CertUtil: -hashfile command FAILED: 0x80070002 (WIN32: 2 ERROR_FILE_NOT_FOUND)\nCertUtil: The system cannot find the file specified.: {}\n",
                        path
                    ),
                );
            };
            let digest = match alg.as_str() {
                "SHA256" => sha256_hex(data),
                "SHA1" => sha1_hex(data),
                "MD5" => md5_hex(data),
                other => {
                    return CliOutput::err(
                        1,
                        format!(
                            "CertUtil: -hashfile command FAILED: Unsupported algorithm {}\n",
                            other
                        ),
                    );
                }
            };
            CliOutput::ok(format!(
                "{} hash of {}:\n{}\nCertUtil: -hashfile command completed successfully.\n",
                alg, path, digest
            ))
        }
        "-encode" => {
            if args.len() < 3 {
                return CliOutput::err(
                    1,
                    "CertUtil: -encode requires <InFile> <OutFile>\n".to_string(),
                );
            }
            let in_path = env.resolve_path(args[1]);
            let out_path = env.resolve_path(args[2]);
            let Some(data) = env.vfs.read_file(&in_path).map(|b| b.to_vec()) else {
                return CliOutput::err(
                    2,
                    format!("CertUtil: -encode FAILED: cannot find {}\n", in_path),
                );
            };
            let encoded = format_pem_block(&base64_encode(&data));
            env.vfs.write_file(&out_path, encoded.as_bytes());
            CliOutput::ok(format!(
                "Input Length = {}\nOutput Length = {}\nCertUtil: -encode command completed successfully.\n",
                data.len(),
                encoded.len()
            ))
        }
        "-decode" => {
            if args.len() < 3 {
                return CliOutput::err(
                    1,
                    "CertUtil: -decode requires <InFile> <OutFile>\n".to_string(),
                );
            }
            let in_path = env.resolve_path(args[1]);
            let out_path = env.resolve_path(args[2]);
            let Some(data) = env.vfs.read_file(&in_path).map(|b| b.to_vec()) else {
                return CliOutput::err(
                    2,
                    format!("CertUtil: -decode FAILED: cannot find {}\n", in_path),
                );
            };
            let text = String::from_utf8_lossy(&data);
            let stripped = strip_pem_headers(&text);
            match base64_decode(&stripped) {
                Ok(decoded) => {
                    env.vfs.write_file(&out_path, &decoded);
                    CliOutput::ok(format!(
                        "Input Length = {}\nOutput Length = {}\nCertUtil: -decode command completed successfully.\n",
                        data.len(),
                        decoded.len()
                    ))
                }
                Err(e) => CliOutput::err(
                    1,
                    format!("CertUtil: -decode command FAILED: {}\n", e),
                ),
            }
        }
        "-store" => {
            let store_name = args.get(1).copied().unwrap_or("My");
            let matches: Vec<&CertEntry> = env
                .cert_store
                .iter()
                .filter(|c| c.store.eq_ignore_ascii_case(store_name))
                .collect();
            let mut out = format!("{} \"{}\"\n", store_name, store_name);
            for (idx, cert) in matches.iter().enumerate() {
                out.push_str(&format!("================ Certificate {} ================\n", idx));
                out.push_str(&format!("Serial Number: {}\n", cert.serial));
                out.push_str(&format!("Issuer: {}\n", cert.issuer));
                out.push_str(&format!(" NotBefore: {}\n", cert.not_before));
                out.push_str(&format!(" NotAfter: {}\n", cert.not_after));
                out.push_str(&format!("Subject: {}\n", cert.subject));
                out.push_str(&format!("Cert Hash(sha1): {}\n", cert.thumbprint_sha1));
            }
            out.push_str(&format!(
                "CertUtil: -store command completed successfully. ({} certificates)\n",
                matches.len()
            ));
            CliOutput::ok(out)
        }
        other => CliOutput::err(
            1,
            format!("CertUtil: Unknown command {}\n", other),
        ),
    }
}
