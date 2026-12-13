//! Self-contained Windows GDI and UxTheme draw-call stream primitives.
//!
//! Models exact Win32 GDI (`FillRect`, `DrawEdge`, `DrawFrameControl`,
//! `GradientFill`, `ExtTextOut`, `DrawIconEx`, clip regions) and UxTheme
//! (`DrawThemeBackground`, `DrawThemeText`) operations emitted by `explorer.exe`,
//! `shell32.dll`, `browseui.dll`, and `comctl32.dll`.

use alloc::string::{String, ToString};
use alloc::vec::Vec;

/// Axis-aligned integer rectangle matching Win32 `RECT` (`left`, `top`, `right`, `bottom`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    /// Creates a rectangle from explicit edges.
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    /// Creates a rectangle from origin and dimensions.
    pub const fn from_xywh(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x + width,
            bottom: y + height,
        }
    }

    /// Width in pixels (clamped to 0 for inverted rectangles).
    pub const fn width(&self) -> i32 {
        let w = self.right - self.left;
        if w > 0 { w } else { 0 }
    }

    /// Height in pixels (clamped to 0 for inverted rectangles).
    pub const fn height(&self) -> i32 {
        let h = self.bottom - self.top;
        if h > 0 { h } else { 0 }
    }

    /// Returns true if width or height is zero.
    pub const fn is_empty(&self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    /// Insets the rectangle on all four sides.
    pub const fn inset(&self, dx: i32, dy: i32) -> Self {
        Self {
            left: self.left + dx,
            top: self.top + dy,
            right: self.right - dx,
            bottom: self.bottom - dy,
        }
    }
}

/// Packed 32-bit ARGB color (`0xAARRGGBB`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Color(pub u32);

impl Color {
    /// Constructs an opaque color from RGB channels.
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self(0xFF00_0000 | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32))
    }

    /// Constructs a color from RGBA channels.
    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self(((a as u32) << 24) | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32))
    }
}

/// Standard Windows system and shell palette colors.
pub mod palette {
    use super::Color;

    // Classic Win32 system colors
    pub const COLOR_BTNFACE: Color = Color::rgb(212, 208, 200);
    pub const COLOR_BTNHIGHLIGHT: Color = Color::rgb(255, 255, 255);
    pub const COLOR_BTNSHADOW: Color = Color::rgb(128, 128, 128);
    pub const COLOR_3DDKSHADOW: Color = Color::rgb(64, 64, 64);
    pub const COLOR_WINDOW: Color = Color::rgb(255, 255, 255);
    pub const COLOR_WINDOWTEXT: Color = Color::rgb(0, 0, 0);
    pub const COLOR_GRAYTEXT: Color = Color::rgb(128, 128, 128);
    pub const COLOR_HIGHLIGHT: Color = Color::rgb(10, 36, 106);
    pub const COLOR_HIGHLIGHTTEXT: Color = Color::rgb(255, 255, 255);
    pub const COLOR_ACTIVECAPTION_95: Color = Color::rgb(0, 0, 128);
    pub const COLOR_GRADIENTACTIVECAPTION_98: Color = Color::rgb(16, 132, 208);
    pub const COLOR_ACTIVECAPTION_2K: Color = Color::rgb(10, 36, 106);
    pub const COLOR_GRADIENTACTIVECAPTION_2K: Color = Color::rgb(166, 202, 240);
    pub const COLOR_INACTIVECAPTION: Color = Color::rgb(128, 128, 128);
    pub const COLOR_GRADIENTINACTIVECAPTION: Color = Color::rgb(192, 192, 192);
    pub const COLOR_CAPTIONTEXT: Color = Color::rgb(255, 255, 255);
    pub const COLOR_INACTIVECAPTIONTEXT: Color = Color::rgb(212, 208, 200);

