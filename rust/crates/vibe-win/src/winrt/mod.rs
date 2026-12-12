//! Windows Runtime (WinRT) and COM+ subsystem for vibeOS:
//! `combase.dll`, `CoreMessaging.dll`, `twinapi.appcore.dll`, and minimal
//! ECMA-335 `.winmd` metadata resolution.
//!
//! Submodules:
//! - [`combase`]: `combase.dll` WinRT and COM+ runtime (`HString`, apartment
//!   initialization, activation factories, `CoCreateInstanceEx`, agile
//!   reference table).
//! - [`core_messaging`]: `CoreMessaging.dll` (`DispatcherQueueController`,
//!   `DispatcherQueue`, timers, priority scheduling) and `twinapi.appcore.dll`
//!   (`CoreWindow`, `CoreDispatcher`, `CoreApplicationView`, `ApplicationView`).
//! - [`winmd`]: Minimal ECMA-335 `.winmd` metadata registry (`WinMdRegistry`,
//!   `TypeDef`, GUID/IID lookup, method signatures, `RoResolveNamespace`).
//!
//! Zero external crate dependencies; compiles cleanly on both `x86_64` and
//! `wasm32-unknown-unknown`.

use std::fmt;

pub mod combase;
pub mod core_messaging;
pub mod winmd;

/// Win32 / COM / WinRT HRESULT status code.
pub type HResult = i32;

/// Operation succeeded.
pub const S_OK: HResult = 0;
/// Operation succeeded with an alternate false-like result (for example,
/// repeated apartment initialization in the same mode).
pub const S_FALSE: HResult = 1;
/// Some, but not all, requested interfaces in `CoCreateInstanceEx` were found.
pub const CO_S_NOTALLINTERFACES: HResult = 0x0008_0012_u32 as i32;

/// Unspecified failure.
pub const E_FAIL: HResult = 0x8000_4005_u32 as i32;
/// Invalid argument.
pub const E_INVALIDARG: HResult = 0x8007_0057_u32 as i32;
/// Out of memory.
pub const E_OUTOFMEMORY: HResult = 0x8007_000E_u32 as i32;
/// Invalid pointer.
pub const E_POINTER: HResult = 0x8000_4003_u32 as i32;
/// No such interface supported.
pub const E_NOINTERFACE: HResult = 0x8000_4002_u32 as i32;
/// Not implemented.
pub const E_NOTIMPL: HResult = 0x8000_4001_u32 as i32;
/// COM / WinRT has not been initialized on this thread.
pub const CO_E_NOTINITIALIZED: HResult = 0x8004_01F0_u32 as i32;
/// Cannot change thread mode after it is set.
pub const RPC_E_CHANGED_MODE: HResult = 0x8001_0106_u32 as i32;
/// ClassFactory cannot supply requested class.
pub const CLASS_E_CLASSNOTAVAILABLE: HResult = 0x8004_0111_u32 as i32;
/// Class not registered.
pub const REGDB_E_CLASSNOTREG: HResult = 0x8004_0154_u32 as i32;
/// Typename or Namespace was not found in metadata file.
pub const RO_E_METADATA_NAME_NOT_FOUND: HResult = 0x8000_000F_u32 as i32;
/// Name is a namespace rather than a type.
pub const RO_E_METADATA_NAME_IS_NAMESPACE: HResult = 0x8000_0010_u32 as i32;
/// The object has been closed.
pub const RO_E_CLOSED: HResult = 0x8000_0013_u32 as i32;

/// Returns `true` when an `HResult` represents success (`>= 0`).
#[inline]
pub const fn succeeded(hr: HResult) -> bool {
    hr >= 0
}

/// Returns `true` when an `HResult` represents failure (`< 0`).
#[inline]
pub const fn failed(hr: HResult) -> bool {
    hr < 0
}

/// 128-bit COM / WinRT GUID (CLSID / IID).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Default)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

impl Guid {
    pub const fn new(data1: u32, data2: u16, data3: u16, data4: [u8; 8]) -> Self {
        Self {
            data1,
            data2,
            data3,
            data4,
        }
    }

    /// Parses a GUID string in `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` format
    /// (optional surrounding `{}` braces are accepted).
    pub fn parse(input: &str) -> Option<Self> {
        let s = input.trim();
        let s = s
            .strip_prefix('{')
            .and_then(|rest| rest.strip_suffix('}'))
            .unwrap_or(s);
        let parts: Vec<&str> = s.split('-').collect();
        if parts.len() != 5 {
            return None;
        }
        if parts[0].len() != 8
            || parts[1].len() != 4
            || parts[2].len() != 4
            || parts[3].len() != 4
            || parts[4].len() != 12
        {
            return None;
        }
        let data1 = u32::from_str_radix(parts[0], 16).ok()?;
        let data2 = u16::from_str_radix(parts[1], 16).ok()?;
        let data3 = u16::from_str_radix(parts[2], 16).ok()?;
        let mut data4 = [0u8; 8];
        data4[0] = u8::from_str_radix(&parts[3][0..2], 16).ok()?;
        data4[1] = u8::from_str_radix(&parts[3][2..4], 16).ok()?;
        for i in 0..6 {
            let start = i * 2;
            data4[2 + i] = u8::from_str_radix(&parts[4][start..start + 2], 16).ok()?;
        }
        Some(Self {
            data1,
            data2,
            data3,
            data4,
        })
    }

