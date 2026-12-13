//! Win9x 16-bit/32-bit USER/GDI resource heap manager (64KB heap tracker),
//! DrawEdge / DrawFrameControl 3D bevel metrics, MS Sans Serif 8pt system metrics,
//! and WM_* message queue.

use std::collections::{BTreeMap, VecDeque};

use super::vmm32::Win9xEdition;

/// Classic Win9x 16-bit USER/GDI resource heap ceiling (64 KiB).
pub const WIN9X_16BIT_HEAP_LIMIT: usize = 65_536;

/// Classic Win9x 3D system palette colors (0x00RRGGBB).
pub const COLOR_DESKTOP: u32 = 0x0000_8080;
pub const COLOR_ACTIVECAPTION: u32 = 0x0000_0080;
pub const COLOR_GRADIENTACTIVECAPTION: u32 = 0x0010_84D0;
pub const COLOR_INACTIVECAPTION: u32 = 0x0080_8080;
pub const COLOR_3DFACE: u32 = 0x00C0_C0C0;
pub const COLOR_3DHILIGHT: u32 = 0x00FF_FFFF;
pub const COLOR_3DLIGHT: u32 = 0x00DF_DFDF;
pub const COLOR_3DSHADOW: u32 = 0x0080_8080;
pub const COLOR_3DDKSHADOW: u32 = 0x0000_0000;
pub const COLOR_WINDOW: u32 = 0x00FF_FFFF;
pub const COLOR_WINDOWTEXT: u32 = 0x0000_0000;

/// DrawEdge border flags.
pub const BDR_RAISEDOUTER: u32 = 0x0001;
pub const BDR_SUNKENOUTER: u32 = 0x0002;
pub const BDR_RAISEDINNER: u32 = 0x0004;
pub const BDR_SUNKENINNER: u32 = 0x0008;

pub const EDGE_RAISED: u32 = BDR_RAISEDOUTER | BDR_RAISEDINNER;
pub const EDGE_SUNKEN: u32 = BDR_SUNKENOUTER | BDR_SUNKENINNER;
pub const EDGE_ETCHED: u32 = BDR_SUNKENOUTER | BDR_RAISEDINNER;
pub const EDGE_BUMP: u32 = BDR_RAISEDOUTER | BDR_SUNKENINNER;

pub const BF_LEFT: u32 = 0x0001;
pub const BF_TOP: u32 = 0x0002;
pub const BF_RIGHT: u32 = 0x0004;
pub const BF_BOTTOM: u32 = 0x0008;
pub const BF_RECT: u32 = BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM;
pub const BF_MIDDLE: u32 = 0x0800;
pub const BF_FLAT: u32 = 0x4000;

/// DrawFrameControl types and states.
pub const DFC_CAPTION: u32 = 1;
pub const DFC_MENU: u32 = 2;
pub const DFC_SCROLL: u32 = 3;
pub const DFC_BUTTON: u32 = 4;

pub const DFCS_CAPTIONCLOSE: u32 = 0x0000;
pub const DFCS_CAPTIONMIN: u32 = 0x0001;
pub const DFCS_CAPTIONMAX: u32 = 0x0002;
pub const DFCS_CAPTIONRESTORE: u32 = 0x0003;
pub const DFCS_CAPTIONHELP: u32 = 0x0004;

pub const DFCS_BUTTONCHECK: u32 = 0x0000;
pub const DFCS_BUTTONRADIO: u32 = 0x0004;
pub const DFCS_BUTTONPUSH: u32 = 0x0010;
pub const DFCS_INACTIVE: u32 = 0x0100;
pub const DFCS_PUSHED: u32 = 0x0200;
pub const DFCS_CHECKED: u32 = 0x0400;

/// Standard Win9x WM_* window message IDs.
pub const WM_NULL: u32 = 0x0000;
pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_MOVE: u32 = 0x0003;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_ACTIVATE: u32 = 0x0006;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_KILLFOCUS: u32 = 0x0008;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_QUIT: u32 = 0x0012;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_KEYUP: u32 = 0x0101;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_RBUTTONUP: u32 = 0x0205;
pub const WM_USER: u32 = 0x0400;