    // Windows XP Luna (Blue) Explorer Common Tasks & shell colors
    pub const XP_LUNA_TASKPANE_TOP: Color = Color::rgb(123, 162, 231);
    pub const XP_LUNA_TASKPANE_BOTTOM: Color = Color::rgb(99, 117, 214);
    pub const XP_LUNA_TASK_LINK: Color = Color::rgb(33, 93, 198);
    pub const XP_LUNA_TASK_TEXT: Color = Color::rgb(0, 0, 0);
    pub const XP_LUNA_BORDER: Color = Color::rgb(0, 84, 227);
    pub const XP_LUNA_REBAR_BG: Color = Color::rgb(236, 233, 216);
    pub const XP_LUNA_SELECTION: Color = Color::rgb(49, 106, 197);

    // Windows Vista / 7 Aero palette
    pub const AERO_GLASS_TOP: Color = Color::rgba(185, 209, 234, 220);
    pub const AERO_GLASS_BOTTOM: Color = Color::rgba(147, 180, 216, 210);
    pub const AERO_TASKBAR_TOP: Color = Color::rgba(35, 62, 95, 215);
    pub const AERO_TASKBAR_BOTTOM: Color = Color::rgba(18, 36, 58, 230);
    pub const AERO_NAVPANE_BG: Color = Color::rgb(241, 245, 251);
    pub const AERO_SPLITTER: Color = Color::rgb(214, 223, 235);
    pub const AERO_START_BORDER: Color = Color::rgba(45, 70, 98, 235);

    // Windows 10 / 11 modern shell palette
    pub const WIN10_TITLEBAR_ACTIVE: Color = Color::rgb(255, 255, 255);
    pub const WIN10_TITLEBAR_INACTIVE: Color = Color::rgb(243, 243, 243);
    pub const WIN10_BORDER: Color = Color::rgb(24, 131, 215);
    pub const WIN10_BORDER_INACTIVE: Color = Color::rgb(170, 170, 170);
    pub const WIN10_RIBBON_BG: Color = Color::rgb(245, 246, 247);
    pub const WIN10_TASKBAR_BG: Color = Color::rgba(16, 16, 16, 235);
    pub const WIN10_START_BG: Color = Color::rgba(31, 31, 31, 242);
    pub const WIN10_TILE_BG: Color = Color::rgb(0, 120, 215);
    pub const WIN10_ACCENT: Color = Color::rgb(0, 120, 215);

    pub const WIN11_MICA_BG: Color = Color::rgb(243, 243, 243);
    pub const WIN11_BORDER: Color = Color::rgba(0, 0, 0, 46);
    pub const WIN11_SURFACE: Color = Color::rgb(249, 249, 249);
    pub const WIN11_TASKBAR_BG: Color = Color::rgba(238, 244, 249, 235);
    pub const WIN11_START_BG: Color = Color::rgba(242, 245, 249, 245);
    pub const WIN11_ACCENT: Color = Color::rgb(0, 103, 192);
}

/// Target Windows shell edition controlling theme and chrome draw-call sequences.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsEdition {
    Win95,
    Win98,
    Win2000,
    WinXpLuna,
    WinVistaAero,
    Win7Aero,
    Win10,
    Win11,
}

impl WindowsEdition {
    /// Returns true for classic GDI non-themed editions (95, 98, 2000).
    pub const fn is_classic(&self) -> bool {
        matches!(self, Self::Win95 | Self::Win98 | Self::Win2000)
    }

    /// Returns true for Windows XP Luna.
    pub const fn is_xp(&self) -> bool {
        matches!(self, Self::WinXpLuna)
    }

    /// Returns true for Windows Vista and Windows 7 Aero.
    pub const fn is_aero(&self) -> bool {
        matches!(self, Self::WinVistaAero | Self::Win7Aero)
    }

    /// Returns true for Windows 10 and Windows 11.
    pub const fn is_modern(&self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }
}

/// Visual interaction state for buttons, tabs, and menu controls.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ControlVisualState {
    #[default]
    Normal,
    Hot,
    Pressed,
    Disabled,
    Checked,
    HotChecked,
}

