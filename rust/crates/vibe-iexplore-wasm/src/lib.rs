//! Standalone zero-import `no_std` Rust/WASM core for vibeOS Internet Explorer
//! (`public/vibedos-wasm/vibe-iexplore.wasm`).
//!
//! Features:
//! - URL canonicalizer (`about:blank`, `http://`, `https://`, `res://`, domain -> `http://`,
//!   query -> search fallback)
//! - Stomp proxy URL routing helper (bypasses proxy for `about:`, `res:`, `127.0.0.1`, `localhost`)
//! - Back / Forward / Stop / Refresh / Home navigation history ring buffer (64 entries)
//! - Favorites store (up to 32 entries)
//! - Patched Security Zone policy (zero Local Machine Zone "File Download" dialogs for web assets)
//! - IE6 / IE7 / IE8 / IE11 compatibility-mode headers (`User-Agent` & `X-UA-Compatible`)
//! - Fast 32bpp RGBA toolbar / address-bar / status-bar chrome renderer
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const IEXPLORE_VERSION: u32 = 1;

// Win32 URLZONE constants.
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

const URL_CAP: usize = 512;
const HIST_CAP: usize = 64;
const FAV_CAP: usize = 32;
const TITLE_CAP: usize = 128;
const CHROME_MAX_W: usize = 1024;
const CHROME_MAX_H: usize = 96;

#[inline]
fn ascii_lower(b: u8) -> u8 {
    if b >= b'A' && b <= b'Z' { b + 32 } else { b }
}

fn starts_with_icase(s: &[u8], prefix: &[u8]) -> bool {
    if s.len() < prefix.len() { return false; }
    for i in 0..prefix.len() {
        if ascii_lower(s[i]) != ascii_lower(prefix[i]) { return false; }
    }
    true
}

fn ends_with_icase(s: &[u8], suffix: &[u8]) -> bool {
    if s.len() < suffix.len() { return false; }
    let off = s.len() - suffix.len();
    for i in 0..suffix.len() {
        if ascii_lower(s[off + i]) != ascii_lower(suffix[i]) { return false; }
    }
    true
}

fn trim_ws(mut s: &[u8]) -> &[u8] {
    while !s.is_empty() && matches!(s[0], b' ' | b'\t' | b'\r' | b'\n') {
        s = &s[1..];
    }
    while !s.is_empty() && matches!(s[s.len() - 1], b' ' | b'\t' | b'\r' | b'\n') {
        s = &s[..s.len() - 1];
    }
    s
}

fn push_byte(out: &mut [u8], pos: &mut usize, b: u8) {
    if *pos < out.len() {
        out[*pos] = b;
        *pos += 1;
    }
}

fn push_bytes(out: &mut [u8], pos: &mut usize, s: &[u8]) {
    for &b in s {
        push_byte(out, pos, b);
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
    {
        push_bytes(out, &mut pos, s);
        return pos;
    }
    // Check if it looks like a hostname (contains '.', no spaces).
    let mut has_dot = false;
    let mut has_space = false;
    for &b in s {
        if b == b'.' { has_dot = true; }
        if b == b' ' || b == b'\t' { has_space = true; }
    }
    if has_dot && !has_space {
        push_bytes(out, &mut pos, b"http://");
        push_bytes(out, &mut pos, s);
        return pos;
    }
    // Search fallback using FrogFind (retro/IE-friendly) or query encoding.
    push_bytes(out, &mut pos, b"http://frogfind.com/?q=");
    for &b in s {
        if b == b' ' {
            push_byte(out, &mut pos, b'+');
        } else if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.' {
            push_byte(out, &mut pos, b);
        } else {
            const HEX: &[u8; 16] = b"0123456789ABCDEF";
            push_byte(out, &mut pos, b'%');
            push_byte(out, &mut pos, HEX[(b >> 4) as usize]);
            push_byte(out, &mut pos, HEX[(b & 0xF) as usize]);
        }
    }
    pos
}