/// Which 64KB 16-bit Win9x heap an allocation belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResourceHeapKind {
    User16,
    Gdi16,
    User32Menu,
}

/// Resource object type tracked in USER/GDI 64KB heaps.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResourceKind {
    Window,
    Menu,
    WindowClass,
    Timer,
    Pen,
    Brush,
    Font,
    Bitmap,
    Region,
    DeviceContext,
}

impl ResourceKind {
    pub fn heap_kind(self) -> ResourceHeapKind {
        match self {
            Self::Window | Self::WindowClass | Self::Timer => ResourceHeapKind::User16,
            Self::Menu => ResourceHeapKind::User32Menu,
            Self::Pen | Self::Brush | Self::Font | Self::Bitmap | Self::Region | Self::DeviceContext => {
                ResourceHeapKind::Gdi16
            }
        }
    }

    pub fn default_byte_cost(self) -> usize {
        match self {
            Self::Window => 128,
            Self::Menu => 96,
            Self::WindowClass => 64,
            Self::Timer => 32,
            Self::Pen => 48,
            Self::Brush => 48,
            Self::Font => 96,
            Self::Bitmap => 160,
            Self::Region => 112,
            Self::DeviceContext => 256,
        }
    }
}

/// Tracked USER or GDI 16-bit heap handle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResourceAlloc {
    pub handle: u32,
    pub kind: ResourceKind,
    pub heap: ResourceHeapKind,
    pub bytes: usize,
    pub label: String,
}

/// 64KB heap tracker implementing Win9x GetFreeSystemResources (GFSR).
#[derive(Debug, Clone)]
pub struct ResourceHeap64k {
    pub limit_bytes: usize,
    pub used_bytes: usize,
    pub peak_bytes: usize,
    pub alloc_count: u64,
}

impl Default for ResourceHeap64k {
    fn default() -> Self {
        Self::new()
    }
}

impl ResourceHeap64k {
    pub fn new() -> Self {
        Self {
            limit_bytes: WIN9X_16BIT_HEAP_LIMIT,
            used_bytes: 0,
            peak_bytes: 0,
            alloc_count: 0,
        }
    }

    pub fn try_alloc(&mut self, bytes: usize) -> Result<(), String> {
        if self.used_bytes + bytes > self.limit_bytes {
            return Err(format!(
                "Win9x 64KB resource heap exhausted ({} + {} > {})",
                self.used_bytes, bytes, self.limit_bytes
            ));
        }
        self.used_bytes += bytes;
        if self.used_bytes > self.peak_bytes {
            self.peak_bytes = self.used_bytes;
        }
        self.alloc_count += 1;
        Ok(())
    }

    pub fn free(&mut self, bytes: usize) {
        self.used_bytes = self.used_bytes.saturating_sub(bytes);
    }

    pub fn free_percent(&self) -> u8 {
        let free = self.limit_bytes.saturating_sub(self.used_bytes);
        ((free * 100) / self.limit_bytes) as u8
    }
}

/// Rectangle in screen or client coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub fn width(self) -> i32 {
        (self.right - self.left).max(0)
    }

    pub fn height(self) -> i32 {
        (self.bottom - self.top).max(0)
    }

    pub fn inset(self, dx: i32, dy: i32) -> Self {
        Self {
            left: self.left + dx,
            top: self.top + dy,
            right: (self.right - dx).max(self.left + dx),
            bottom: (self.bottom - dy).max(self.top + dy),
        }
    }
}

/// Computed 3D bevel specification produced by DrawEdge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BevelGeometry {
    pub outer_top_left_color: u32,
    pub outer_bottom_right_color: u32,
    pub inner_top_left_color: u32,
    pub inner_bottom_right_color: u32,
    pub border_thickness_px: i32,
    pub fill_middle_color: Option<u32>,
    pub client_rect: Rect,
}

/// Computed classic control specification produced by DrawFrameControl.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrameControlSpec {
    pub kind: u32,
    pub state: u32,
    pub pushed: bool,
    pub checked: bool,
    pub inactive: bool,
    pub bevel: BevelGeometry,
    pub glyph: &'static str,
}

