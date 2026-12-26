//! Standalone zero-import `no_std` Rust/WASM core for vibeOS Internet Explorer
//! (`public/vibedos-wasm/vibe-iexplore.wasm`).
//!
//! Features:
//! - URL canonicalizer (`about:`, `http://`, `https://`, `res://`, `file://`, `ftp://`,
//!   `mailto:`, `javascript:`, `data:`, `localhost`/hostname -> `http://`, query -> search fallback)
//! - Stomp proxy URL routing helper (bypasses proxy for `about:`, `res:`, `data:`,
//!   `127.0.0.1`, `localhost`, `[::1]`, `10.0.2.2` with strict host boundary checks)
//! - Back / Forward / Stop / Refresh / Home navigation history ring buffer (64 entries)
//! - Favorites store (up to 32 entries: add/update, get title/url, remove, find)
//! - Patched Security Zone policy (matches NT5.1 `urlmon.idl` `URLZONE_*` / `URLPOLICY_*`,
//!   never blocks HTML/JS/CSS or pops Local Machine Zone "File Download" dialogs)
//! - IE6 / IE7 / IE8 / IE11 compatibility-mode headers (`User-Agent` & `X-UA-Compatible`)
//! - Zero-allocation HTML metadata scanner (`<title>`, `X-UA-Compatible`, `description`, link count)
//! - Fast 32bpp RGBA toolbar / address-bar / status-bar chrome renderer using row-slice fills
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const IEXPLORE_VERSION: u32 = 2;

// Win32 URLZONE constants (NT5.1 inetcore/published/inc/urlmon.idl).
pub const URLZONE_LOCAL_MACHINE: u32 = 0;
pub const URLZONE_INTRANET: u32 = 1;
pub const URLZONE_TRUSTED: u32 = 2;
pub const URLZONE_INTERNET: u32 = 3;
pub const URLZONE_UNTRUSTED: u32 = 4;

// Patched URLPOLICY values (never block HTML/JS/CSS or pop File Download).
pub const URLPOLICY_ALLOW: u32 = 0;
pub const URLPOLICY_QUERY: u32 = 1;
pub const URLPOLICY_DISALLOW: u32 = 3;

// IE compatibility modes.
pub const IE_MODE_6: u32 = 6;
pub const IE_MODE_7: u32 = 7;
pub const IE_MODE_8: u32 = 8;
pub const IE_MODE_11: u32 = 11;

pub const URL_CAP: usize = 512;
pub const HIST_CAP: usize = 64;
pub const FAV_CAP: usize = 32;
pub const TITLE_CAP: usize = 128;
pub const HTML_CAP: usize = 8192;
const CHROME_MAX_W: usize = 1024;
const CHROME_MAX_H: usize = 96;

#[inline]
fn ascii_lower(b: u8) -> u8 {
    if b >= b'A' && b <= b'Z' { b + 32 } else { b }
}

#[inline]
fn is_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n')
}

#[inline]
fn is_host_boundary(b: u8) -> bool {
    matches!(b, b'/' | b':' | b'?' | b'#')
}

fn starts_with_icase(s: &[u8], prefix: &[u8]) -> bool {
    if s.len() < prefix.len() { return false; }
    for i in 0..prefix.len() {
        if ascii_lower(s[i]) != ascii_lower(prefix[i]) { return false; }
    }
    true
}

fn starts_with_host_icase(s: &[u8], prefix: &[u8]) -> bool {
    if !starts_with_icase(s, prefix) { return false; }
    s.len() == prefix.len() || is_host_boundary(s[prefix.len()])
}

fn ends_with_icase(s: &[u8], suffix: &[u8]) -> bool {
    if s.len() < suffix.len() { return false; }
    let off = s.len() - suffix.len();
    for i in 0..suffix.len() {
        if ascii_lower(s[off + i]) != ascii_lower(suffix[i]) { return false; }
    }
    true
}

fn bytes_eq_icase(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() { return false; }
    for i in 0..a.len() {
        if ascii_lower(a[i]) != ascii_lower(b[i]) { return false; }
    }
    true
}

fn find_subslice_icase(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() { return None; }
    let last = haystack.len() - needle.len();
    let first = ascii_lower(needle[0]);
    let mut i = 0;
    while i <= last {
        if ascii_lower(haystack[i]) == first {
            let mut matched = true;
            for j in 1..needle.len() {
                if ascii_lower(haystack[i + j]) != ascii_lower(needle[j]) {
                    matched = false;
                    break;
                }
            }
            if matched { return Some(i); }
        }
        i += 1;
    }
    None
}

fn trim_ws(mut s: &[u8]) -> &[u8] {
    while !s.is_empty() && is_ws(s[0]) {
        s = &s[1..];
    }
    while !s.is_empty() && is_ws(s[s.len() - 1]) {
        s = &s[..s.len() - 1];
    }
    s
}