    /// Encodes the GUID in Windows little-endian binary layout.
    pub const fn to_bytes_le(&self) -> [u8; 16] {
        let b1 = self.data1.to_le_bytes();
        let b2 = self.data2.to_le_bytes();
        let b3 = self.data3.to_le_bytes();
        [
            b1[0],
            b1[1],
            b1[2],
            b1[3],
            b2[0],
            b2[1],
            b3[0],
            b3[1],
            self.data4[0],
            self.data4[1],
            self.data4[2],
            self.data4[3],
            self.data4[4],
            self.data4[5],
            self.data4[6],
            self.data4[7],
        ]
    }

    /// Decodes a GUID from Windows little-endian binary layout.
    pub const fn from_bytes_le(bytes: [u8; 16]) -> Self {
        let data1 = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        let data2 = u16::from_le_bytes([bytes[4], bytes[5]]);
        let data3 = u16::from_le_bytes([bytes[6], bytes[7]]);
        let data4 = [
            bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15],
        ];
        Self {
            data1,
            data2,
            data3,
            data4,
        }
    }
}

impl fmt::Display for Guid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
            self.data1,
            self.data2,
            self.data3,
            self.data4[0],
            self.data4[1],
            self.data4[2],
            self.data4[3],
            self.data4[4],
            self.data4[5],
            self.data4[6],
            self.data4[7]
        )
    }
}