/// Computes Win9x USER32!DrawEdge 3D bevel colors and interior client rect.
pub fn draw_edge(rect: Rect, edge: u32, flags: u32) -> BevelGeometry {
    let flat = (flags & BF_FLAT) != 0;
    let outer_tl = if flat {
        COLOR_3DSHADOW
    } else if (edge & BDR_RAISEDOUTER) != 0 {
        COLOR_3DLIGHT
    } else if (edge & BDR_SUNKENOUTER) != 0 {
        COLOR_3DSHADOW
    } else {
        COLOR_3DFACE
    };

    let outer_br = if flat {
        COLOR_3DSHADOW
    } else if (edge & BDR_RAISEDOUTER) != 0 {
        COLOR_3DDKSHADOW
    } else if (edge & BDR_SUNKENOUTER) != 0 {
        COLOR_3DHILIGHT
    } else {
        COLOR_3DFACE
    };

    let inner_tl = if flat {
        COLOR_3DFACE
    } else if (edge & BDR_RAISEDINNER) != 0 {
        COLOR_3DHILIGHT
    } else if (edge & BDR_SUNKENINNER) != 0 {
        COLOR_3DDKSHADOW
    } else {
        COLOR_3DFACE
    };

    let inner_br = if flat {
        COLOR_3DFACE
    } else if (edge & BDR_RAISEDINNER) != 0 {
        COLOR_3DSHADOW
    } else if (edge & BDR_SUNKENINNER) != 0 {
        COLOR_3DLIGHT
    } else {
        COLOR_3DFACE
    };

    let has_outer = (edge & (BDR_RAISEDOUTER | BDR_SUNKENOUTER)) != 0;
    let has_inner = (edge & (BDR_RAISEDINNER | BDR_SUNKENINNER)) != 0;
    let thickness = i32::from(has_outer) + i32::from(has_inner);

    let dx_left = if (flags & BF_LEFT) != 0 { thickness } else { 0 };
    let dy_top = if (flags & BF_TOP) != 0 { thickness } else { 0 };
    let dx_right = if (flags & BF_RIGHT) != 0 { thickness } else { 0 };
    let dy_bottom = if (flags & BF_BOTTOM) != 0 { thickness } else { 0 };

    let client_rect = Rect {
        left: rect.left + dx_left,
        top: rect.top + dy_top,
        right: (rect.right - dx_right).max(rect.left + dx_left),
        bottom: (rect.bottom - dy_bottom).max(rect.top + dy_top),
    };

    let fill_middle_color = if (flags & BF_MIDDLE) != 0 {
        Some(COLOR_3DFACE)
    } else {
        None
    };

    BevelGeometry {
        outer_top_left_color: outer_tl,
        outer_bottom_right_color: outer_br,
        inner_top_left_color: inner_tl,
        inner_bottom_right_color: inner_br,
        border_thickness_px: thickness,
        fill_middle_color,
        client_rect,
    }
}

/// Computes Win9x USER32!DrawFrameControl geometry and glyph.
pub fn draw_frame_control(rect: Rect, kind: u32, state: u32) -> FrameControlSpec {
    let pushed = (state & DFCS_PUSHED) != 0;
    let checked = (state & DFCS_CHECKED) != 0;
    let inactive = (state & DFCS_INACTIVE) != 0;
    let edge = if pushed { EDGE_SUNKEN } else { EDGE_RAISED };
    let bevel = draw_edge(rect, edge, BF_RECT | BF_MIDDLE);
    let glyph = match kind {
        DFC_CAPTION => match state & 0x000F {
            DFCS_CAPTIONMIN => "_",
            DFCS_CAPTIONMAX => "[]",
            DFCS_CAPTIONRESTORE => "[]",
            DFCS_CAPTIONHELP => "?",
            _ => "X",
        },
        DFC_BUTTON => {
            if (state & DFCS_BUTTONPUSH) != 0 {
                ""
            } else if (state & DFCS_BUTTONRADIO) != 0 {
                if checked { "(*)" } else { "( )" }
            } else if checked {
                "[x]"
            } else {
                "[ ]"
            }
        }
        DFC_SCROLL => "^",
        DFC_MENU => ">",
        _ => "",
    };

    FrameControlSpec {
        kind,
        state,
        pushed,
        checked,
        inactive,
        bevel,
        glyph,
    }
}

