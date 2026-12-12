//! Boot Graphics, Font, and Network Kernel Drivers (`dxgkrnl.sys`, `cdd.dll`,
//! `fontdrvhost.exe`, `ndis.sys`, `tcpip.sys`, `afd.sys`, and `dnscache`).
//!
//! Pure-Rust, zero-dependency implementation targeting both `x86_64` and
//! `wasm32-unknown-unknown`.

#![allow(dead_code)]

pub mod dxgkrnl;
pub mod fontdrvhost;
pub mod tcpip;

pub use dxgkrnl::{
    AdapterInfo, AdapterLuid, AllocationDesc, CddFlushStats, CddPresentBridge, D3dkmtAllocation,
    D3dkmtContext, D3dkmtDevice, D3dkmtHandle, DirtyRect, DisplayMode, DisplayRotation,
    DisplayScaling, DxgKrnl, PixelFormat, PresentRecord, STANDARD_DISPLAY_MODES, VidPnPath,
    VidPnSource, VidPnTarget, VidPnTopology, build_edid_128, validate_edid_128,
};
pub use fontdrvhost::{
    CachedGlyph, DPI_96, DPI_120, DPI_144, FONT_ARIAL, FONT_CONSOLAS, FONT_COURIER_NEW,
    FONT_MARLETT, FONT_MICROSOFT_SANS_SERIF, FONT_MS_SANS_SERIF, FONT_SEGOE_MDL2_ASSETS,
    FONT_SEGOE_UI, FONT_TAHOMA, FONT_TIMES_NEW_ROMAN, FontDrvHost, FontDrvStats, FontId,
    FontMetrics, GlyphKey, ScaledFontMetrics, SystemFontEntry, TextExtent, pt_tenths_to_px,
    pt_to_px,
};
pub use tcpip::{
    AfdDevice, AfdSocket, ArpCache, ArpEntry, DnsCache, DnsCacheEntry, DnsQueryResult,
    DnsRecordType, Ipv4Addr, MacAddr, NdisMediaState, NdisMiniportAdapter, NdisOperStatus,
    NetStack, RouteEntry, RoutingTable, SD_BOTH, SD_RECEIVE, SD_SEND, SocketAddrV4, SocketHandle,
    SocketProtocol, SocketState,
};

/// Combined boot driver suite ready immediately at session start with zero stall.
#[derive(Debug)]
pub struct BootDriverStack {
    pub dxgkrnl: DxgKrnl,
    pub cdd: CddPresentBridge,
    pub fontdrv: FontDrvHost,
    pub net: NetStack,
}

impl BootDriverStack {
    /// Initialize display (`dxgkrnl` + `cdd`), fonts (`fontdrvhost`), and networking
    /// (`ndis` + `tcpip` + `afd` + `dnscache`) in one shot for instant Windows boot.
    pub fn new(initial_w: u32, initial_h: u32) -> Result<Self, u32> {
        let mut dxgkrnl = DxgKrnl::new(initial_w, initial_h);
        let cdd = CddPresentBridge::attach(&mut dxgkrnl)?;
        let fontdrv = FontDrvHost::new();
        let net = NetStack::new();
        Ok(Self {
            dxgkrnl,
            cdd,
            fontdrv,
            net,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boot_driver_stack_initializes_display_fonts_and_network_instantly() {
        let mut stack = BootDriverStack::new(1280, 720).unwrap();

        // Display + CDD ready.
        assert_eq!(stack.dxgkrnl.vidpn.active_mode().width, 1280);
        assert_eq!(stack.dxgkrnl.vidpn.active_mode().height, 720);
        assert!(stack.cdd.shared_primary_handle.is_some());

        // Fonts pre-warmed with zero disk scans.
        assert_eq!(stack.fontdrv.enumerate_fonts().len(), 10);
        assert_eq!(stack.fontdrv.stats().disk_scans, 0);
        assert_eq!(stack.fontdrv.prewarm_ascii(FONT_SEGOE_UI, 12), 95);

        // Network online with zero DHCP wait.
        assert!(stack.net.is_network_ready());
        assert_eq!(stack.net.adapter.ipv4_addr, Ipv4Addr::new(10, 0, 2, 15));
        assert_eq!(
            stack.net.dnscache.dns_query_w("localhost", DnsRecordType::A, 0),
            DnsQueryResult::Hit(vec![Ipv4Addr::LOCALHOST])
        );
    }

    #[test]
    fn boot_stack_live_resize_and_cdd_present_roundtrip() {
        let mut stack = BootDriverStack::new(1024, 768).unwrap();
        stack.cdd.resize(&mut stack.dxgkrnl, 1366, 768).unwrap();
        assert_eq!(stack.dxgkrnl.vidpn.active_mode().width, 1366);

        let pixel = [0xAA, 0xBB, 0xCC, 0xFF];
        assert!(stack.cdd.blit_gdi_rect(5, 5, 1, 1, &pixel));
        let stats = stack.cdd.flush_to_wddm(&mut stack.dxgkrnl).unwrap().unwrap();
        assert!(stats.present_id >= 1);

        let off = (5 * 1366 + 5) * 4;
        assert_eq!(&stack.dxgkrnl.frontbuffer[off..off + 4], &pixel);
    }
}