#[inline]
fn strip_query_and_fragment(s: &[u8]) -> &[u8] {
    for i in 0..s.len() {
        if s[i] == b'?' || s[i] == b'#' {
            return &s[..i];
        }
    }
    s
}

#[inline]
fn push_byte(out: &mut [u8], pos: &mut usize, b: u8) {
    if *pos < out.len() {
        out[*pos] = b;
        *pos += 1;
    }
}

#[inline]
fn push_bytes(out: &mut [u8], pos: &mut usize, s: &[u8]) {
    let rem = out.len().saturating_sub(*pos);
    let n = s.len().min(rem);
    if n > 0 {
        out[*pos..*pos + n].copy_from_slice(&s[..n]);
        *pos += n;
    }
}

fn push_percent_encoded(out: &mut [u8], pos: &mut usize, s: &[u8], space_as_plus: bool) {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    for &b in s {
        if space_as_plus && b == b' ' {
            push_byte(out, pos, b'+');
        } else if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            push_byte(out, pos, b);
        } else {
            push_byte(out, pos, b'%');
            push_byte(out, pos, HEX[(b >> 4) as usize]);
            push_byte(out, pos, HEX[(b & 0xF) as usize]);
        }
    }
}

/// Canonicalizes raw address-bar input into a valid URL.
pub fn canonicalize_url(raw: &[u8], out: &mut [u8]) -> usize {
    let s = trim_ws(raw);
    let mut pos = 0usize;
    if s.is_empty() {
        push_bytes(out, &mut pos, b"about:blank");
        return pos;
    }
    if starts_with_icase(s, b"about:")
        || starts_with_icase(s, b"http://")
        || starts_with_icase(s, b"https://")
        || starts_with_icase(s, b"res://")
        || starts_with_icase(s, b"file://")
        || starts_with_icase(s, b"ftp://")
        || starts_with_icase(s, b"mailto:")
        || starts_with_icase(s, b"javascript:")
        || starts_with_icase(s, b"data:")
    {
        push_bytes(out, &mut pos, s);
        return pos;
    }
    // Direct localhost / loopback without dot.
    if starts_with_host_icase(s, b"localhost") || starts_with_host_icase(s, b"[::1]") {
        push_bytes(out, &mut pos, b"http://");
        push_bytes(out, &mut pos, s);
        return pos;
    }
    // Check if it looks like a hostname (contains '.', no whitespace).
    let mut has_dot = false;
    let mut has_space = false;
    for &b in s {
        if b == b'.' { has_dot = true; }
        if is_ws(b) { has_space = true; }
    }
    if has_dot && !has_space {
        push_bytes(out, &mut pos, b"http://");
        push_bytes(out, &mut pos, s);
        return pos;
    }
    // Search fallback using FrogFind (retro/IE-friendly) with query encoding.
    push_bytes(out, &mut pos, b"http://frogfind.com/?q=");
    push_percent_encoded(out, &mut pos, s, true);
    pos
}

/// Returns true if `url` should bypass the Stomp proxy (`about:`, `res:`, `data:`,
/// `127.0.0.1`, `localhost`, `[::1]`, `10.0.2.2`).
pub fn should_bypass_proxy(url: &[u8]) -> bool {
    let s = trim_ws(url);
    starts_with_icase(s, b"about:")
        || starts_with_icase(s, b"res:")
        || starts_with_icase(s, b"data:")
        || starts_with_icase(s, b"javascript:")
        || starts_with_host_icase(s, b"http://127.0.0.1")
        || starts_with_host_icase(s, b"https://127.0.0.1")
        || starts_with_host_icase(s, b"http://localhost")
        || starts_with_host_icase(s, b"https://localhost")
        || starts_with_host_icase(s, b"http://[::1]")
        || starts_with_host_icase(s, b"https://[::1]")
        || starts_with_host_icase(s, b"http://10.0.2.2")
        || starts_with_host_icase(s, b"https://10.0.2.2")
}

/// Encodes a target URL into a Stomp proxy route (or passes it through if local/internal).
pub fn build_stomp_url(prefix: &[u8], url: &[u8], out: &mut [u8]) -> usize {
    let s = trim_ws(url);
    let mut pos = 0usize;
    if should_bypass_proxy(s) {
        push_bytes(out, &mut pos, s);
        return pos;
    }
    push_bytes(out, &mut pos, prefix);
    push_percent_encoded(out, &mut pos, s, false);
    pos
}

/// Maps a URL to its Win32 `URLZONE_*` classification.
pub fn classify_security_zone(url: &[u8]) -> u32 {
    let s = trim_ws(url);
    if starts_with_icase(s, b"about:")
        || starts_with_icase(s, b"res://")
        || starts_with_icase(s, b"file://")
    {
        return URLZONE_LOCAL_MACHINE;
    }
    if starts_with_host_icase(s, b"http://127.0.0.1")
        || starts_with_host_icase(s, b"https://127.0.0.1")
        || starts_with_host_icase(s, b"http://localhost")
        || starts_with_host_icase(s, b"https://localhost")
        || starts_with_host_icase(s, b"http://[::1]")
        || starts_with_host_icase(s, b"https://[::1]")
        || starts_with_icase(s, b"http://10.0.2.")
        || starts_with_icase(s, b"https://10.0.2.")
    {
        return URLZONE_INTRANET;
    }
    URLZONE_INTERNET
}