/// MS Sans Serif 8pt (or edition-specific) system font metrics at 96 DPI.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemFontMetrics {
    pub face_name: String,
    pub point_size: u32,
    pub dpi: u32,
    pub height_px: i32,
    pub ascent_px: i32,
    pub descent_px: i32,
    pub ave_char_width_px: i32,
    pub max_char_width_px: i32,
}

impl SystemFontMetrics {
    pub fn ms_sans_serif_8pt() -> Self {
        Self {
            face_name: "MS Sans Serif".to_string(),
            point_size: 8,
            dpi: 96,
            height_px: 13,
            ascent_px: 11,
            descent_px: 2,
            ave_char_width_px: 6,
            max_char_width_px: 12,
        }
    }
}

/// Classic Win9x GetSystemMetrics values.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemMetrics9x {
    pub cx_screen: i32,
    pub cy_screen: i32,
    pub cy_caption: i32,
    pub cx_border: i32,
    pub cy_border: i32,
    pub cx_edge: i32,
    pub cy_edge: i32,
    pub cx_frame: i32,
    pub cy_frame: i32,
    pub cy_menu: i32,
    pub cx_vscroll: i32,
    pub cy_hscroll: i32,
    pub cx_icon: i32,
    pub cy_icon: i32,
    pub cx_smicon: i32,
    pub cy_smicon: i32,
    pub cy_taskbar: i32,
    pub gradient_captions: bool,
    pub default_gui_font: SystemFontMetrics,
}

impl SystemMetrics9x {
    pub fn for_edition(edition: Win9xEdition) -> Self {
        Self {
            cx_screen: 800,
            cy_screen: 600,
            cy_caption: 19,
            cx_border: 1,
            cy_border: 1,
            cx_edge: 2,
            cy_edge: 2,
            cx_frame: 4,
            cy_frame: 4,
            cy_menu: 19,
            cx_vscroll: 16,
            cy_hscroll: 16,
            cx_icon: 32,
            cy_icon: 32,
            cx_smicon: 16,
            cy_smicon: 16,
            cy_taskbar: 28,
            gradient_captions: matches!(edition, Win9xEdition::Windows98Se | Win9xEdition::WindowsMe),
            default_gui_font: SystemFontMetrics::ms_sans_serif_8pt(),
        }
    }
}

/// Win9x MSG structure placed in the WM_* message queue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinMsg {
    pub hwnd: u32,
    pub message: u32,
    pub wparam: u32,
    pub lparam: u32,
    pub time_ms: u32,
    pub pt_x: i32,
    pub pt_y: i32,
}

/// Tracked window object stored in USER.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win9xWindow {
    pub hwnd: u32,
    pub class_name: String,
    pub title: String,
    pub rect: Rect,
    pub visible: bool,
    pub needs_paint: bool,
}

/// Combined Win9x USER + GDI subsystem manager.
#[derive(Debug, Clone)]
pub struct UserGdi9x {
    pub edition: Win9xEdition,
    pub user16_heap: ResourceHeap64k,
    pub gdi16_heap: ResourceHeap64k,
    pub user32_menu_heap: ResourceHeap64k,
    pub metrics: SystemMetrics9x,
    pub resources: BTreeMap<u32, ResourceAlloc>,
    pub windows: BTreeMap<u32, Win9xWindow>,
    pub msg_queue: VecDeque<WinMsg>,
    next_handle: u32,
    pub quit_posted: bool,
    pub quit_exit_code: u32,
}

