//! Thin `wasm32` C-ABI wrapper around [`vibe_edge::LegacyEdgeApp`].
//!
//! Keeps `vibe-edge` itself `#![forbid(unsafe_code)]` while exporting a minimal
//! linear-memory JSON bridge (`edge_init`, `edge_dispatch`, `edge_snapshot`,
//! `edge_alloc`, `edge_free`, `edge_last_len`) for `src/dom/legacyEdge.ts`.
//!
//! Output buffer layout:
//!   `[u32 little-endian byte_len][utf8_json_bytes...]`
//! Callers read `byte_len` at `ptr`, decode `ptr + 4 .. ptr + 4 + byte_len` as
//! UTF-8 JSON, and release the buffer with `edge_free(ptr, 4 + byte_len)`.

use std::alloc::{Layout, alloc, dealloc};
use std::cell::RefCell;
use std::ptr;
use std::slice;

use vibe_edge::LegacyEdgeApp;

thread_local! {
    static APP: RefCell<Option<LegacyEdgeApp>> = const { RefCell::new(None) };
    static LAST_LEN: RefCell<usize> = const { RefCell::new(0) };
}

fn with_app<R>(f: impl FnOnce(&mut LegacyEdgeApp) -> R) -> R {
    APP.with(|cell| {
        let mut guard = cell.borrow_mut();
        let app = guard.get_or_insert_with(LegacyEdgeApp::new);
        f(app)
    })
}

fn write_length_prefixed(json: &str) -> *mut u8 {
    let bytes = json.as_bytes();
    let total = match bytes.len().checked_add(4) {
        Some(n) => n,
        None => return ptr::null_mut(),
    };
    let out = edge_alloc(total);
    if out.is_null() {
        return ptr::null_mut();
    }
    let len_le = (bytes.len() as u32).to_le_bytes();
    // SAFETY: `out` was allocated with `total == 4 + bytes.len()` bytes.
    unsafe {
        ptr::copy_nonoverlapping(len_le.as_ptr(), out, 4);
        ptr::copy_nonoverlapping(bytes.as_ptr(), out.add(4), bytes.len());
    }
    LAST_LEN.with(|l| *l.borrow_mut() = bytes.len());
    out
}

/// Allocates `len` bytes on the wasm linear memory heap.
#[unsafe(no_mangle)]
pub extern "C" fn edge_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return ptr::null_mut();
    }
    let Ok(layout) = Layout::from_size_align(len, 1) else {
        return ptr::null_mut();
    };
    // SAFETY: layout has non-zero size and alignment 1.
    unsafe { alloc(layout) }
}

/// Frees a buffer previously allocated by `edge_alloc`, `edge_dispatch`, or `edge_snapshot`.
///
/// # Safety
/// `ptr` must be null or a pointer previously returned by `edge_alloc` with exact size `len`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn edge_free(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(len, 1) {
        // SAFETY: caller passes a pointer and exact size returned by `edge_alloc`.
        unsafe { dealloc(ptr, layout) };
    }
}

/// Initializes (or resets) the global `LegacyEdgeApp` instance. Returns `1` on success.
#[unsafe(no_mangle)]
pub extern "C" fn edge_init() -> u32 {
    APP.with(|cell| {
        *cell.borrow_mut() = Some(LegacyEdgeApp::new());
    });
    LAST_LEN.with(|l| *l.borrow_mut() = 0);
    1
}

/// Dispatches a UTF-8 JSON command `(ptr, len)` and returns a length-prefixed UTF-8 JSON response.
///
/// # Safety
/// If `ptr` is non-null and `len > 0`, `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn edge_dispatch(ptr: *const u8, len: usize) -> *mut u8 {
    let cmd_str = if ptr.is_null() || len == 0 {
        ""
    } else {
        // SAFETY: caller provides a valid wasm buffer `(ptr, len)`.
        let bytes = unsafe { slice::from_raw_parts(ptr, len) };
        match std::str::from_utf8(bytes) {
            Ok(s) => s,
            Err(_) => return write_length_prefixed(r#"{"ok":false,"error":"Invalid UTF-8"}"#),
        }
    };
    let response = with_app(|app| app.dispatch_json(cmd_str));
    write_length_prefixed(&response)
}

/// Returns a length-prefixed UTF-8 JSON snapshot of the current `LegacyEdgeApp` state.
#[unsafe(no_mangle)]
pub extern "C" fn edge_snapshot() -> *mut u8 {
    let snap = with_app(|app| app.snapshot_json());
    write_length_prefixed(&snap)
}

/// Returns the byte length (excluding the 4-byte header) of the last payload returned by
/// `edge_dispatch` or `edge_snapshot`.
#[unsafe(no_mangle)]
pub extern "C" fn edge_last_len() -> usize {
    LAST_LEN.with(|l| *l.borrow())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_and_free(ptr: *mut u8) -> String {
        assert!(!ptr.is_null());
        // SAFETY: `ptr` was returned by `write_length_prefixed`.
        let (len, text) = unsafe {
            let mut hdr = [0u8; 4];
            ptr::copy_nonoverlapping(ptr, hdr.as_mut_ptr(), 4);
            let len = u32::from_le_bytes(hdr) as usize;
            let bytes = slice::from_raw_parts(ptr.add(4), len);
            let text = std::str::from_utf8(bytes).unwrap().to_string();
            (len, text)
        };
        assert_eq!(edge_last_len(), len);
        // SAFETY: `ptr` was allocated with `4 + len` bytes.
        unsafe { edge_free(ptr, 4 + len) };
        text
    }

    #[test]
    fn c_abi_init_dispatch_and_snapshot_roundtrip() {
        assert_eq!(edge_init(), 1);
        let snap = read_and_free(edge_snapshot());
        assert!(snap.contains("\"theme\":\"Light\""));

        let cmd = br#"{"cmd":"set_theme","theme":"Dark"}"#;
        let buf = edge_alloc(cmd.len());
        // SAFETY: `buf` has `cmd.len()` bytes.
        let resp_ptr = unsafe {
            ptr::copy_nonoverlapping(cmd.as_ptr(), buf, cmd.len());
            let p = edge_dispatch(buf, cmd.len());
            edge_free(buf, cmd.len());
            p
        };
        let resp = read_and_free(resp_ptr);
        assert!(resp.contains("\"ok\":true"));
        assert!(resp.contains("\"theme\":\"Dark\""));
    }
}
