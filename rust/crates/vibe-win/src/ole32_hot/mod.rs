//! Zero-dependency `#![forbid(unsafe_code)]` 1:1 Rust rewrite of the hottest
//! `ole32.dll`, `combase.dll`, and `oleaut32.dll` runtime paths:
//! `CoTaskMemAlloc`/`Realloc`/`Free`, `CoInitializeEx`/`CoCreateInstance`/`IUnknown_Set`,
//! `IStream` over `HGLOBAL`, OLE drag-and-drop and clipboard, `BSTR`, `VARIANT`
//! coercion matrix, `SAFEARRAY`, and `PROPVARIANT`.

#![forbid(unsafe_code)]

pub mod com_runtime;
pub mod oleaut;

pub use com_runtime::{
    clsid_from_string, failed, is_equal_guid, string_from_guid2, string_from_guid2_utf16,
    succeeded, ApartmentMode, ClassCookie, ClassRegistration, ClipboardDataObject, Clsid,
    ComApartmentRuntime, ComObject, ComObjectId, CoTaskMemAllocator, CoTaskPtr, Guid, HGlobal,
    HResult, Hwnd, Iid, MemoryStream, MultiQiResult, OleDragClipboard, StatStg, ThreadId,
    CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, CLIPBRD_E_CANT_OPEN, CLSCTX_ALL,
    CLSCTX_INPROC_HANDLER, CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, CLSCTX_REMOTE_SERVER,
    CLSID_APPLICATION_ACTIVATION_MANAGER, CLSID_DRAG_DROP_HELPER, CLSID_FILE_OPEN_DIALOG,
    CLSID_KNOWN_FOLDER_MANAGER, CLSID_SHELL_LINK, CLSID_TASKBAR_LIST, COINIT_APARTMENTTHREADED,
    COINIT_DISABLE_OLE1DDE, COINIT_MULTITHREADED, COINIT_SPEED_OVER_MEMORY,
    CO_E_ALREADYINITIALIZED, CO_E_CLASSSTRING, CO_E_NOTINITIALIZED, CO_E_OBJNOTREG,
    CO_S_NOTALLINTERFACES, CF_BITMAP, CF_HDROP, CF_TEXT, CF_UNICODETEXT, DISP_E_ARRAYISLOCKED,
    DISP_E_BADINDEX, DISP_E_BADVARTYPE, DISP_E_OVERFLOW, DISP_E_TYPEMISMATCH,
    DRAGDROP_E_ALREADYREGISTERED, DRAGDROP_E_INVALIDHWND, DRAGDROP_E_NOTREGISTERED,
    DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, DROPEFFECT_COPY,
    DROPEFFECT_LINK, DROPEFFECT_MOVE, DROPEFFECT_NONE, DROPEFFECT_SCROLL, E_ABORT, E_ACCESSDENIED,
    E_FAIL, E_HANDLE, E_INVALIDARG, E_NOINTERFACE, E_NOTIMPL, E_OUTOFMEMORY, E_POINTER,
    E_UNEXPECTED, IID_IAPPLICATIONACTIVATIONMANAGER, IID_ICLASSFACTORY, IID_IDATAOBJECT,
    IID_IDISPATCH, IID_IDROPSOURCE, IID_IDROPTARGET, IID_IDROPTARGETHELPER, IID_IFILEOPENDIALOG,
    IID_IKNOWNFOLDERMANAGER, IID_ISHELLLINKW, IID_ISTREAM, IID_ITASKBARLIST, IID_ITASKBARLIST3,
    IID_IUNKNOWN, REGCLS_MULTIPLEUSE, REGCLS_MULTI_SEPARATE, REGCLS_SINGLEUSE, REGCLS_SUSPENDED,
    REGDB_E_CLASSNOTREG, RPC_E_CHANGED_MODE, STGTY_STREAM, STG_E_INVALIDFUNCTION,
    STG_E_INVALIDPOINTER, STG_E_MEDIUMFULL, STG_E_SEEKERROR, STREAM_SEEK_CUR, STREAM_SEEK_END,
    STREAM_SEEK_SET, S_FALSE, S_OK,
};
pub use oleaut::{
    prop_variant_clear, prop_variant_copy, prop_variant_init, safe_array_access_data,
    safe_array_create, safe_array_destroy, safe_array_get_element, safe_array_get_lbound,
    safe_array_get_ubound, safe_array_put_element, safe_array_unaccess_data, sys_alloc_string,
    sys_alloc_string_len, sys_alloc_string_utf16, sys_free_string, sys_realloc_string,
    sys_string_byte_len, sys_string_len, variant_change_type, variant_clear, variant_copy,
    variant_init, Bstr, PropVariant, SafeArray, SafeArrayBound, Variant, VARIANT_ALPHABOOL,
    VARIANT_FALSE, VARIANT_LOCALBOOL, VARIANT_NOUSEROVERRIDE, VARIANT_NOVALUEPROP, VARIANT_TRUE,
    VT_ARRAY, VT_BLOB, VT_BOOL, VT_BSTR, VT_CLSID, VT_DISPATCH, VT_EMPTY, VT_FILETIME, VT_I2,
    VT_I4, VT_I8, VT_LPWSTR, VT_NULL, VT_R4, VT_R8, VT_UI4, VT_UI8, VT_UNKNOWN, VT_VECTOR,
};