impl ControlVisualState {
    /// Maps the control state to its corresponding UxTheme `ThemeState`.
    pub const fn to_theme_state(&self) -> ThemeState {
        match self {
            Self::Normal => ThemeState::Normal,
            Self::Hot => ThemeState::Hot,
            Self::Pressed => ThemeState::Pressed,
            Self::Disabled => ThemeState::Disabled,
            Self::Checked => ThemeState::Checked,
            Self::HotChecked => ThemeState::HotChecked,
        }
    }
}

/// Edge bevel styles matching Win32 `DrawEdge` (`EDGE_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EdgeStyle {
    Raised,
    Sunken,
    Etched,
    Bump,
}

/// Border flags matching Win32 `DrawEdge` (`BF_*`).
pub mod border_flags {
    pub const BF_LEFT: u32 = 0x0001;
    pub const BF_TOP: u32 = 0x0002;
    pub const BF_RIGHT: u32 = 0x0004;
    pub const BF_BOTTOM: u32 = 0x0008;
    pub const BF_RECT: u32 = BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM;
    pub const BF_MIDDLE: u32 = 0x0800;
    pub const BF_SOFT: u32 = 0x1000;
    pub const BF_FLAT: u32 = 0x4000;
    pub const BF_MONO: u32 = 0x8000;
}

/// Control category matching Win32 `DrawFrameControl` (`DFC_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameControlType {
    Caption,
    Menu,
    Scroll,
    Button,
    PopupMenu,
}

/// Control state flags matching Win32 `DrawFrameControl` (`DFCS_*`).
pub mod frame_control_state {
    pub const DFCS_CAPTIONCLOSE: u32 = 0x0000;
    pub const DFCS_CAPTIONMIN: u32 = 0x0001;
    pub const DFCS_CAPTIONMAX: u32 = 0x0002;
    pub const DFCS_CAPTIONRESTORE: u32 = 0x0003;
    pub const DFCS_CAPTIONHELP: u32 = 0x0004;

    pub const DFCS_MENUARROW: u32 = 0x0000;
    pub const DFCS_MENUCHECK: u32 = 0x0001;
    pub const DFCS_MENUBULLET: u32 = 0x0002;

    pub const DFCS_SCROLLUP: u32 = 0x0000;
    pub const DFCS_SCROLLDOWN: u32 = 0x0001;
    pub const DFCS_SCROLLLEFT: u32 = 0x0002;
    pub const DFCS_SCROLLRIGHT: u32 = 0x0003;
    pub const DFCS_SCROLLSIZEGRIP: u32 = 0x0008;

    pub const DFCS_BUTTONPUSH: u32 = 0x0010;
    pub const DFCS_INACTIVE: u32 = 0x0100;
    pub const DFCS_PUSHED: u32 = 0x0200;
    pub const DFCS_CHECKED: u32 = 0x0400;
    pub const DFCS_HOT: u32 = 0x1000;
    pub const DFCS_FLAT: u32 = 0x4000;
}

/// Gradient direction matching Win32 `GradientFill` (`GRADIENT_FILL_RECT_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GradientDir {
    Horizontal,
    Vertical,
}

/// Text formatting flags matching Win32 `DrawText` / `DrawThemeText` (`DT_*`).
pub mod text_flags {
    pub const DT_LEFT: u32 = 0x0000_0000;
    pub const DT_CENTER: u32 = 0x0000_0001;
    pub const DT_RIGHT: u32 = 0x0000_0002;
    pub const DT_VCENTER: u32 = 0x0000_0004;
    pub const DT_WORDBREAK: u32 = 0x0000_0010;
    pub const DT_SINGLELINE: u32 = 0x0000_0020;
    pub const DT_NOPREFIX: u32 = 0x0000_0800;
    pub const DT_END_ELLIPSIS: u32 = 0x0000_8000;
}