/// Patched Security Zone policy: never pop "File Download" dialogs for HTML/JS/CSS/web assets.
/// Returns `URLPOLICY_ALLOW` (0x00 from NT5.1 `urlmon.idl`).
pub fn should_allow_inline_render(path: &[u8], _zone: u32) -> u32 {
    let clean = strip_query_and_fragment(trim_ws(path));
    if ends_with_icase(clean, b".html")
        || ends_with_icase(clean, b".htm")
        || ends_with_icase(clean, b".js")
        || ends_with_icase(clean, b".mjs")
        || ends_with_icase(clean, b".css")
        || ends_with_icase(clean, b".svg")
        || ends_with_icase(clean, b".png")
        || ends_with_icase(clean, b".jpg")
        || ends_with_icase(clean, b".jpeg")
        || ends_with_icase(clean, b".gif")
        || ends_with_icase(clean, b".webp")
        || ends_with_icase(clean, b".json")
        || ends_with_icase(clean, b".txt")
        || ends_with_icase(clean, b".ico")
    {
        return URLPOLICY_ALLOW;
    }
    URLPOLICY_ALLOW
}

pub fn user_agent_for_mode(mode: u32) -> &'static [u8] {
    match mode {
        IE_MODE_6 => b"Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.1; SV1)",
        IE_MODE_7 => b"Mozilla/4.0 (compatible; MSIE 7.0; Windows NT 5.1)",
        IE_MODE_8 => b"Mozilla/4.0 (compatible; MSIE 8.0; Windows NT 5.1; Trident/4.0)",
        _ => b"Mozilla/5.0 (Windows NT 6.1; Trident/7.0; rv:11.0) like Gecko",
    }
}

pub fn x_ua_compatible_for_mode(mode: u32) -> &'static [u8] {
    match mode {
        IE_MODE_6 => b"IE=5",
        IE_MODE_7 => b"IE=7",
        IE_MODE_8 => b"IE=8",
        _ => b"IE=edge",
    }
}

/// Decodes common HTML entities while copying trimmed text into `out`.
fn decode_html_text(src: &[u8], out: &mut [u8]) -> usize {
    let trimmed = trim_ws(src);
    let mut pos = 0usize;
    let mut i = 0usize;
    let mut pending_space = false;
    while i < trimmed.len() && pos < out.len() {
        let b = trimmed[i];
        if is_ws(b) {
            pending_space = pos > 0;
            i += 1;
            continue;
        }
        if pending_space {
            push_byte(out, &mut pos, b' ');
            pending_space = false;
            if pos >= out.len() { break; }
        }
        if b == b'&' {
            let rest = &trimmed[i..];
            if starts_with_icase(rest, b"&amp;") {
                push_byte(out, &mut pos, b'&');
                i += 5;
                continue;
            } else if starts_with_icase(rest, b"&lt;") {
                push_byte(out, &mut pos, b'<');
                i += 4;
                continue;
            } else if starts_with_icase(rest, b"&gt;") {
                push_byte(out, &mut pos, b'>');
                i += 4;
                continue;
            } else if starts_with_icase(rest, b"&quot;") {
                push_byte(out, &mut pos, b'"');
                i += 6;
                continue;
            } else if starts_with_icase(rest, b"&apos;") || starts_with_icase(rest, b"&#39;") {
                push_byte(out, &mut pos, b'\'');
                i += if rest[1] == b'#' { 5 } else { 6 };
                continue;
            } else if starts_with_icase(rest, b"&nbsp;") {
                push_byte(out, &mut pos, b' ');
                i += 6;
                continue;
            }
        }
        push_byte(out, &mut pos, b);
        i += 1;
    }
    pos
}

/// Extracts `<title>...</title>` text from an HTML buffer, collapsing whitespace and
/// decoding common entities.
pub fn extract_html_title(html: &[u8], out: &mut [u8]) -> usize {
    let mut i = 0usize;
    while let Some(rel) = find_subslice_icase(&html[i..], b"<title") {
        let start = i + rel + 6;
        if start >= html.len() { return 0; }
        let next = html[start];
        if next != b'>' && !is_ws(next) {
            i = start;
            continue;
        }
        let Some(gt_rel) = html[start..].iter().position(|&b| b == b'>') else { return 0; };
        let body_start = start + gt_rel + 1;
        let Some(end_rel) = find_subslice_icase(&html[body_start..], b"</title") else { return 0; };
        return decode_html_text(&html[body_start..body_start + end_rel], out);
    }
    0
}

