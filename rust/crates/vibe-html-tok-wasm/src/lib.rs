//! Standalone zero-import `no_std` Rust/WASM HTML/CSS tokenizer & selector matcher
//! for `src/nt/x86hle/htmlRenderer.ts` (11,360 lines, #1 largest file in `src/nt/`).

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const HTML_TOK_VERSION: u32 = 1;
const BUF_CAP: usize = 16384;

pub const TOK_TEXT: u32 = 1;
pub const TOK_OPEN_TAG: u32 = 2;
pub const TOK_CLOSE_TAG: u32 = 3;
pub const TOK_COMMENT: u32 = 4;
pub const TOK_DOCTYPE: u32 = 5;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct HtmlStats {
    pub total_tokens: u32,
    pub open_tags: u32,
    pub close_tags: u32,
    pub text_nodes: u32,
    pub comments: u32,
    pub attrs: u32,
}

#[inline] fn ascii_lower(b: u8) -> u8 { if b >= b'A' && b <= b'Z' { b + 32 } else { b } }

fn eq_icase(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() { return false; }
    for i in 0..a.len() {
        if ascii_lower(a[i]) != ascii_lower(b[i]) { return false; }
    }
    true
}

/// Scans an HTML document buffer and collects token/tag/attribute statistics.
pub fn scan_html(html: &[u8]) -> HtmlStats {
    let mut st = HtmlStats::default();
    let mut i = 0usize;
    let n = html.len();
    while i < n {
        if html[i] == b'<' {
            if i + 4 <= n && &html[i..i + 4] == b"<!--" {
                st.comments += 1;
                st.total_tokens += 1;
                i += 4;
                while i + 3 <= n && &html[i..i + 3] != b"-->" { i += 1; }
                i = (i + 3).min(n);
                continue;
            }
            if i + 2 <= n && html[i + 1] == b'!' {
                st.total_tokens += 1;
                while i < n && html[i] != b'>' { i += 1; }
                if i < n { i += 1; }
                continue;
            }
            if i + 2 <= n && html[i + 1] == b'/' {
                st.close_tags += 1;
                st.total_tokens += 1;
                while i < n && html[i] != b'>' { i += 1; }
                if i < n { i += 1; }
                continue;
            }
            // Open tag
            st.open_tags += 1;
            st.total_tokens += 1;
            i += 1;
            // Skip tag name
            while i < n && !matches!(html[i], b' ' | b'\t' | b'\r' | b'\n' | b'>' | b'/') {
                i += 1;
            }
            // Count attributes
            let mut in_quote = 0u8;
            while i < n {
                let b = html[i];
                if in_quote != 0 {
                    if b == in_quote { in_quote = 0; }
                    i += 1;
                    continue;
                }
                if b == b'"' || b == b'\'' {
                    in_quote = b;
                    i += 1;
                    continue;
                }
                if b == b'=' {
                    st.attrs += 1;
                } else if b == b'>' {
                    i += 1;
                    break;
                }
                i += 1;
            }
        } else {
            let start = i;
            let mut non_ws = false;
            while i < n && html[i] != b'<' {
                if !matches!(html[i], b' ' | b'\t' | b'\r' | b'\n') {
                    non_ws = true;
                }
                i += 1;
            }
            if i > start && non_ws {
                st.text_nodes += 1;
                st.total_tokens += 1;
            }
        }
    }
    st
}

/// Simple CSS selector matcher for element `(tag, id, class)` against selector (`tag`, `#id`, `.class`, `*`).
pub fn match_simple_selector(sel: &[u8], tag: &[u8], id: &[u8], cls: &[u8]) -> bool {
    if sel.is_empty() { return false; }
    if sel == b"*" { return true; }
    if sel[0] == b'#' {
        return eq_icase(&sel[1..], id);
    }
    if sel[0] == b'.' {
        let want = &sel[1..];
        let mut s = 0usize;
        while s < cls.len() {
            while s < cls.len() && cls[s] == b' ' { s += 1; }
            let mut e = s;
            while e < cls.len() && cls[e] != b' ' { e += 1; }
            if e > s && eq_icase(&cls[s..e], want) {
                return true;
            }
            s = e;
        }
        return false;
    }
    eq_icase(sel, tag)
}

static mut IN_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut META_BUF: [u8; 512] = [0; 512];
static mut LAST_STATS: HtmlStats = HtmlStats { total_tokens: 0, open_tags: 0, close_tags: 0, text_nodes: 0, comments: 0, attrs: 0 };

#[unsafe(no_mangle)] pub extern "C" fn html_tok_version() -> u32 { HTML_TOK_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn html_tok_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn html_tok_meta_ptr() -> *mut u8 { core::ptr::addr_of_mut!(META_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn html_tok_stats_ptr() -> *const HtmlStats { core::ptr::addr_of!(LAST_STATS) }

#[unsafe(no_mangle)]
pub extern "C" fn html_tok_scan(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let st = scan_html(&(&*core::ptr::addr_of!(IN_BUF))[..n]);
        LAST_STATS = st;
        st.total_tokens
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn html_tok_match_selector(sel_len: u32, tag_len: u32, id_len: u32, cls_len: u32) -> u32 {
    let sl = (sel_len as usize).min(512);
    let tl = (tag_len as usize).min(512 - sl);
    let il = (id_len as usize).min(512 - sl - tl);
    let cl = (cls_len as usize).min(512 - sl - tl - il);
    unsafe {
        let m = &*core::ptr::addr_of!(META_BUF);
        let sel = &m[..sl];
        let tag = &m[sl..sl + tl];
        let id = &m[sl + tl..sl + tl + il];
        let cls = &m[sl + tl + il..sl + tl + il + cl];
        if match_simple_selector(sel, tag, id, cls) { 1 } else { 0 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_scan_and_selector() {
        let doc = b"<!DOCTYPE html><!--hi--><div id=\"main\" class=\"a b\">Hello</div>";
        let st = scan_html(doc);
        assert_eq!((st.open_tags, st.close_tags, st.text_nodes, st.comments, st.attrs), (1, 1, 1, 1, 2));
        assert!(match_simple_selector(b".b", b"div", b"main", b"a b"));
        assert!(match_simple_selector(b"#MAIN", b"div", b"main", b"a b"));
        assert!(match_simple_selector(b"DIV", b"div", b"main", b"a b"));
        assert!(!match_simple_selector(b".c", b"div", b"main", b"a b"));
    }
}