/// UxTheme visual style classes from NT5.1 `tmschema.h` and Vista/7/10/11 extensions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeClass {
    Window,
    Button,
    Rebar,
    Toolbar,
    Status,
    Menu,
    ListView,
    Header,
    ScrollBar,
    Edit,
    ComboBox,
    Clock,
    TrayNotify,
    Taskbar,
    Taskband,
    Start,
    StartPanel,
    ExplorerBar,
    CommandModule,
    BreadcrumbBar,
    AddressBand,
    Navigation,
    SearchBox,
    Ribbon,
}

impl ThemeClass {
    /// Returns the canonical Win32 `OpenThemeData` class list string.
    pub const fn as_uxtheme_name(&self) -> &'static str {
        match self {
            Self::Window => "Window",
            Self::Button => "Button",
            Self::Rebar => "Rebar",
            Self::Toolbar => "Toolbar",
            Self::Status => "Status",
            Self::Menu => "Menu",
            Self::ListView => "ListView",
            Self::Header => "Header",
            Self::ScrollBar => "ScrollBar",
            Self::Edit => "Edit",
            Self::ComboBox => "ComboBox",
            Self::Clock => "Clock",
            Self::TrayNotify => "TrayNotify",
            Self::Taskbar => "TaskBar",
            Self::Taskband => "TaskBand",
            Self::Start => "Start",
            Self::StartPanel => "StartPanel",
            Self::ExplorerBar => "ExplorerBar",
            Self::CommandModule => "CommandModule",
            Self::BreadcrumbBar => "BreadcrumbBar",
            Self::AddressBand => "AddressBand",
            Self::Navigation => "Navigation",
            Self::SearchBox => "SearchBox",
            Self::Ribbon => "Ribbon",
        }
    }
}

/// UxTheme part identifiers matching NT5.1 `tmschema.h` and modern Windows shell schemas.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemePart {
    // WINDOW (WP_*)
    Caption,
    SmallCaption,
    MaxCaption,
    FrameLeft,
    FrameRight,
    FrameBottom,
    SysButton,
    MinButton,
    MaxButton,
    CloseButton,
    RestoreButton,

    // BUTTON / START (BP_*)
    PushButton,
    StartOrb,

    // REBAR (RP_*)
    Gripper,
    Band,
    Chevron,

    // TOOLBAR (TP_*)
    ToolbarButton,
    DropdownButton,
    SplitButton,
    SplitButtonDropdown,
    Separator,

    // STATUS (SP_*)
    Pane,
    GripperPane,
    StatusGripper,

    // MENU (MP_*)
    MenuItem,
    MenuBarItem,
    MenuSeparator,

    // LISTVIEW (LVP_*)
    ListItem,
    ListGroup,

    // HEADER (HP_*)
    HeaderItem,
    HeaderSortArrow,

    // EDIT (EP_*)
    EditText,

    // COMBOBOX (CP_*)
    ComboDropdownButton,

    // CLOCK (CLP_*)
    ClockTime,

    // TRAYNOTIFY (TNP_*)
    TrayBackground,
    TrayAnimBackground,

    // TASKBAR (TBP_*)
    BackgroundBottom,
    BackgroundRight,
    BackgroundTop,
    BackgroundLeft,
    SizingBarBottom,
    SizingBarRight,
    SizingBarTop,
    SizingBarLeft,
    ShowDesktopButton,

    // TASKBAND (TDP_* / TaskBand::Toolbar)
    TaskbandButton,
    GroupCount,
    FlashButton,

    // STARTPANEL (SPP_*)
    UserPane,
    MorePrograms,
    MoreProgramsArrow,
    ProgList,
    ProgListSeparator,
    PlacesList,
    PlacesListSeparator,
    Logoff,
    LogoffButtons,
    UserPicture,
    Preview,

    // EXPLORERBAR (EBP_*)
    HeaderBackground,
    HeaderClose,
    NormalGroupBackground,
    NormalGroupCollapse,
    NormalGroupExpand,
    NormalGroupHead,
    SpecialGroupBackground,
    SpecialGroupCollapse,
    SpecialGroupExpand,
    SpecialGroupHead,

    // Vista / 7 / 10 / 11 shell parts
    AeroGlassBackground,
    CommandBarBackground,
    CommandBarButton,
    BreadcrumbItem,
    SearchEdit,
    NavPaneItem,
    RibbonTab,
    RibbonGroup,
}