/// Finds an HTML attribute value (quoted or unquoted) inside a single tag slice.
fn extract_tag_attr<'a>(tag: &'a [u8], attr: &[u8]) -> Option<&'a [u8]> {
    let mut i = 0usize;
    while i < tag.len() {
        while i < tag.len() && is_ws(tag[i]) { i += 1; }
        let name_start = i;
        while i < tag.len() && !is_ws(tag[i]) && tag[i] != b'=' && tag[i] != b'>' && tag[i] != b'/' {
            i += 1;
        }
        let name = &tag[name_start..i];
        while i < tag.len() && is_ws(tag[i]) { i += 1; }
        if i >= tag.len() || tag[i] != b'=' {
            continue;
        }
        i += 1; // skip '='
        while i < tag.len() && is_ws(tag[i]) { i += 1; }
        if i >= tag.len() { return None; }
        let val = if tag[i] == b'"' || tag[i] == b'\'' {
            let quote = tag[i];
            i += 1;
            let vs = i;
            while i < tag.len() && tag[i] != quote { i += 1; }
            let v = &tag[vs..i];
            if i < tag.len() { i += 1; }
            v
        } else {
            let vs = i;
            while i < tag.len() && !is_ws(tag[i]) && tag[i] != b'>' { i += 1; }
            &tag[vs..i]
        };
        if bytes_eq_icase(name, attr) {
            return Some(val);
        }
    }
    None
}

/// Extracts `content` from `<meta <key_attr>="<key_val>" content="...">`.
pub fn extract_meta_content(html: &[u8], key_attr: &[u8], key_val: &[u8], out: &mut [u8]) -> usize {
    let mut i = 0usize;
    while let Some(rel) = find_subslice_icase(&html[i..], b"<meta") {
        let start = i + rel + 5;
        if start >= html.len() || (!is_ws(html[start]) && html[start] != b'/') {
            i = start;
            continue;
        }
        let Some(gt_rel) = html[start..].iter().position(|&b| b == b'>') else { return 0; };
        let tag = &html[start..start + gt_rel];
        i = start + gt_rel + 1;
        if let Some(found) = extract_tag_attr(tag, key_attr) {
            if bytes_eq_icase(trim_ws(found), key_val) {
                if let Some(content) = extract_tag_attr(tag, b"content") {
                    return decode_html_text(content, out);
                }
            }
        }
    }
    0
}

/// Counts `<a ... href=...>` elements in an HTML buffer.
pub fn count_html_links(html: &[u8]) -> u32 {
    let mut count = 0u32;
    let mut i = 0usize;
    while let Some(rel) = find_subslice_icase(&html[i..], b"<a") {
        let start = i + rel + 2;
        if start >= html.len() || !is_ws(html[start]) {
            i = start;
            continue;
        }
        let Some(gt_rel) = html[start..].iter().position(|&b| b == b'>') else { break; };
        let tag = &html[start..start + gt_rel];
        i = start + gt_rel + 1;
        if extract_tag_attr(tag, b"href").is_some() {
            count += 1;
        }
    }
    count
}

pub struct HistoryRing {
    pub urls: [[u8; URL_CAP]; HIST_CAP],
    pub lens: [u16; HIST_CAP],
    pub count: usize,
    pub cursor: i32,
}

impl HistoryRing {
    pub const fn new() -> Self {
        Self {
            urls: [[0; URL_CAP]; HIST_CAP],
            lens: [0; HIST_CAP],
            count: 0,
            cursor: -1,
        }
    }

    pub fn navigate(&mut self, url: &[u8]) {
        let next = (self.cursor + 1) as usize;
        let idx = if next < HIST_CAP { next } else { HIST_CAP - 1 };
        if next >= HIST_CAP {
            for i in 1..HIST_CAP {
                self.urls[i - 1] = self.urls[i];
                self.lens[i - 1] = self.lens[i];
            }
        }
        let n = url.len().min(URL_CAP);
        self.urls[idx][..n].copy_from_slice(&url[..n]);
        self.lens[idx] = n as u16;
        self.cursor = idx as i32;
        self.count = idx + 1;
    }

    pub fn can_go_back(&self) -> bool { self.cursor > 0 }
    pub fn can_go_forward(&self) -> bool { self.cursor >= 0 && (self.cursor as usize + 1) < self.count }

    pub fn go_back(&mut self) -> Option<&[u8]> {
        if !self.can_go_back() { return None; }
        self.cursor -= 1;
        let i = self.cursor as usize;
        Some(&self.urls[i][..self.lens[i] as usize])
    }

    pub fn go_forward(&mut self) -> Option<&[u8]> {
        if !self.can_go_forward() { return None; }
        self.cursor += 1;
        let i = self.cursor as usize;
        Some(&self.urls[i][..self.lens[i] as usize])
    }

    pub fn current(&self) -> Option<&[u8]> {
        if self.cursor < 0 { return None; }
        let i = self.cursor as usize;
        Some(&self.urls[i][..self.lens[i] as usize])
    }
}