/// Returns true if `url` should bypass the Stomp proxy (`about:`, `res:`, `127.0.0.1`, `localhost`).
pub fn should_bypass_proxy(url: &[u8]) -> bool {
    let s = trim_ws(url);
    starts_with_icase(s, b"about:")
        || starts_with_icase(s, b"res:")
        || starts_with_icase(s, b"data:")
        || starts_with_icase(s, b"http://127.0.0.1")
        || starts_with_icase(s, b"http://localhost")
        || starts_with_icase(s, b"http://10.0.2.2")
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
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    for &b in s {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            push_byte(out, &mut pos, b);
        } else {
            push_byte(out, &mut pos, b'%');
            push_byte(out, &mut pos, HEX[(b >> 4) as usize]);
            push_byte(out, &mut pos, HEX[(b & 0xF) as usize]);
        }
    }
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
    if starts_with_icase(s, b"http://127.0.0.1")
        || starts_with_icase(s, b"http://localhost")
        || starts_with_icase(s, b"http://10.0.2.")
    {
        return URLZONE_INTRANET;
    }
    URLZONE_INTERNET
}

/// Patched Security Zone policy: NEVER pop "File Download" dialogs for HTML/JS/CSS/web assets.
pub fn should_allow_inline_render(path: &[u8], _zone: u32) -> u32 {
    let s = trim_ws(path);
    if ends_with_icase(s, b".html")
        || ends_with_icase(s, b".htm")
        || ends_with_icase(s, b".js")
        || ends_with_icase(s, b".mjs")
        || ends_with_icase(s, b".css")
        || ends_with_icase(s, b".svg")
        || ends_with_icase(s, b".png")
        || ends_with_icase(s, b".jpg")
        || ends_with_icase(s, b".jpeg")
        || ends_with_icase(s, b".gif")
        || ends_with_icase(s, b".json")
        || ends_with_icase(s, b".txt")
        || ends_with_icase(s, b".ico")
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
        for k in 0..n {
            self.urls[idx][k] = url[k];
        }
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

    pub fn add(&mut self, title: &[u8], url: &[u8]) -> bool {
        if self.count >= FAV_CAP { return false; }
        let i = self.count;
        let tn = title.len().min(TITLE_CAP);
        let un = url.len().min(URL_CAP);
        for k in 0..tn { self.titles[i][k] = title[k]; }
        for k in 0..un { self.urls[i][k] = url[k]; }
        self.title_lens[i] = tn as u16;
        self.url_lens[i] = un as u16;
        self.count += 1;
        true
    }
}

