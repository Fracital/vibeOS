//! Pocket IE / IE7 (`iesample`/`ie7`) URL parser and HTML text/link extractor.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct UrlParts {
    pub scheme_off: u16,
    pub scheme_len: u16,
    pub host_off: u16,
    pub host_len: u16,
    pub port: u16,
    pub path_off: u16,
    pub path_len: u16,
    pub query_off: u16,
    pub query_len: u16,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HtmlStats {
    pub out_len: u32,
    pub tag_count: u32,
    pub link_count: u32,
    pub has_title: u32,
}

fn find_bytes(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from + needle.len() > hay.len() {
        return None;
    }
    let mut i = from;
    while i + needle.len() <= hay.len() {
        if &hay[i..i + needle.len()] == needle {
            return Some(i);
        }
        i += 1;
    }
    None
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

/// Parse an HTTP/HTTPS/FTP/file URL into byte offsets and port.
pub fn parse_url(url: &[u8]) -> Option<UrlParts> {
    let mut parts = UrlParts::default();
    let sep = find_bytes(url, b"://", 0)?;
    parts.scheme_off = 0;
    parts.scheme_len = sep as u16;
    let scheme = &url[..sep];
    let default_port = if eq_ci(scheme, b"https") {
        443
    } else if eq_ci(scheme, b"http") {
        80
    } else if eq_ci(scheme, b"ftp") {
        21
    } else {
        0
    };
    let auth_start = sep + 3;
    let mut path_start = url.len();
    let mut i = auth_start;
    while i < url.len() {
        if url[i] == b'/' || url[i] == b'?' || url[i] == b'#' {
            path_start = i;
            break;
        }
        i += 1;
    }
    let authority = &url[auth_start..path_start];
    if let Some(colon) = find_bytes(authority, b":", 0) {
        parts.host_off = auth_start as u16;
        parts.host_len = colon as u16;
        let mut p = 0u32;
        let mut j = colon + 1;
        while j < authority.len() && authority[j].is_ascii_digit() {
            p = p * 10 + (authority[j] - b'0') as u32;
            j += 1;
        }
        parts.port = if p > 0 && p <= 65535 { p as u16 } else { default_port };
    } else {
        parts.host_off = auth_start as u16;
        parts.host_len = authority.len() as u16;
        parts.port = default_port;
    }

    let frag = find_bytes(url, b"#", path_start).unwrap_or(url.len());
    if let Some(q) = find_bytes(&url[..frag], b"?", path_start) {
        parts.path_off = path_start as u16;
        parts.path_len = (q - path_start) as u16;
        parts.query_off = (q + 1) as u16;
        parts.query_len = (frag - (q + 1)) as u16;
    } else {
        parts.path_off = path_start as u16;
        parts.path_len = (frag - path_start) as u16;
    }
    Some(parts)
}

fn push_byte(out: &mut [u8], pos: &mut usize, b: u8) {
    if *pos < out.len() {
        out[*pos] = b;
        *pos += 1;
    }
}

fn decode_entity(ent: &[u8]) -> Option<u8> {
    if ent == b"amp" {
        Some(b'&')
    } else if ent == b"lt" {
        Some(b'<')
    } else if ent == b"gt" {
        Some(b'>')
    } else if ent == b"quot" {
        Some(b'"')
    } else if ent == b"apos" || ent == b"#39" {
        Some(b'\'')
    } else if ent == b"nbsp" {
        Some(b' ')
    } else if ent.starts_with(b"#x") || ent.starts_with(b"#X") {
        let mut v = 0u32;
        let mut i = 2;
        while i < ent.len() {
            let b = ent[i];
            let d = if b.is_ascii_digit() {
                (b - b'0') as u32
            } else if (b'a'..=b'f').contains(&b) {
                (b - b'a' + 10) as u32
            } else if (b'A'..=b'F').contains(&b) {
                (b - b'A' + 10) as u32
            } else {
                return None;
            };
            v = (v << 4) | d;
            i += 1;
        }
        if v > 0 && v < 128 { Some(v as u8) } else { Some(b'?') }
    } else if ent.starts_with(b"#") {
        let mut v = 0u32;
        let mut i = 1;
        while i < ent.len() && ent[i].is_ascii_digit() {
            v = v * 10 + (ent[i] - b'0') as u32;
            i += 1;
        }
        if i == ent.len() && v > 0 && v < 128 {
            Some(v as u8)
        } else {
            None
        }
    } else {
        None
    }
}

/// Strip HTML tags, skip `<script>`/`<style>` blocks, decode entities, and collect stats.
pub fn html_to_text(input: &[u8], out: &mut [u8]) -> HtmlStats {
    let mut stats = HtmlStats::default();
    let mut i = 0usize;
    let mut pos = 0usize;
    let mut in_script = false;
    let mut in_style = false;
    let mut last_ws = true;

    while i < input.len() {
        if input[i] == b'<' {
            let close = match find_bytes(input, b">", i + 1) {
                Some(c) => c,
                None => break,
            };
            let inner = &input[i + 1..close];
            let mut ts = 0usize;
            let is_end = if !inner.is_empty() && inner[0] == b'/' {
                ts = 1;
                true
            } else {
                false
            };
            let mut te = ts;
            while te < inner.len() && inner[te].is_ascii_alphanumeric() {
                te += 1;
            }
            let tag = &inner[ts..te];
            if !tag.is_empty() {
                stats.tag_count += 1;
                if eq_ci(tag, b"script") {
                    in_script = !is_end;
                } else if eq_ci(tag, b"style") {
                    in_style = !is_end;
                } else if !is_end && eq_ci(tag, b"a") {
                    stats.link_count += 1;
                } else if !is_end && eq_ci(tag, b"title") {
                    stats.has_title = 1;
                } else if eq_ci(tag, b"br")
                    || eq_ci(tag, b"p")
                    || eq_ci(tag, b"div")
                    || eq_ci(tag, b"li")
                    || eq_ci(tag, b"h1")
                    || eq_ci(tag, b"h2")
                    || eq_ci(tag, b"h3")
                {
                    if !last_ws && pos > 0 {
                        push_byte(out, &mut pos, b'\n');
                        last_ws = true;
                    }
                }
            }
            i = close + 1;
            continue;
        }
        if in_script || in_style {
            i += 1;
            continue;
        }
        if input[i] == b'&' {
            if let Some(semi) = find_bytes(input, b";", i + 1) {
                if semi - i <= 10 {
                    if let Some(dec) = decode_entity(&input[i + 1..semi]) {
                        push_byte(out, &mut pos, dec);
                        last_ws = dec == b' ' || dec == b'\n' || dec == b'\t';
                        i = semi + 1;
                        continue;
                    }
                }
            }
        }
        let b = input[i];
        if b == b' ' || b == b'\t' || b == b'\r' || b == b'\n' {
            if !last_ws {
                push_byte(out, &mut pos, b' ');
                last_ws = true;
            }
        } else {
            push_byte(out, &mut pos, b);
            last_ws = false;
        }
        i += 1;
    }
    stats.out_len = pos as u32;
    stats
}