pub struct FavoritesStore {
    pub titles: [[u8; TITLE_CAP]; FAV_CAP],
    pub title_lens: [u16; FAV_CAP],
    pub urls: [[u8; URL_CAP]; FAV_CAP],
    pub url_lens: [u16; FAV_CAP],
    pub count: usize,
}

impl FavoritesStore {
    pub const fn new() -> Self {
        Self {
            titles: [[0; TITLE_CAP]; FAV_CAP],
            title_lens: [0; FAV_CAP],
            urls: [[0; URL_CAP]; FAV_CAP],
            url_lens: [0; FAV_CAP],
            count: 0,
        }
    }

    pub fn find_by_url(&self, url: &[u8]) -> Option<usize> {
        for i in 0..self.count {
            let len = self.url_lens[i] as usize;
            if &self.urls[i][..len] == url {
                return Some(i);
            }
        }
        None
    }

    pub fn add(&mut self, title: &[u8], url: &[u8]) -> bool {
        let tn = title.len().min(TITLE_CAP);
        let un = url.len().min(URL_CAP);
        if let Some(existing) = self.find_by_url(&url[..un]) {
            self.titles[existing][..tn].copy_from_slice(&title[..tn]);
            self.title_lens[existing] = tn as u16;
            return true;
        }
        if self.count >= FAV_CAP { return false; }
        let i = self.count;
        self.titles[i][..tn].copy_from_slice(&title[..tn]);
        self.urls[i][..un].copy_from_slice(&url[..un]);
        self.title_lens[i] = tn as u16;
        self.url_lens[i] = un as u16;
        self.count += 1;
        true
    }

    pub fn remove(&mut self, idx: usize) -> bool {
        if idx >= self.count { return false; }
        for i in (idx + 1)..self.count {
            self.titles[i - 1] = self.titles[i];
            self.title_lens[i - 1] = self.title_lens[i];
            self.urls[i - 1] = self.urls[i];
            self.url_lens[i - 1] = self.url_lens[i];
        }
        self.count -= 1;
        true
    }

    pub fn get_title(&self, idx: usize) -> Option<&[u8]> {
        if idx >= self.count { return None; }
        Some(&self.titles[idx][..self.title_lens[idx] as usize])
    }

    pub fn get_url(&self, idx: usize) -> Option<&[u8]> {
        if idx >= self.count { return None; }
        Some(&self.urls[idx][..self.url_lens[idx] as usize])
    }
}

/// Fast 32bpp RGBA chrome renderer (XP Luna silver/gray toolbar, recessed address bar, status bar).
/// Uses row-slice fills to minimize per-pixel branching and enable bulk memory fills.
pub fn render_chrome_rgba(
    buf: &mut [u32],
    w: usize,
    h: usize,
    progress_pct: u32,
    loading: bool,
) {
    let cw = w.min(CHROME_MAX_W);
    let ch = h.min(CHROME_MAX_H);
    if cw == 0 || ch == 0 { return; }

    let bg = 0xFFD8_E9ECu32; // ABGR/RGBA soft XP toolbar face
    let btn_bg = 0xFFEA_EFEFu32;
    let border_hi = 0xFFFF_FFFFu32;
    let border_lo = 0xFF99_A8ACu32;
    let addr_bg = 0xFFFF_FFFFu32;
    let prog_fg = 0xFF33_CC33u32;

    let max_rows = buf.len() / cw;
    let ch = ch.min(max_rows);
    if ch == 0 { return; }

    // Fill the entire chrome surface with the toolbar face color first.
    buf[..ch * cw].fill(bg);
    // Top highlight and bottom shadow borders.
    buf[..cw].fill(border_hi);
    buf[(ch - 1) * cw..ch * cw].fill(border_lo);

    // Toolbar buttons (left cluster: Back, Forward, Stop, Refresh, Home).
    let btn_y0 = 6usize;
    let btn_y1 = 28usize.min(ch.saturating_sub(1));
    if btn_y0 < ch && cw > 6 {
        for y in btn_y0..=btn_y1 {
            let row = y * cw;
            for b in 0..5usize {
                let x0 = 6 + b * 32;
                let x1 = x0 + 28;
                if x1 > cw { break; }
                if y == btn_y0 {
                    buf[row + x0..row + x1].fill(border_hi);
                } else if y == btn_y1 {
                    buf[row + x0..row + x1].fill(border_lo);
                } else {
                    buf[row + x0] = border_hi;
                    buf[row + x0 + 1..row + x1 - 1].fill(btn_bg);
                    buf[row + x1 - 1] = border_lo;
                }
            }
        }
    }

    // Address bar recessed box (row 34..=56, x 64..cw-64).
    if ch > 34 && cw > 129 {
        let ay0 = 34usize;
        let ay1 = 56usize.min(ch.saturating_sub(1));
        let ax0 = 64usize;
        let ax1 = cw - 64;
        for y in ay0..=ay1 {
            let row = y * cw;
            if y == ay0 {
                buf[row + ax0..row + ax1].fill(border_lo);
            } else if y == ay1 {
                buf[row + ax0..row + ax1].fill(border_hi);
            } else {
                buf[row + ax0] = border_lo;
                buf[row + ax0 + 1..row + ax1 - 1].fill(addr_bg);
                buf[row + ax1 - 1] = border_hi;
            }
        }
    }

    // Progress bar inside status band (bottom 20px, right-aligned at [cw-124 .. cw-12]).
    if loading && ch >= 20 && cw > 130 {
        let py0 = ch - 16;
        let py1 = ch - 4;
        let px0 = cw - 124;
        let px1 = cw - 12;
        let span = px1 - px0;
        let fill = (span * (progress_pct.min(100) as usize)) / 100;
        let split = px0 + fill;
        for y in py0..=py1 {
            let row = y * cw;
            if fill > 0 {
                buf[row + px0..row + split].fill(prog_fg);
            }
            if split <= px1 {
                buf[row + split..row + px1 + 1].fill(addr_bg);
            }
        }
    }
}