use std::collections::HashMap;

/// Unified `ole32.dll` + `combase.dll` + `oleaut32.dll` hot runtime combining
/// the COM task allocator, apartment/class-object runtime, `IStream` table,
/// and OLE drag-and-drop / clipboard host.
#[derive(Debug, Clone)]
pub struct Ole32HotRuntime {
    pub allocator: CoTaskMemAllocator,
    pub com: ComApartmentRuntime,
    pub drag_clip: OleDragClipboard,
    streams: HashMap<ComObjectId, MemoryStream>,
    next_hglobal: HGlobal,
}

impl Default for Ole32HotRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl Ole32HotRuntime {
    pub fn new() -> Self {
        Self {
            allocator: CoTaskMemAllocator::new(),
            com: ComApartmentRuntime::new(),
            drag_clip: OleDragClipboard::new(),
            streams: HashMap::new(),
            next_hglobal: 0x2000_0000,
        }
    }

    /// `CreateStreamOnHGlobal`: creates an `IStream` object backed by `hglobal`
    /// (allocating a synthetic `HGLOBAL` handle if `hglobal == 0`) and returns its `ComObjectId`.
    pub fn create_stream_on_hglobal(
        &mut self,
        hglobal: HGlobal,
        initial_data: Vec<u8>,
        delete_on_release: bool,
    ) -> ComObjectId {
        let hg = if hglobal == 0 {
            let h = self.next_hglobal;
            self.next_hglobal += 0x1000;
            h
        } else {
            hglobal
        };
        let obj_id = self
            .com
            .create_custom_object(Guid::ZERO, vec![IID_IUNKNOWN, IID_ISTREAM], "MemoryStream");
        self.streams.insert(
            obj_id,
            MemoryStream::create_stream_on_hglobal(hg, initial_data, delete_on_release),
        );
        obj_id
    }

    /// `GetHGlobalFromStream`.
    pub fn get_hglobal_from_stream(&self, stream_id: ComObjectId) -> Result<HGlobal, HResult> {
        self.streams
            .get(&stream_id)
            .map(MemoryStream::get_hglobal_from_stream)
            .ok_or(E_INVALIDARG)
    }

    pub fn stream(&self, stream_id: ComObjectId) -> Option<&MemoryStream> {
        self.streams.get(&stream_id)
    }