/// Fast 32bpp RGBA chrome renderer (XP Luna silver/gray toolbar, recessed address bar, status bar).
pub fn render_chrome_rgba(
    buf: &mut [u32],
    w: usize,
    h: usize,
    progress_pct: u32,
    loading: bool,
) {
    let cw = w.min(CHROME_MAX_W);
    let ch = h.min(CHROME_MAX_H);
    let bg = 0xFFD8_E9ECu32; // ABGR/RGBA soft XP toolbar face
    let border_hi = 0xFFFF_FFFFu32;
    let border_lo = 0xFF99_A8ACu32;
    let addr_bg = 0xFFFF_FFFFu32;
    let prog_fg = 0xFF33_CC33u32;

    for y in 0..ch {
        let row = y * cw;
        if row >= buf.len() { break; }
        for x in 0..cw {
            let mut px = bg;
            if y == 0 { px = border_hi; }
            else if y == ch - 1 { px = border_lo; }
            // Toolbar buttons (left cluster: Back, Forward, Stop, Refresh, Home).
            if y >= 6 && y <= 28 && x >= 6 && x < 166 {
                let bx = (x - 6) % 32;
                if bx < 28 {
                    if y == 6 || bx == 0 { px = border_hi; }
                    else if y == 28 || bx == 27 { px = border_lo; }
                    else { px = 0xFFEA_EFEFu32; }
                }
            }
            // Address bar recessed box (row 34..56).
            if y >= 34 && y <= 56 && x >= 64 && x + 64 < cw {
                if y == 34 || x == 64 { px = border_lo; }
                else if y == 56 || x + 65 == cw { px = border_hi; }
                else { px = addr_bg; }
            }
            // Progress bar inside status band (bottom 20px).
            if loading && ch >= 20 && y >= ch - 16 && y <= ch - 4 && x + 130 < cw && x + 130 >= cw.saturating_sub(cw) {
                let px0 = cw.saturating_sub(124);
                let px1 = cw.saturating_sub(12);
                if x >= px0 && x <= px1 {
                    let span = px1 - px0;
                    let fill = (span * (progress_pct.min(100) as usize)) / 100;
                    if x < px0 + fill { px = prog_fg; }
                    else { px = addr_bg; }
                }
            }
            if row + x < buf.len() {
                buf[row + x] = px;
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
static mut CHROME_BUF: [u32; CHROME_MAX_W * CHROME_MAX_H] = [0; CHROME_MAX_W * CHROME_MAX_H];
static mut HISTORY: HistoryRing = HistoryRing::new();
static mut FAVORITES: FavoritesStore = FavoritesStore::new();
static mut COMPAT_MODE: u32 = IE_MODE_11;
static mut LOADING: bool = false;

#[unsafe(no_mangle)] pub extern "C" fn ie_version() -> u32 { IEXPLORE_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn ie_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn ie_meta_ptr() -> *mut u8 { core::ptr::addr_of_mut!(META_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn ie_out_ptr() -> *mut u8 { core::ptr::addr_of_mut!(OUT_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn ie_chrome_ptr() -> *mut u32 { core::ptr::addr_of_mut!(CHROME_BUF) as *mut u32 }

#[unsafe(no_mangle)]
pub extern "C" fn ie_canonicalize_url(len: u32) -> u32 {
    let n = (len as usize).min(URL_CAP);
    unsafe {
        canonicalize_url(&(&*core::ptr::addr_of!(IN_BUF))[..n], &mut *core::ptr::addr_of_mut!(OUT_BUF)) as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_build_stomp_url(prefix_len: u32, url_len: u32) -> u32 {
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
        for i in 0..n { out[i] = s[i]; }
        n as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_get_x_ua_compatible(mode: u32) -> u32 {
    let s = x_ua_compatible_for_mode(mode);
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
        let n = s.len().min(out.len());
        for i in 0..n { out[i] = s[i]; }
        n as u32
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ie_history_reset() {
    unsafe { *core::ptr::addr_of_mut!(HISTORY) = HistoryRing::new(); }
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

#[unsafe(no_mangle)]
pub extern "C" fn ie_history_back() -> u32 {
    unsafe {
        if let Some(u) = (*core::ptr::addr_of_mut!(HISTORY)).go_back() {
            let out = &mut *core::ptr::addr_of_mut!(OUT_BUF);
            let n = u.len().min(out.len());
            for i in 0..n { out[i] = u[i]; }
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
            for i in 0..n { out[i] = u[i]; }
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
        let n3 = canonicalize_url(b"hello xp", &mut out);
        assert_eq!(&out[..n3], b"http://frogfind.com/?q=hello+xp");
        let n4 = build_stomp_url(b"/stomp/process?url=", b"http://127.0.0.1:8080/a.html", &mut out);
        assert_eq!(&out[..n4], b"http://127.0.0.1:8080/a.html");
        assert_eq!(classify_security_zone(b"http://127.0.0.1:8080/"), URLZONE_INTRANET);
        assert_eq!(classify_security_zone(b"https://example.com"), URLZONE_INTERNET);
        assert_eq!(should_allow_inline_render(b"app.html", URLZONE_LOCAL_MACHINE), URLPOLICY_ALLOW);

        let mut h = HistoryRing::new();
        h.navigate(b"about:blank");
        h.navigate(b"http://example.com");
        assert!(h.can_go_back());
        assert_eq!(h.go_back(), Some(b"about:blank".as_slice()));
        assert_eq!(h.go_forward(), Some(b"http://example.com".as_slice()));

        let mut f = FavoritesStore::new();
        assert!(f.add(b"Example", b"http://example.com"));
        assert_eq!(f.count, 1);

        let mut px = [0u32; 640 * 80];
        render_chrome_rgba(&mut px, 640, 80, 50, true);
        assert_eq!(px[40 * 640 + 100], 0xFFFF_FFFF); // address bar interior is white
    }
}