/// `IUnknown` (`00000000-0000-0000-C000-000000000046`).
pub const IID_IUNKNOWN: Guid = Guid::new(
    0x0000_0000,
    0x0000,
    0x0000,
    [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
);
/// `IInspectable` (`AF86E2E0-B12D-4C6A-9C5A-D7AA65101E90`).
pub const IID_IINSPECTABLE: Guid = Guid::new(
    0xAF86_E2E0,
    0xB12D,
    0x4C6A,
    [0x9C, 0x5A, 0xD7, 0xAA, 0x65, 0x10, 0x1E, 0x90],
);
/// `IActivationFactory` (`00000035-0000-0000-C000-000000000046`).
pub const IID_IACTIVATION_FACTORY: Guid = Guid::new(
    0x0000_0035,
    0x0000,
    0x0000,
    [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
);
/// `IAgileObject` (`94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90`).
pub const IID_IAGILE_OBJECT: Guid = Guid::new(
    0x94EA_2B94,
    0xE9CC,
    0x49E0,
    [0xC0, 0xFF, 0xEE, 0x64, 0xCA, 0x8F, 0x5B, 0x90],
);
/// `IAgileReference` (`C03F6A43-65A4-9818-987E-E0B810D2A6F2`).
pub const IID_IAGILE_REFERENCE: Guid = Guid::new(
    0xC03F_6A43,
    0x65A4,
    0x9818,
    [0x98, 0x7E, 0xE0, 0xB8, 0x10, 0xD2, 0xA6, 0xF2],
);

pub use combase::{
    ActivatedInstance, ActivationFactory, AgileReferenceHandle, AgileReferenceOptions,
    CLSCTX_ALL, CLSCTX_INPROC_HANDLER, CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER,
    CLSCTX_REMOTE_SERVER, ComClassEntry, CombaseRuntime, HString, MultiQi, RO_INIT_MULTITHREADED,
    RO_INIT_SINGLETHREADED, RoInitType, RoRegistrationCookie, TrustLevel,
    windows_compare_string_ordinal, windows_concat_string, windows_create_string,
    windows_create_string_from_str, windows_delete_string, windows_duplicate_string,
    windows_get_string_raw_buffer, windows_get_string_raw_buffer_nul,
};
pub use core_messaging::{
    ApplicationView, CoreApplicationView, CoreDispatcher, CoreProcessEventsOption, CoreWindow,
    CoreWindowActivationState, CoreWindowEvent, DispatcherQueue, DispatcherQueueController,
    DispatcherQueuePriority, RectF, SizeF, TimerId,
};
pub use winmd::{
    ECMA335_BSJB_SIGNATURE, Ecma335Header, MethodParam, MethodSig, ResolveNamespaceResult,
    TYPE_ATTR_ABSTRACT, TYPE_ATTR_INTERFACE, TYPE_ATTR_PUBLIC, TYPE_ATTR_SEALED,
    TYPE_ATTR_WINDOWS_RUNTIME, TypeDef, TypeDefKind, WinMdRegistry, parse_bsjb_header,
};

#[cfg(test)]
mod integration_tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;

    #[test]
    fn end_to_end_winrt_activation_metadata_and_core_messaging() {
        // 1. Resolve Win 11 namespaces and type metadata from .winmd registry.
        let winmd = WinMdRegistry::new();
        let resolved = winmd
            .ro_resolve_namespace("Windows.UI.Xaml", None)
            .expect("Windows.UI.Xaml namespace must resolve");
        assert!(
            resolved
                .meta_data_file_paths
                .iter()
                .any(|p| p.ends_with("Windows.UI.Xaml.winmd"))
        );
        assert!(resolved.sub_namespaces.contains(&"Controls".to_string()));

        let dq_type = winmd
            .get_type("Windows.System.DispatcherQueue")
            .expect("DispatcherQueue metadata must exist");
        assert_eq!(dq_type.kind, TypeDefKind::RuntimeClass);
        let dq_iid = winmd
            .get_guid_for_type("Windows.System.IDispatcherQueue")
            .expect("IDispatcherQueue IID must exist");
        assert_eq!(
            winmd.get_type_by_guid(dq_iid).map(|t| t.name.as_str()),
            Some("IDispatcherQueue")
        );

        // 2. Initialize combase in multithreaded apartment, activate WinRT classes,
        //    and obtain an agile reference.
        let mut combase = CombaseRuntime::new();
        assert_eq!(combase.ro_initialize(RoInitType::MultiThreaded), S_OK);
        assert_eq!(combase.ro_initialize(RoInitType::MultiThreaded), S_FALSE);
        assert_eq!(
            combase.ro_initialize(RoInitType::SingleThreaded),
            RPC_E_CHANGED_MODE
        );

        let class_id = windows_create_string_from_str("Windows.System.DispatcherQueue").unwrap();
        let factory = combase
            .ro_get_activation_factory(&class_id, IID_IACTIVATION_FACTORY)
            .expect("DispatcherQueue factory must be pre-seeded");
        assert_eq!(factory.class_id, "Windows.System.DispatcherQueue");

        let instance = combase
            .ro_activate_instance(&class_id)
            .expect("DispatcherQueue instance must activate");
        let agile = combase
            .ro_get_agile_reference(
                AgileReferenceOptions::Default,
                IID_IINSPECTABLE,
                instance.instance_id,
            )
            .expect("agile reference creation must succeed");
        let resolved_inst = combase
            .resolve_agile_reference(agile, IID_IINSPECTABLE)
            .expect("agile reference resolution must succeed");
        assert_eq!(resolved_inst.class_id, "Windows.System.DispatcherQueue");

        let xml_id = windows_create_string_from_str("Windows.Data.Xml.Dom.XmlDocument").unwrap();
        let xml_inst = combase
            .ro_activate_instance(&xml_id)
            .expect("XmlDocument must activate");
        assert_eq!(xml_inst.class_id, "Windows.Data.Xml.Dom.XmlDocument");

        // 3. Spin up CoreMessaging DispatcherQueueController + twinapi CoreApplicationView.
        let mut controller = DispatcherQueueController::create_on_dedicated_thread();
        let log: Rc<RefCell<Vec<&'static str>>> = Rc::new(RefCell::new(Vec::new()));

        {
            let dq = controller.dispatcher_queue_mut();
            let l1 = Rc::clone(&log);
            assert!(dq.try_enqueue_with_priority(
                DispatcherQueuePriority::Low,
                Box::new(move || l1.borrow_mut().push("low")),
            ));
            let l2 = Rc::clone(&log);
            assert!(dq.try_enqueue_with_priority(
                DispatcherQueuePriority::High,
                Box::new(move || l2.borrow_mut().push("high")),
            ));
            let l3 = Rc::clone(&log);
            assert!(dq.try_enqueue(Box::new(move || l3.borrow_mut().push("normal"))));

            let l4 = Rc::clone(&log);
            let timer = dq
                .create_timer(16, false, Box::new(move || l4.borrow_mut().push("timer")))
                .unwrap();
            dq.start_timer(timer, 100).unwrap();

            assert_eq!(dq.pump_events(116), 4);
        }
        assert_eq!(*log.borrow(), vec!["high", "normal", "low", "timer"]);

        let mut view = CoreApplicationView::new(1, true);
        view.core_window.activate();
        assert!(view.try_resize_view(SizeF::new(1280.0, 720.0)));
        assert_eq!(view.core_window.bounds().width, 1280.0);
        assert_eq!(view.core_window.bounds().height, 720.0);
        assert!(view.core_window.is_visible());

        assert_eq!(controller.shutdown_queue_async(), S_OK);
        assert!(controller.dispatcher_queue().is_shutdown());
        assert_eq!(windows_delete_string(Some(class_id)), S_OK);
        assert_eq!(windows_delete_string(Some(xml_id)), S_OK);
        assert_eq!(combase.ro_uninitialize(), S_OK);
        assert_eq!(combase.ro_uninitialize(), S_OK);
        assert_eq!(combase.ro_uninitialize(), CO_E_NOTINITIALIZED);
    }
}