impl UserGdi9x {
    pub fn new(edition: Win9xEdition) -> Self {
        let mut sys = Self {
            edition,
            user16_heap: ResourceHeap64k::new(),
            gdi16_heap: ResourceHeap64k::new(),
            user32_menu_heap: ResourceHeap64k::new(),
            metrics: SystemMetrics9x::for_edition(edition),
            resources: BTreeMap::new(),
            windows: BTreeMap::new(),
            msg_queue: VecDeque::new(),
            next_handle: 0x0100,
            quit_posted: false,
            quit_exit_code: 0,
        };
        // Pre-allocate stock GDI objects (system font, brushes, pens) just like Win9x boot.
        let _ = sys.alloc_resource(ResourceKind::Font, "MS Sans Serif 8pt", 96);
        let _ = sys.alloc_resource(ResourceKind::Brush, "COLOR_3DFACE Brush", 48);
        let _ = sys.alloc_resource(ResourceKind::Brush, "COLOR_DESKTOP Brush", 48);
        let _ = sys.alloc_resource(ResourceKind::Pen, "BLACK_PEN", 48);
        sys
    }

    pub fn alloc_resource(
        &mut self,
        kind: ResourceKind,
        label: &str,
        bytes: usize,
    ) -> Result<u32, String> {
        let heap_kind = kind.heap_kind();
        let cost = if bytes == 0 {
            kind.default_byte_cost()
        } else {
            bytes
        };
        match heap_kind {
            ResourceHeapKind::User16 => self.user16_heap.try_alloc(cost)?,
            ResourceHeapKind::Gdi16 => self.gdi16_heap.try_alloc(cost)?,
            ResourceHeapKind::User32Menu => self.user32_menu_heap.try_alloc(cost)?,
        }
        let handle = self.next_handle;
        self.next_handle += 4;
        self.resources.insert(
            handle,
            ResourceAlloc {
                handle,
                kind,
                heap: heap_kind,
                bytes: cost,
                label: label.to_string(),
            },
        );
        Ok(handle)
    }

    pub fn free_resource(&mut self, handle: u32) -> bool {
        let Some(alloc) = self.resources.remove(&handle) else {
            return false;
        };
        match alloc.heap {
            ResourceHeapKind::User16 => self.user16_heap.free(alloc.bytes),
            ResourceHeapKind::Gdi16 => self.gdi16_heap.free(alloc.bytes),
            ResourceHeapKind::User32Menu => self.user32_menu_heap.free(alloc.bytes),
        }
        true
    }

    /// Returns `(system_percent, gdi_percent, user_percent)` like Win9x GetFreeSystemResources.
    pub fn get_free_system_resources(&self) -> (u8, u8, u8) {
        let gdi = self.gdi16_heap.free_percent();
        let user = self
            .user16_heap
            .free_percent()
            .min(self.user32_menu_heap.free_percent());
        let system = gdi.min(user);
        (system, gdi, user)
    }

    pub fn create_window(
        &mut self,
        class_name: &str,
        title: &str,
        rect: Rect,
    ) -> Result<u32, String> {
        let hwnd = self.alloc_resource(ResourceKind::Window, title, 128)?;
        self.windows.insert(
            hwnd,
            Win9xWindow {
                hwnd,
                class_name: class_name.to_string(),
                title: title.to_string(),
                rect,
                visible: true,
                needs_paint: true,
            },
        );
        self.post_message(hwnd, WM_CREATE, 0, 0, 0);
        self.post_message(hwnd, WM_PAINT, 0, 0, 0);
        Ok(hwnd)
    }

    pub fn destroy_window(&mut self, hwnd: u32) -> bool {
        if self.windows.remove(&hwnd).is_some() {
            self.free_resource(hwnd);
            self.post_message(hwnd, WM_DESTROY, 0, 0, 0);
            true
        } else {
            false
        }
    }

    pub fn post_message(&mut self, hwnd: u32, message: u32, wparam: u32, lparam: u32, time_ms: u32) {
        self.msg_queue.push_back(WinMsg {
            hwnd,
            message,
            wparam,
            lparam,
            time_ms,
            pt_x: 0,
            pt_y: 0,
        });
    }

    pub fn post_quit_message(&mut self, exit_code: u32) {
        self.quit_posted = true;
        self.quit_exit_code = exit_code;
        self.post_message(0, WM_QUIT, exit_code, 0, 0);
    }

    pub fn peek_message(&self) -> Option<&WinMsg> {
        self.msg_queue.front()
    }

    pub fn get_message(&mut self) -> Option<WinMsg> {
        self.msg_queue.pop_front()
    }

    pub fn pending_messages(&self) -> usize {
        self.msg_queue.len()
    }
}