impl ThemePart {
    /// Returns the numeric `tmschema.h` / `vssym32.h` part ID.
    pub const fn part_id(&self) -> i32 {
        match self {
            // WINDOW
            Self::Caption => 1,
            Self::SmallCaption => 2,
            Self::MaxCaption => 5,
            Self::FrameLeft => 7,
            Self::FrameRight => 8,
            Self::FrameBottom => 9,
            Self::SysButton => 13,
            Self::MinButton => 15,
            Self::MaxButton => 17,
            Self::CloseButton => 18,
            Self::RestoreButton => 21,

            // BUTTON / START
            Self::PushButton => 1,
            Self::StartOrb => 1,

            // REBAR
            Self::Gripper => 1,
            Self::Band => 3,
            Self::Chevron => 4,

            // TOOLBAR
            Self::ToolbarButton => 1,
            Self::DropdownButton => 2,
            Self::SplitButton => 3,
            Self::SplitButtonDropdown => 4,
            Self::Separator => 5,

            // STATUS
            Self::Pane => 1,
            Self::GripperPane => 2,
            Self::StatusGripper => 3,

            // MENU
            Self::MenuItem => 1,
            Self::MenuBarItem => 3,
            Self::MenuSeparator => 6,

            // LISTVIEW
            Self::ListItem => 1,
            Self::ListGroup => 2,

            // HEADER
            Self::HeaderItem => 1,
            Self::HeaderSortArrow => 4,

            // EDIT
            Self::EditText => 1,

            // COMBOBOX
            Self::ComboDropdownButton => 1,

            // CLOCK
            Self::ClockTime => 1,

            // TRAYNOTIFY
            Self::TrayBackground => 1,
            Self::TrayAnimBackground => 2,

            // TASKBAR
            Self::BackgroundBottom => 1,
            Self::BackgroundRight => 2,
            Self::BackgroundTop => 3,
            Self::BackgroundLeft => 4,
            Self::SizingBarBottom => 5,
            Self::SizingBarRight => 6,
            Self::SizingBarTop => 7,
            Self::SizingBarLeft => 8,
            Self::ShowDesktopButton => 1,

            // TASKBAND
            Self::TaskbandButton => 1,
            Self::GroupCount => 1,
            Self::FlashButton => 2,

            // STARTPANEL
            Self::UserPane => 1,
            Self::MorePrograms => 2,
            Self::MoreProgramsArrow => 3,
            Self::ProgList => 4,
            Self::ProgListSeparator => 5,
            Self::PlacesList => 6,
            Self::PlacesListSeparator => 7,
            Self::Logoff => 8,
            Self::LogoffButtons => 9,
            Self::UserPicture => 10,
            Self::Preview => 11,

            // EXPLORERBAR
            Self::HeaderBackground => 1,
            Self::HeaderClose => 2,
            Self::NormalGroupBackground => 5,
            Self::NormalGroupCollapse => 6,
            Self::NormalGroupExpand => 7,
            Self::NormalGroupHead => 8,
            Self::SpecialGroupBackground => 9,
            Self::SpecialGroupCollapse => 10,
            Self::SpecialGroupExpand => 11,
            Self::SpecialGroupHead => 12,

            // Vista / 7 / 10 / 11
            Self::AeroGlassBackground => 1,
            Self::CommandBarBackground => 1,
            Self::CommandBarButton => 3,
            Self::BreadcrumbItem => 1,
            Self::SearchEdit => 1,
            Self::NavPaneItem => 1,
            Self::RibbonTab => 1,
            Self::RibbonGroup => 2,
        }
    }
}