// ============================================================================
// Linear-memory C ABI exports
// ============================================================================

static mut IN_BUF: [u8; URL_CAP] = [0; URL_CAP];
static mut META_BUF: [u8; URL_CAP] = [0; URL_CAP];
static mut OUT_BUF: [u8; URL_CAP * 2] = [0; URL_CAP * 2];
static mut HTML_BUF: [u8; HTML_CAP] = [0; HTML_CAP];
static mut CHROME_BUF: [u32; CHROME_MAX_W * CHROME_MAX_H] = [0; CHROME_MAX_W * CHROME_MAX_H];
static mut HISTORY: HistoryRing = HistoryRing::new();
static mut FAVORITES: FavoritesStore = FavoritesStore::new();
static mut COMPAT_MODE: u32 = IE_MODE_11;
static mut LOADING: bool = false;

#[unsafe(no_mangle)] pub extern "C" fn ie_version() -> u32 { IEXPLORE_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn ie_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn ie_meta_ptr() -> *mut u8 { core::ptr::addr_of_mut!(META_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn ie_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn ie_html_ptr() -> *mut u8 { core::ptr::addr_of_mut!(HTML_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn ie_chrome_ptr() -> *mut u32 { core::ptr::addr_of_mut!(CHROME_BUF) as *mut u32 }