    pub fn stream_mut(&mut self, stream_id: ComObjectId) -> Option<&mut MemoryStream> {
        self.streams.get_mut(&stream_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guid_parse_format_and_shell_clsids() {
        let parsed = clsid_from_string("{56fdf344-fd6d-11d0-958a-006097c9a090}").unwrap();
        assert!(is_equal_guid(&parsed, &CLSID_TASKBAR_LIST));
        assert_eq!(
            string_from_guid2(&parsed),
            "{56FDF344-FD6D-11D0-958A-006097C9A090}"
        );

        let bare = clsid_from_string("00021401-0000-0000-C000-000000000046").unwrap();
        assert!(is_equal_guid(&bare, &CLSID_SHELL_LINK));

        // UTF-16 StringFromGUID2 buffer check
        let mut small = [0u16; 10];
        assert_eq!(string_from_guid2_utf16(&CLSID_SHELL_LINK, &mut small), 0);
        let mut wide = [0u16; 39];
        assert_eq!(string_from_guid2_utf16(&CLSID_SHELL_LINK, &mut wide), 39);
        assert_eq!(wide[38], 0);

        // Wire-format round trip
        let raw = CLSID_FILE_OPEN_DIALOG.to_bytes_le();
        assert_eq!(Guid::from_bytes_le(raw), CLSID_FILE_OPEN_DIALOG);

        // Invalid syntax returns CO_E_CLASSSTRING
        assert_eq!(clsid_from_string("not-a-guid"), Err(CO_E_CLASSSTRING));
        assert_eq!(
            clsid_from_string("{56FDF344-FD6D-11D0-958A-006097C9A090"),
            Err(CO_E_CLASSSTRING)
        );
    }

    #[test]
    fn com_apartment_sta_mta_conflict() {
        let mut com = ComApartmentRuntime::new();
        let tid = 101;

        // First STA init -> S_OK
        assert_eq!(com.co_initialize_ex(tid, COINIT_APARTMENTTHREADED), S_OK);
        assert_eq!(com.apartment_mode(tid), Some(ApartmentMode::Sta));
        assert_eq!(com.apartment_init_count(tid), 1);

        // Nested STA init -> S_FALSE, refcount increments
        assert_eq!(
            com.co_initialize_ex(tid, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE),
            S_FALSE
        );
        assert_eq!(com.apartment_init_count(tid), 2);

        // Switching to MTA while STA is active -> RPC_E_CHANGED_MODE, count unchanged
        assert_eq!(
            com.co_initialize_ex(tid, COINIT_MULTITHREADED),
            RPC_E_CHANGED_MODE
        );
        assert_eq!(com.apartment_init_count(tid), 2);

        // Uninitialize twice, then MTA init succeeds
        assert!(com.co_uninitialize(tid));
        assert_eq!(com.apartment_init_count(tid), 1);
        assert!(com.co_uninitialize(tid));
        assert_eq!(com.apartment_mode(tid), None);
        assert!(!com.co_uninitialize(tid));

        assert_eq!(com.co_initialize_ex(tid, COINIT_MULTITHREADED), S_OK);
        assert_eq!(com.apartment_mode(tid), Some(ApartmentMode::Mta));
        assert_eq!(
            com.co_initialize_ex(tid, COINIT_APARTMENTTHREADED),
            RPC_E_CHANGED_MODE
        );
    }

    #[test]
    fn co_create_instance_and_iunknown_refcount() {
        let mut com = ComApartmentRuntime::new();
        let tid = 7;

        // Uninitialized thread fails with CO_E_NOTINITIALIZED
        assert_eq!(
            com.co_create_instance(
                tid,
                &CLSID_TASKBAR_LIST,
                0,
                CLSCTX_INPROC_SERVER,
                &IID_ITASKBARLIST3
            ),
            Err(CO_E_NOTINITIALIZED)
        );

        assert_eq!(com.co_initialize_ex(tid, COINIT_APARTMENTTHREADED), S_OK);

        // All 6 pre-registered Shell/Explorer CLSIDs instantiate cleanly
        let shell_pairs = [
            (CLSID_TASKBAR_LIST, IID_ITASKBARLIST3),
            (CLSID_SHELL_LINK, IID_ISHELLLINKW),
            (CLSID_KNOWN_FOLDER_MANAGER, IID_IKNOWNFOLDERMANAGER),
            (CLSID_DRAG_DROP_HELPER, IID_IDROPTARGETHELPER),
            (CLSID_FILE_OPEN_DIALOG, IID_IFILEOPENDIALOG),
            (
                CLSID_APPLICATION_ACTIVATION_MANAGER,
                IID_IAPPLICATIONACTIVATIONMANAGER,
            ),
        ];
        for (clsid, iid) in shell_pairs {
            let obj = com
                .co_create_instance(tid, &clsid, 0, CLSCTX_INPROC_SERVER, &iid)
                .unwrap();
            assert_eq!(com.ref_count(obj), 1);
            assert_eq!(com.release(obj), 0);
            assert!(com.get_object(obj).is_none());
        }

        // Custom class object registration, CoGetClassObject, CoCreateInstanceEx, and Revoke
        let custom_clsid = clsid_from_string("{11111111-2222-3333-4444-555555555555}").unwrap();
        let factory = com.create_custom_object(
            custom_clsid,
            vec![IID_IUNKNOWN, IID_ICLASSFACTORY],
            "CustomFactory",
        );
        let cookie = com
            .co_register_class_object(
                custom_clsid,
                factory,
                CLSCTX_INPROC_SERVER,
                REGCLS_MULTIPLEUSE,
                vec![IID_IUNKNOWN, IID_IDISPATCH],
            )
            .unwrap();
        let got_factory = com
            .co_get_class_object(tid, &custom_clsid, CLSCTX_INPROC_SERVER, &IID_ICLASSFACTORY)
            .unwrap();
        assert_eq!(got_factory, factory);
        com.release(got_factory);

        let (hr, mqi) = com
            .co_create_instance_ex(
                tid,
                &custom_clsid,
                0,
                CLSCTX_INPROC_SERVER,
                &[IID_IDISPATCH, IID_ISTREAM],
            )
            .unwrap();
        assert_eq!(hr, CO_S_NOTALLINTERFACES);
        assert_eq!(mqi[0].hr, S_OK);
        assert_eq!(mqi[1].hr, E_NOINTERFACE);
        let obj = mqi[0].object;
        assert_eq!(com.ref_count(obj), 1);

        // IUnknown_Set: self-assign with refcount == 1 must keep object alive
        let mut slot = obj;
        com.iunknown_set(&mut slot, obj);
        assert_eq!(slot, obj);
        assert_eq!(com.ref_count(obj), 1);

        // QueryInterface increments refcount; IUnknown_Set to 0 releases
        let qi = com.query_interface(obj, &IID_IUNKNOWN).unwrap();
        assert_eq!(qi, obj);
        assert_eq!(com.ref_count(obj), 2);
        com.iunknown_set(&mut slot, 0);
        assert_eq!(slot, 0);
        assert_eq!(com.ref_count(obj), 1);
        assert_eq!(com.release(qi), 0);

        assert_eq!(com.co_revoke_class_object(cookie), S_OK);
        assert_eq!(
            com.co_create_instance(tid, &custom_clsid, 0, CLSCTX_INPROC_SERVER, &IID_IUNKNOWN),
            Err(REGDB_E_CLASSNOTREG)
        );
    }

    #[test]
    fn co_task_mem_alloc_realloc_free_and_double_free() {
        let mut alloc = CoTaskMemAllocator::new();

        // NULL free is a safe no-op
        assert!(alloc.co_task_mem_free(0));
        assert_eq!(alloc.double_free_count(), 0);

        let p = alloc.co_task_mem_alloc(32);
        assert_ne!(p, 0);
        assert_eq!(p % 16, 0);
        assert_eq!(alloc.alloc_size(p), Some(32));
        assert!(alloc.write(p, b"explorer.exe"));

        // Grow preserves bytes and zero-fills tail
        let p2 = alloc.co_task_mem_realloc(p, 64);
        assert_eq!(p2, p);
        assert_eq!(alloc.alloc_size(p2), Some(64));
        assert_eq!(&alloc.read(p2).unwrap()[..12], b"explorer.exe");
        assert_eq!(alloc.read(p2).unwrap()[63], 0);

        // Shrink truncates cleanly
        let p3 = alloc.co_task_mem_realloc(p2, 8);
        assert_eq!(alloc.read(p3).unwrap(), b"explorer");

        // Free once succeeds; second free triggers double-free protection
        assert!(alloc.co_task_mem_free(p3));
        assert_eq!(alloc.live_count(), 0);
        assert!(!alloc.co_task_mem_free(p3));
        assert_eq!(alloc.double_free_count(), 1);

        // Realloc(NULL, N) allocates; Realloc(ptr, 0) frees and returns 0
        let p4 = alloc.co_task_mem_realloc(0, 16);
        assert_ne!(p4, 0);
        assert_eq!(alloc.co_task_mem_realloc(p4, 0), 0);
        assert_eq!(alloc.live_count(), 0);
    }

    #[test]
    fn memory_stream_istream_operations() {
        let mut rt = Ole32HotRuntime::new();
        let sid = rt.create_stream_on_hglobal(0, Vec::new(), true);
        let hg = rt.get_hglobal_from_stream(sid).unwrap();
        assert_ne!(hg, 0);

        let stm = rt.stream_mut(sid).unwrap();
        assert_eq!(stm.write(b"Hello, COM!"), (S_OK, 11));
        assert_eq!(stm.stat().cb_size, 11);
        assert_eq!(stm.stat().stg_type, STGTY_STREAM);

        // Negative seek past start returns STG_E_SEEKERROR
        assert_eq!(stm.seek(-50, STREAM_SEEK_CUR), Err(STG_E_SEEKERROR));
        assert_eq!(stm.seek(0, STREAM_SEEK_SET), Ok(0));

        let mut buf = [0u8; 5];
        assert_eq!(stm.read(&mut buf), (S_OK, 5));
        assert_eq!(&buf, b"Hello");

        // Clone has independent seek cursor
        let mut cloned = stm.clone_stream();
        assert_eq!(cloned.seek(0, STREAM_SEEK_SET), Ok(0));
        assert_eq!(stm.position(), 5);

        // Read past EOF returns S_FALSE with remaining bytes
        let mut tail = [0u8; 16];
        let (hr, n) = stm.read(&mut tail);
        assert_eq!(hr, S_FALSE);
        assert_eq!(n, 6);
        assert_eq!(&tail[..6], b", COM!");

        // SetSize truncates without moving cursor
        assert_eq!(stm.set_size(5), S_OK);
        assert_eq!(stm.stat().cb_size, 5);
        assert_eq!(stm.data(), b"Hello");
    }

    #[test]
    fn ole_drag_drop_and_clipboard() {
        let mut dc = OleDragClipboard::new();
        let hwnd = 0x0012_0400;

        assert_eq!(dc.register_drag_drop(0, 10), DRAGDROP_E_INVALIDHWND);
        assert_eq!(dc.register_drag_drop(hwnd, 10), S_OK);
        assert_eq!(
            dc.register_drag_drop(hwnd, 11),
            DRAGDROP_E_ALREADYREGISTERED
        );

        let (hr, effect) = dc.do_drag_drop(20, 21, hwnd, DROPEFFECT_COPY | DROPEFFECT_MOVE);
        assert_eq!(hr, DRAGDROP_S_DROP);
        assert_eq!(effect, DROPEFFECT_COPY);

        assert_eq!(dc.revoke_drag_drop(hwnd), S_OK);
        assert_eq!(dc.revoke_drag_drop(hwnd), DRAGDROP_E_NOTREGISTERED);
        assert_eq!(
            dc.do_drag_drop(20, 21, hwnd, DROPEFFECT_COPY),
            (DRAGDROP_S_CANCEL, DROPEFFECT_NONE)
        );

        // Clipboard set, get, is_current, and flush
        let payload = ClipboardDataObject::new(99).with_format(CF_TEXT, b"copied\0".to_vec());
        assert_eq!(dc.ole_set_clipboard(Some(payload)), S_OK);
        assert_eq!(dc.ole_is_current_clipboard(99), S_OK);
        assert_eq!(
            dc.ole_get_clipboard().unwrap().get_format(CF_TEXT),
            Some(b"copied\0".as_slice())
        );

        assert_eq!(dc.ole_flush_clipboard(), S_OK);
        assert!(dc.is_flushed());
        assert_eq!(dc.ole_is_current_clipboard(99), S_FALSE);
        // Flushed data remains available for paste
        assert_eq!(
            dc.ole_get_clipboard().unwrap().get_format(CF_TEXT),
            Some(b"copied\0".as_slice())
        );
    }

    #[test]
    fn bstr_utf16le_prefix_and_lifecycle() {
        let mut b = sys_alloc_string("Win32");
        assert_eq!(sys_string_len(&b), 5);
        assert_eq!(sys_string_byte_len(&b), 10);
        assert_eq!(b.to_string_lossy(), "Win32");

        // Verify exact binary layout: [10u32 LE][UTF-16LE "Win32"][0x00, 0x00]
        let raw = b.as_raw_bytes().unwrap();
        assert_eq!(raw.len(), 4 + 10 + 2);
        assert_eq!(&raw[0..4], &10u32.to_le_bytes());
        assert_eq!(&raw[4..6], &(b'W' as u16).to_le_bytes());
        assert_eq!(&raw[14..16], &[0u8, 0u8]);

        // Embedded NUL preserved by SysAllocStringLen
        let with_nul = sys_alloc_string_len(&[b'A' as u16, 0, b'B' as u16], 3);
        assert_eq!(sys_string_len(&with_nul), 3);
        assert_eq!(sys_string_byte_len(&with_nul), 6);
        assert_eq!(with_nul.to_utf16(), vec![b'A' as u16, 0, b'B' as u16]);

        assert!(sys_realloc_string(&mut b, "COM"));
        assert_eq!(sys_string_len(&b), 3);
        assert_eq!(b.to_string_lossy(), "COM");

        sys_free_string(&mut b);
        assert!(b.is_null());
        assert_eq!(sys_string_len(&b), 0);
        assert_eq!(sys_string_byte_len(&b), 0);
    }

    #[test]
    fn variant_change_type_coercion_matrix() {
        let mut dst = variant_init();
        assert_eq!(dst.vt(), VT_EMPTY);

        // String -> I4 -> R8 -> BSTR
        let s = Variant::Bstr(sys_alloc_string("42"));
        assert_eq!(variant_change_type(&mut dst, &s, 0, VT_I4), S_OK);
        assert_eq!(dst, Variant::I4(42));

        let mut f = Variant::Empty;
        assert_eq!(variant_change_type(&mut f, &dst, 0, VT_R8), S_OK);
        assert_eq!(f, Variant::R8(42.0));

        let mut bstr_out = Variant::Empty;
        assert_eq!(variant_change_type(&mut bstr_out, &dst, 0, VT_BSTR), S_OK);
        assert_eq!(bstr_out, Variant::Bstr(sys_alloc_string("42")));

        // Bool coercions (VARIANT_TRUE = -1, VARIANT_ALPHABOOL = "True")
        let mut b = Variant::Empty;
        assert_eq!(
            variant_change_type(&mut b, &Variant::Bstr(sys_alloc_string("true")), 0, VT_BOOL),
            S_OK
        );
        assert_eq!(b.as_variant_bool(), Some(VARIANT_TRUE));

        let mut i = Variant::Empty;
        assert_eq!(variant_change_type(&mut i, &b, 0, VT_I2), S_OK);
        assert_eq!(i, Variant::I2(-1));

        let mut alpha = Variant::Empty;
        assert_eq!(
            variant_change_type(&mut alpha, &b, VARIANT_ALPHABOOL, VT_BSTR),
            S_OK
        );
        assert_eq!(alpha, Variant::Bstr(sys_alloc_string("True")));

        // Overflow & type mismatch checks
        let mut ov = Variant::Empty;
        assert_eq!(
            variant_change_type(&mut ov, &Variant::I4(40_000), 0, VT_I2),
            DISP_E_OVERFLOW
        );
        assert_eq!(
            variant_change_type(&mut ov, &Variant::I4(-1), 0, VT_UI4),
            DISP_E_OVERFLOW
        );
        assert_eq!(
            variant_change_type(
                &mut ov,
                &Variant::Bstr(sys_alloc_string("abc")),
                0,
                VT_I4
            ),
            DISP_E_TYPEMISMATCH
        );
        assert_eq!(
            variant_change_type(&mut ov, &Variant::Null, 0, VT_I4),
            DISP_E_TYPEMISMATCH
        );

        // Copy and clear
        let mut copy = Variant::Empty;
        assert_eq!(variant_copy(&mut copy, &dst), S_OK);
        assert_eq!(copy, Variant::I4(42));
        assert_eq!(variant_clear(&mut copy), S_OK);
        assert_eq!(copy, Variant::Empty);
    }

    #[test]
    fn safe_array_1d_and_2d_with_locking() {
        let bounds = [
            SafeArrayBound {
                c_elements: 3,
                l_lbound: 1,
            },
            SafeArrayBound {
                c_elements: 2,
                l_lbound: 10,
            },
        ];
        let mut sa = safe_array_create(VT_I4, &bounds).unwrap();
        assert_eq!(safe_array_get_lbound(&sa, 1), Ok(1));
        assert_eq!(safe_array_get_ubound(&sa, 1), Ok(3));
        assert_eq!(safe_array_get_lbound(&sa, 2), Ok(10));
        assert_eq!(safe_array_get_ubound(&sa, 2), Ok(11));
        assert_eq!(safe_array_get_lbound(&sa, 0), Err(DISP_E_BADINDEX));

        assert_eq!(safe_array_put_element(&mut sa, &[2, 11], Variant::I4(777)), S_OK);
        assert_eq!(safe_array_get_element(&sa, &[2, 11]), Ok(Variant::I4(777)));
        assert_eq!(
            safe_array_get_element(&sa, &[0, 10]),
            Err(DISP_E_BADINDEX)
        );

        // Lock prevents destroy until unaccessed
        let data = safe_array_access_data(&mut sa).unwrap();
        assert_eq!(data.len(), 6);
        assert_eq!(sa.lock_count(), 1);

        let mut holder = Some(sa);
        assert_eq!(safe_array_destroy(&mut holder), DISP_E_ARRAYISLOCKED);
        assert_eq!(safe_array_unaccess_data(holder.as_mut().unwrap()), S_OK);
        assert_eq!(safe_array_destroy(&mut holder), S_OK);
        assert!(holder.is_none());
    }

    #[test]
    fn prop_variant_explorer_property_store() {
        let mut pv = prop_variant_init();
        assert_eq!(pv.vt(), VT_EMPTY);

        let src = PropVariant::VectorLpWstr(vec![
            "System.ItemNameDisplay".to_string(),
            "explorer.exe".to_string(),
        ]);
        assert_eq!(src.vt(), VT_VECTOR | VT_LPWSTR);
        assert_eq!(prop_variant_copy(&mut pv, &src), S_OK);
        assert_eq!(pv, src);

        assert_eq!(prop_variant_clear(&mut pv), S_OK);
        assert_eq!(pv, PropVariant::Empty);

        let clsid_pv = PropVariant::Clsid(CLSID_KNOWN_FOLDER_MANAGER);
        assert_eq!(clsid_pv.vt(), VT_CLSID);
    }
}