/// UxTheme state identifiers matching NT5.1 `tmschema.h`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ThemeState {
    #[default]
    Default,
    Normal,
    Hot,
    Pressed,
    Disabled,
    Checked,
    HotChecked,
    Active,
    Inactive,
    Focused,
    Selected,
    SelectedNotFocus,
    Defaulted,
}

impl ThemeState {
    /// Returns the numeric `tmschema.h` state ID.
    pub const fn state_id(&self) -> i32 {
        match self {
            Self::Default => 0,
            Self::Normal | Self::Active => 1,
            Self::Hot | Self::Inactive => 2,
            Self::Pressed | Self::Selected => 3,
            Self::Disabled => 4,
            Self::Checked | Self::Focused | Self::SelectedNotFocus | Self::Defaulted => 5,
            Self::HotChecked => 6,
        }
    }
}

/// Single Windows GDI or UxTheme draw operation in a shell draw-call stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShellDrawOp {
    FillRect {
        rect: Rect,
        color: Color,
    },
    DrawEdge {
        rect: Rect,
        edge: EdgeStyle,
        flags: u32,
    },
    DrawFrameControl {
        rect: Rect,
        kind: FrameControlType,
        state: u32,
    },
    GradientFill {
        rect: Rect,
        start: Color,
        end: Color,
        direction: GradientDir,
    },
    DrawThemeBackground {
        class: ThemeClass,
        part: ThemePart,
        state: ThemeState,
        rect: Rect,
    },
    DrawThemeText {
        class: ThemeClass,
        part: ThemePart,
        state: ThemeState,
        text: String,
        rect: Rect,
        flags: u32,
    },
    ExtTextOut {
        x: i32,
        y: i32,
        text: String,
        color: Color,
        bg_color: Option<Color>,
        bold: bool,
        clip: Option<Rect>,
    },
    DrawIconEx {
        icon_id: String,
        rect: Rect,
        size: u16,
    },
    Line {
        x1: i32,
        y1: i32,
        x2: i32,
        y2: i32,
        color: Color,
        thickness: u16,
    },
    SetClip {
        rect: Rect,
    },
    ClearClip,
}

/// Ordered collector of Windows GDI and UxTheme draw calls in paint Z-order.
#[derive(Debug, Clone, Default)]
pub struct ShellDrawStream {
    ops: Vec<ShellDrawOp>,
}

impl ShellDrawStream {
    /// Creates an empty draw-call stream.
    pub const fn new() -> Self {
        Self { ops: Vec::new() }
    }