#[unsafe(no_mangle)]
pub extern "C" fn ie_canonicalize_url(len: u32) -> u32 {
    let n = (len as usize).min(URL_CAP);
    unsafe {
        canonicalize_url(&(&*core::ptr::addr_of!(IN_BUF))[..n], &mut *core::ptr::addr_of_mut!(OUT_BUF)) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_build_proxy_url(prefix_len: u32, url_len: u32) -> u32 {
    let pl = (prefix_len as usize).min(URL_CAP);
    let ul = (url_len as usize).min(URL_CAP);
    unsafe {
        let pfx = &(&*core::ptr::addr_of!(META_BUF))[..pl];
        let url = &(&*core::ptr::addr_of!(IN_BUF))[..ul];
        build_stomp_url(pfx, url, &mut *core::ptr::addr_of_mut!(OUT_BUF)) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_classify_zone(len: u32) -> u32 {
    let n = (len as usize).min(URL_CAP);
    unsafe { classify_security_zone(&(&*core::ptr::addr_of!(IN_BUF))[..n]) }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_allow_inline_render(len: u32, zone: u32) -> u32 {
    let n = (len as usize).min(URL_CAP);
    unsafe { should_allow_inline_render(&(&*core::ptr::addr_of!(IN_BUF))[..n], zone) }
}

#[unsafe(no_mangle)] pub extern "C" fn ie_set_compat_mode(mode: u32) { unsafe { COMPAT_MODE = mode; } }
#[unsafe(no_mangle)] pub extern "C" fn ie_get_compat_mode() -> u32 { unsafe { COMPAT_MODE } }

#[unsafe(no_mangle)]
pub extern "C" fn ie_get_user_agent(mode: u32) -> u32 {
    let s = user_agent_for_mode(mode);
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let n = s.len().min(out.len());
        out[..n].copy_from_slice(&s[..n]);
        n as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_get_x_ua_compatible(mode: u32) -> u32 {
    let s = x_ua_compatible_for_mode(mode);
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let n = s.len().min(out.len());
        out[..n].copy_from_slice(&s[..n]);
        n as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_html_extract_title(len: u32) -> u32 {
    let n = (len as usize).min(HTML_CAP);
    unsafe {
        extract_html_title(&(&*core::ptr::addr_of!(HTML_BUF))[..n], &mut *core::ptr::addr_of_mut!(OUT_BUF)) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_html_extract_compat(len: u32) -> u32 {
    let n = (len as usize).min(HTML_CAP);
    unsafe {
        extract_meta_content(
            &(&*core::ptr::addr_of!(HTML_BUF))[..n],
            b"http-equiv",
            b"X-UA-Compatible",
            &mut *core::ptr::addr_of_mut!(OUT_BUF),
        ) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_html_extract_meta_description(len: u32) -> u32 {
    let n = (len as usize).min(HTML_CAP);
    unsafe {
        extract_meta_content(
            &(&*core::ptr::addr_of!(HTML_BUF))[..n],
            b"name",
            b"description",
            &mut *core::ptr::addr_of_mut!(OUT_BUF),
        ) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_html_count_links(len: u32) -> u32 {
    let n = (len as usize).min(HTML_CAP);
    unsafe { count_html_links(&(&*core::ptr::addr_of!(HTML_BUF))[..n]) }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_history_reset() {
    unsafe {
        *core::ptr::addr_of_mut!(HISTORY) = HistoryRing::new();
        LOADING = false;
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_history_navigate(len: u32) {
    let n = (len as usize).min(URL_CAP);
    unsafe {
        let url = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        (*core::ptr::addr_of_mut!(HISTORY)).navigate(url);
        LOADING = true;
    }
}

#[unsafe(no_mangle)] pub extern "C" fn ie_stop() { unsafe { LOADING = false; } }
#[unsafe(no_mangle)] pub extern "C" fn ie_is_loading() -> u32 { unsafe { if LOADING { 1 } else { 0 } } }
#[unsafe(no_mangle)] pub extern "C" fn ie_can_go_back() -> u32 { unsafe { if (*core::ptr::addr_of!(HISTORY)).can_go_back() { 1 } else { 0 } } }
#[unsafe(no_mangle)] pub extern "C" fn ie_can_go_forward() -> u32 { unsafe { if (*core::ptr::addr_of!(HISTORY)).can_go_forward() { 1 } else { 0 } } }
#[unsafe(no_mangle)] pub extern "C" fn ie_history_count() -> u32 { unsafe { (*core::ptr::addr_of!(HISTORY)).count as u32 } }
#[unsafe(no_mangle)] pub extern "C" fn ie_history_cursor() -> i32 { unsafe { (*core::ptr::addr_of!(HISTORY)).cursor } }

#[unsafe(no_mangle)]
pub extern "C" fn ie_history_current() -> u32 {
    unsafe {
        if let Some(u) = (*core::ptr::addr_of!(HISTORY)).current() {
            let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
            let n = u.len().min(out.len());
            out[..n].copy_from_slice(&u[..n]);
            return n as u32;
        }
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_history_refresh() -> u32 {
    unsafe {
        if let Some(u) = (*core::ptr::addr_of!(HISTORY)).current() {
            LOADING = true;
            let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
            let n = u.len().min(out.len());
            out[..n].copy_from_slice(&u[..n]);
            return n as u32;
        }
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_history_back() -> u32 {
    unsafe {
        if let Some(u) = (*core::ptr::addr_of_mut!(HISTORY)).go_back() {
            let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
            let n = u.len().min(out.len());
            out[..n].copy_from_slice(&u[..n]);
            return n as u32;
        }
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_history_forward() -> u32 {
    unsafe {
        if let Some(u) = (*core::ptr::addr_of_mut!(HISTORY)).go_forward() {
            let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
            let n = u.len().min(out.len());
            out[..n].copy_from_slice(&u[..n]);
            return n as u32;
        }
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_favorites_reset() {
    unsafe { *core::ptr::addr_of_mut!(FAVORITES) = FavoritesStore::new(); }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_favorites_add(title_len: u32, url_len: u32) -> u32 {
    let tl = (title_len as usize).min(TITLE_CAP);
    let ul = (url_len as usize).min(URL_CAP);
    unsafe {
        let title = &(&*core::ptr::addr_of!(META_BUF))[..tl];
        let url = &(&*core::ptr::addr_of!(IN_BUF))[..ul];
        if (*core::ptr::addr_of_mut!(FAVORITES)).add(title, url) { 1 } else { 0 }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_favorites_remove(idx: u32) -> u32 {
    unsafe {
        if (*core::ptr::addr_of_mut!(FAVORITES)).remove(idx as usize) { 1 } else { 0 }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_favorites_find(url_len: u32) -> i32 {
    let ul = (url_len as usize).min(URL_CAP);
    unsafe {
        let url = &(&*core::ptr::addr_of!(IN_BUF))[..ul];
        match (*core::ptr::addr_of!(FAVORITES)).find_by_url(url) {
            Some(i) => i as i32,
            None => -1,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_favorites_get_title(idx: u32) -> u32 {
    unsafe {
        if let Some(t) = (*core::ptr::addr_of!(FAVORITES)).get_title(idx as usize) {
            let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
            let n = t.len().min(out.len());
            out[..n].copy_from_slice(&t[..n]);
            return n as u32;
        }
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_favorites_get_url(idx: u32) -> u32 {
    unsafe {
        if let Some(u) = (*core::ptr::addr_of!(FAVORITES)).get_url(idx as usize) {
            let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
            let n = u.len().min(out.len());
            out[..n].copy_from_slice(&u[..n]);
            return n as u32;
        }
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_favorites_count() -> u32 {
    unsafe { (*core::ptr::addr_of!(FAVORITES)).count as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_render_chrome(w: u32, h: u32, progress_pct: u32, loading: u32) -> u32 {
    unsafe {
        render_chrome_rgba(
            &mut *core::ptr::addr_of_mut!(CHROME_BUF),
            w as usize,
            h as usize,
            progress_pct,
            loading != 0,
        );
    }
    w.min(CHROME_MAX_W as u32) * h.min(CHROME_MAX_H as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_proxy_history_zones_and_chrome() {
        let mut out = [0u8; 512];
        let n1 = canonicalize_url(b"", &mut out);
        assert_eq!(&out[..n1], b"about:blank");
        let n2 = canonicalize_url(b"example.com", &mut out);
        assert_eq!(&out[..n2], b"http://example.com");
        let n3 = canonicalize_url(b"localhost:8080", &mut out);
        assert_eq!(&out[..n3], b"http://localhost:8080");
        let n4 = canonicalize_url(b"ftp://ftp.example.com/pub", &mut out);
        assert_eq!(&out[..n4], b"ftp://ftp.example.com/pub");
        let n5 = canonicalize_url(b"hello xp", &mut out);
        assert_eq!(&out[..n5], b"http://frogfind.com/?q=hello+xp");
        let n6 = build_stomp_url(b"/proxy/process?url=", b"http://127.0.0.1:8080/a.html", &mut out);
        assert_eq!(&out[..n6], b"http://127.0.0.1:8080/a.html");
        // Host boundary checks: lookalike hosts must NOT bypass proxy or be classified intranet.
        assert!(!should_bypass_proxy(b"http://localhost.evil.com/"));
        assert!(!should_bypass_proxy(b"http://127.0.0.1.evil.com/"));
        assert!(!should_bypass_proxy(b"http://10.0.2.20/"));
        assert!(should_bypass_proxy(b"http://[::1]:3000/"));
        assert_eq!(classify_security_zone(b"http://127.0.0.1:8080/"), URLZONE_INTRANET);
        assert_eq!(classify_security_zone(b"http://127.0.0.1.evil.com/"), URLZONE_INTERNET);
        assert_eq!(classify_security_zone(b"https://example.com"), URLZONE_INTERNET);
        assert_eq!(should_allow_inline_render(b"app.html?v=1#top", URLZONE_LOCAL_MACHINE), URLPOLICY_ALLOW);

        let mut h = HistoryRing::new();
        h.navigate(b"about:blank");
        h.navigate(b"http://example.com");
        assert!(h.can_go_back());
        assert_eq!(h.go_back(), Some(b"about:blank".as_slice()));
        assert_eq!(h.go_forward(), Some(b"http://example.com".as_slice()));

        let mut f = FavoritesStore::new();
        assert!(f.add(b"Example", b"http://example.com"));
        assert!(f.add(b"Example 2", b"http://example.com")); // updates title without duplicating
        assert_eq!(f.count, 1);
        assert_eq!(f.get_title(0), Some(b"Example 2".as_slice()));
        assert_eq!(f.find_by_url(b"http://example.com"), Some(0));
        assert!(f.add(b"Other", b"https://example.org"));
        assert!(f.remove(0));
        assert_eq!(f.count, 1);
        assert_eq!(f.get_url(0), Some(b"https://example.org".as_slice()));

        let mut px = [0u32; 640 * 80];
        render_chrome_rgba(&mut px, 640, 80, 50, true);
        assert_eq!(px[40 * 640 + 100], 0xFFFF_FFFF); // address bar interior is white
        // Progress bar at y=68 (ch-12), x=640-124..640-12: left half green, right half white.
        assert_eq!(px[68 * 640 + (640 - 120)], 0xFF33_CC33);
        assert_eq!(px[68 * 640 + (640 - 20)], 0xFFFF_FFFF);
    }

    #[test]
    fn html_metadata_extraction() {
        let html = b"<html><head>\
            <meta http-equiv=\"X-UA-Compatible\" content=\"IE=8\">\
            <meta name='description' content='Fast &amp; tiny retro browser'>\
            <title>  vibeOS &lt;IE&gt;   Home  </title>\
            </head><body>\
            <a href=\"/a\">A</a><a href='/b'>B</a><a name=\"anchor\">no href</a>\
            </body></html>";
        let mut out = [0u8; 256];
        let tn = extract_html_title(html, &mut out);
        assert_eq!(&out[..tn], b"vibeOS <IE> Home");
        let cn = extract_meta_content(html, b"http-equiv", b"X-UA-Compatible", &mut out);
        assert_eq!(&out[..cn], b"IE=8");
        let dn = extract_meta_content(html, b"name", b"description", &mut out);
        assert_eq!(&out[..dn], b"Fast & tiny retro browser");
        assert_eq!(count_html_links(html), 2);
    }
}