    /// Creates an empty draw-call stream with preallocated capacity.
    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            ops: Vec::with_capacity(capacity),
        }
    }

    /// Appends a raw draw operation.
    pub fn push(&mut self, op: ShellDrawOp) {
        self.ops.push(op);
    }

    /// Returns the recorded draw operations in Z-order.
    pub fn ops(&self) -> &[ShellDrawOp] {
        &self.ops
    }

    /// Returns the number of recorded operations.
    pub fn len(&self) -> usize {
        self.ops.len()
    }

    /// Returns true if no draw operations have been recorded.
    pub fn is_empty(&self) -> bool {
        self.ops.is_empty()
    }

    /// Clears all recorded draw operations.
    pub fn clear(&mut self) {
        self.ops.clear();
    }

    /// Emits `FillRect`.
    pub fn fill_rect(&mut self, rect: Rect, color: Color) {
        self.ops.push(ShellDrawOp::FillRect { rect, color });
    }

    /// Emits `DrawEdge`.
    pub fn draw_edge(&mut self, rect: Rect, edge: EdgeStyle, flags: u32) {
        self.ops.push(ShellDrawOp::DrawEdge { rect, edge, flags });
    }

    /// Emits `DrawFrameControl`.
    pub fn draw_frame_control(&mut self, rect: Rect, kind: FrameControlType, state: u32) {
        self.ops.push(ShellDrawOp::DrawFrameControl {
            rect,
            kind,
            state,
        });
    }

    /// Emits `GradientFill`.
    pub fn gradient_fill(&mut self, rect: Rect, start: Color, end: Color, direction: GradientDir) {
        self.ops.push(ShellDrawOp::GradientFill {
            rect,
            start,
            end,
            direction,
        });
    }

    /// Emits `DrawThemeBackground`.
    pub fn draw_theme_background(
        &mut self,
        class: ThemeClass,
        part: ThemePart,
        state: ThemeState,
        rect: Rect,
    ) {
        self.ops.push(ShellDrawOp::DrawThemeBackground {
            class,
            part,
            state,
            rect,
        });
    }

    /// Emits `DrawThemeText`.
    pub fn draw_theme_text(
        &mut self,
        class: ThemeClass,
        part: ThemePart,
        state: ThemeState,
        text: &str,
        rect: Rect,
        flags: u32,
    ) {
        self.ops.push(ShellDrawOp::DrawThemeText {
            class,
            part,
            state,
            text: text.to_string(),
            rect,
            flags,
        });
    }

    /// Emits `ExtTextOut`.
    pub fn ext_text_out(
        &mut self,
        x: i32,
        y: i32,
        text: &str,
        color: Color,
        bg_color: Option<Color>,
        bold: bool,
        clip: Option<Rect>,
    ) {
        self.ops.push(ShellDrawOp::ExtTextOut {
            x,
            y,
            text: text.to_string(),
            color,
            bg_color,
            bold,
            clip,
        });
    }

    /// Emits `DrawIconEx`.
    pub fn draw_icon_ex(&mut self, icon_id: &str, rect: Rect, size: u16) {
        self.ops.push(ShellDrawOp::DrawIconEx {
            icon_id: icon_id.to_string(),
            rect,
            size,
        });
    }

    /// Emits a 2D line stroke.
    pub fn line(&mut self, x1: i32, y1: i32, x2: i32, y2: i32, color: Color, thickness: u16) {
        self.ops.push(ShellDrawOp::Line {
            x1,
            y1,
            x2,
            y2,
            color,
            thickness,
        });
    }

    /// Pushes a clipping rectangle.
    pub fn set_clip(&mut self, rect: Rect) {
        self.ops.push(ShellDrawOp::SetClip { rect });
    }

    /// Clears the active clipping rectangle.
    pub fn clear_clip(&mut self) {
        self.ops.push(ShellDrawOp::ClearClip);
    }

    /// Finds the index of the first `DrawThemeBackground` matching `class` and `part`.
    pub fn find_theme_bg_index(&self, class: ThemeClass, part: ThemePart) -> Option<usize> {
        self.ops.iter().position(|op| {
            matches!(
                op,
                ShellDrawOp::DrawThemeBackground {
                    class: c,
                    part: p,
                    ..
                } if *c == class && *p == part
            )
        })
    }

    /// Finds the index of the first `DrawThemeText` matching `class` and `part`.
    pub fn find_theme_text_index(&self, class: ThemeClass, part: ThemePart) -> Option<usize> {
        self.ops.iter().position(|op| {
            matches!(
                op,
                ShellDrawOp::DrawThemeText {
                    class: c,
                    part: p,
                    ..
                } if *c == class && *p == part
            )
        })
    }

    /// Counts how many `DrawThemeBackground` calls match `class` and `part`.
    pub fn count_theme_bg(&self, class: ThemeClass, part: ThemePart) -> usize {
        self.ops
            .iter()
            .filter(|op| {
                matches!(
                    op,
                    ShellDrawOp::DrawThemeBackground {
                        class: c,
                        part: p,
                        ..
                    } if *c == class && *p == part
                )
            })
            .count()
    }
}
