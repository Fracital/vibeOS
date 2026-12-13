//! Windows 1.01 and 2.03 MS-DOS Executive (`MSDOS.EXE`) runtime in 100% Rust.
//!
//! Implements the Win 1.01 non-overlapping tiled window manager with bottom icon
//! area, the Win 2.03 overlapping window manager, the MS-DOS Executive File,
//! View, and Special menus, and the nine classic inbox applications. Zero real
//! Microsoft binaries are loaded.

use std::collections::BTreeMap;

/// Height in pixels reserved along the bottom of the Win 1.01 desktop for icons.
pub const WIN101_ICON_AREA_HEIGHT: i32 = 36;
/// Height in pixels of the MS-DOS Executive menu bar.
pub const MENU_BAR_HEIGHT: i32 = 20;

/// Desktop windowing era supported by MS-DOS Executive.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win1x2xEra {
    /// Windows 1.01: non-overlapping tiled panes plus bottom icon area.
    Win101,
    /// Windows 2.03: overlapping resizable windows with z-order.
    Win203,
}

/// Axis along which a Win 1.01 tiled container splits its children.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SplitOrientation {
    Vertical,
    Horizontal,
}

/// Axis-aligned rectangle in desktop coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    /// Returns true if two non-empty rectangles overlap in area.
    pub fn overlaps(&self, other: &Rect) -> bool {
        if self.width <= 0 || self.height <= 0 || other.width <= 0 || other.height <= 0 {
            return false;
        }
        let x_overlap = self.x < other.x + other.width && other.x < self.x + self.width;
        let y_overlap = self.y < other.y + other.height && other.y < self.y + self.height;
        x_overlap && y_overlap
    }
}

/// Visual state of a top-level window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowState {
    Normal,
    Iconized,
    Zoomed,
}

/// A window managed by the Win 1.01 tiled or Win 2.03 overlapping manager.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecWindow {
    pub id: u32,
    pub title: String,
    pub app_name: String,
    pub rect: Rect,
    pub saved_rect: Rect,
    pub z_order: u32,
    pub state: WindowState,
}

/// Binary split tree used by the Win 1.01 tiled window manager.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TileNode {
    Leaf(u32),
    Split {
        orientation: SplitOrientation,
        ratio_pct: u8,
        first: Box<TileNode>,
        second: Box<TileNode>,
    },
}

impl TileNode {
    /// Splits the leaf matching `target_id` into two panes, adding `new_id`.
    pub fn split_leaf(
        &mut self,
        target_id: u32,
        new_id: u32,
        orientation: SplitOrientation,
        ratio_pct: u8,
    ) -> bool {
        match self {
            TileNode::Leaf(id) if *id == target_id => {
                let clamped = ratio_pct.clamp(15, 85);
                *self = TileNode::Split {
                    orientation,
                    ratio_pct: clamped,
                    first: Box::new(TileNode::Leaf(target_id)),
                    second: Box::new(TileNode::Leaf(new_id)),
                };
                true
            }
            TileNode::Leaf(_) => false,
            TileNode::Split { first, second, .. } => {
                first.split_leaf(target_id, new_id, orientation, ratio_pct)
                    || second.split_leaf(target_id, new_id, orientation, ratio_pct)
            }
        }
    }

    /// Removes `target_id` from the tree, collapsing its parent split.
    pub fn remove_leaf(node: Option<TileNode>, target_id: u32) -> Option<TileNode> {
        match node? {
            TileNode::Leaf(id) => {
                if id == target_id {
                    None
                } else {
                    Some(TileNode::Leaf(id))
                }
            }
            TileNode::Split {
                orientation,
                ratio_pct,
                first,
                second,
            } => {
                let left = Self::remove_leaf(Some(*first), target_id);
                let right = Self::remove_leaf(Some(*second), target_id);
                match (left, right) {
                    (Some(l), Some(r)) => Some(TileNode::Split {
                        orientation,
                        ratio_pct,
                        first: Box::new(l),
                        second: Box::new(r),
                    }),
                    (Some(l), None) => Some(l),
                    (None, Some(r)) => Some(r),
                    (None, None) => None,
                }
            }
        }
    }

    /// Computes non-overlapping rectangles for every leaf in `bounds`.
    pub fn layout(&self, bounds: Rect, out: &mut BTreeMap<u32, Rect>) {
        match self {
            TileNode::Leaf(id) => {
                out.insert(*id, bounds);
            }
            TileNode::Split {
                orientation,
                ratio_pct,
                first,
                second,
            } => match orientation {
                SplitOrientation::Vertical => {
                    let w1 = ((bounds.width * i32::from(*ratio_pct)) / 100).max(1);
                    let w2 = (bounds.width - w1).max(0);
                    let r1 = Rect::new(bounds.x, bounds.y, w1, bounds.height);
                    let r2 = Rect::new(bounds.x + w1, bounds.y, w2, bounds.height);
                    first.layout(r1, out);
                    second.layout(r2, out);
                }
                SplitOrientation::Horizontal => {
                    let h1 = ((bounds.height * i32::from(*ratio_pct)) / 100).max(1);
                    let h2 = (bounds.height - h1).max(0);
                    let r1 = Rect::new(bounds.x, bounds.y, bounds.width, h1);
                    let r2 = Rect::new(bounds.x, bounds.y + h1, bounds.width, h2);
                    first.layout(r1, out);
                    second.layout(r2, out);
                }
            },
        }
    }
}

/// Classification used for View -> By Kind and View -> Programs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum FileKind {
    Directory,
    Program,
    Document,
    System,
    Other,
}

/// Virtual DOS file or directory entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DosEntry {
    pub name: String,
    pub size: u32,
    pub date_ymd: (u16, u8, u8),
    pub time_hms: (u8, u8, u8),
    pub is_dir: bool,
    pub is_system: bool,
    pub is_hidden: bool,
    pub is_readonly: bool,
    pub contents: Vec<u8>,
}

impl DosEntry {
    pub fn file(name: &str, size: u32, date_ymd: (u16, u8, u8), time_hms: (u8, u8, u8)) -> Self {
        Self {
            name: name.to_ascii_uppercase(),
            size,
            date_ymd,
            time_hms,
            is_dir: false,
            is_system: false,
            is_hidden: false,
            is_readonly: false,
            contents: Vec::new(),
        }
    }

    pub fn dir(name: &str, date_ymd: (u16, u8, u8)) -> Self {
        Self {
            name: name.to_ascii_uppercase(),
            size: 0,
            date_ymd,
            time_hms: (0, 0, 0),
            is_dir: true,
            is_system: false,
            is_hidden: false,
            is_readonly: false,
            contents: Vec::new(),
        }
    }

    pub fn kind(&self) -> FileKind {
        if self.is_dir {
            return FileKind::Directory;
        }
        if self.is_system {
            return FileKind::System;
        }
        let upper = self.name.to_ascii_uppercase();
        if upper.ends_with(".EXE")
            || upper.ends_with(".COM")
            || upper.ends_with(".BAT")
            || upper.ends_with(".PIF")
        {
            FileKind::Program
        } else if upper.ends_with(".TXT")
            || upper.ends_with(".WRI")
            || upper.ends_with(".MSP")
            || upper.ends_with(".CRD")
            || upper.ends_with(".CAL")
            || upper.ends_with(".INI")
        {
            FileKind::Document
        } else {
            FileKind::Other
        }
    }
}

/// Result returned by File -> Get Info.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileInfo {
    pub name: String,
    pub size: u32,
    pub date_ymd: (u16, u8, u8),
    pub time_hms: (u8, u8, u8),
    pub kind: FileKind,
    pub is_readonly: bool,
    pub is_system: bool,
    pub is_hidden: bool,
}

/// Virtual DOS drive volume (for example A: or C:).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DosVolume {
    pub drive_letter: char,
    pub label: String,
    pub bootable_system: bool,
    pub cwd: String,
    pub entries: BTreeMap<String, DosEntry>,
}

impl DosVolume {
    pub fn new(drive_letter: char, label: &str, bootable_system: bool) -> Self {
        Self {
            drive_letter: drive_letter.to_ascii_uppercase(),
            label: label.to_ascii_uppercase(),
            bootable_system,
            cwd: "\\".to_string(),
            entries: BTreeMap::new(),
        }
    }

    pub fn insert(&mut self, entry: DosEntry) {
        self.entries.insert(entry.name.clone(), entry);
    }
}

/// MS-DOS Executive `File` menu commands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileCommand {
    Run {
        command_line: String,
        minimized: bool,
    },
    Load {
        program: String,
    },
    Copy {
        source: String,
        dest: String,
    },
    GetInfo {
        target: String,
    },
    Delete {
        target: String,
    },
    Print {
        target: String,
    },
    Rename {
        old_name: String,
        new_name: String,
    },
}

/// Outcome of a `File` menu command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileCommandOutcome {
    Launched { window_id: u32, app: String },
    Copied { source: String, dest: String },
    Info(FileInfo),
    Deleted(String),
    QueuedForPrint(String),
    Renamed { old_name: String, new_name: String },
}

/// Display density in the `View` menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViewFormat {
    Short,
    Long,
}

/// Filename filter in the `View` menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ViewFilter {
    All,
    Partial(String),
    Programs,
}

/// Sort order in the `View` menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViewSort {
    ByName,
    ByDate,
    BySize,
    ByKind,
}

/// Active `View` menu configuration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ViewSettings {
    pub format: ViewFormat,
    pub filter: ViewFilter,
    pub sort: ViewSort,
}

impl Default for ViewSettings {
    fn default() -> Self {
        Self {
            format: ViewFormat::Short,
            filter: ViewFilter::All,
            sort: ViewSort::ByName,
        }
    }
}

/// MS-DOS Executive `View` menu commands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ViewCommand {
    Short,
    Long,
    All,
    Partial(String),
    Programs,
    ByName,
    ByDate,
    BySize,
    ByKind,
}

/// MS-DOS Executive `Special` menu commands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SpecialCommand {
    EndSession,
    CreateDirectory { name: String },
    ChangeVolumeName { label: String },
    FormatDataDisk { drive: char, label: String },
    MakeSystemDisk { drive: char },
}

/// The nine classic Windows 1.01 / 2.03 inbox applications.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum InboxAppKind {
    Clock,
    Calc,
    Notepad,
    Reversi,
    Paint,
    Write,
    Cardfile,
    Calendar,
    Terminal,
}

impl InboxAppKind {
    pub fn from_exe_name(name: &str) -> Option<Self> {
        let base = name
            .trim()
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or("")
            .to_ascii_uppercase();
        let stem = base.strip_suffix(".EXE").unwrap_or(&base);
        match stem {
            "CLOCK" => Some(Self::Clock),
            "CALC" => Some(Self::Calc),
            "NOTEPAD" => Some(Self::Notepad),
            "REVERSI" => Some(Self::Reversi),
            "PAINT" => Some(Self::Paint),
            "WRITE" => Some(Self::Write),
            "CARDFILE" => Some(Self::Cardfile),
            "CALENDAR" => Some(Self::Calendar),
            "TERMINAL" => Some(Self::Terminal),
            _ => None,
        }
    }

    pub const fn exe_name(self) -> &'static str {
        match self {
            Self::Clock => "CLOCK.EXE",
            Self::Calc => "CALC.EXE",
            Self::Notepad => "NOTEPAD.EXE",
            Self::Reversi => "REVERSI.EXE",
            Self::Paint => "PAINT.EXE",
            Self::Write => "WRITE.EXE",
            Self::Cardfile => "CARDFILE.EXE",
            Self::Calendar => "CALENDAR.EXE",
            Self::Terminal => "TERMINAL.EXE",
        }
    }

    pub const fn window_title(self) -> &'static str {
        match self {
            Self::Clock => "Clock",
            Self::Calc => "Calculator",
            Self::Notepad => "Notepad - (untitled)",
            Self::Reversi => "Reversi",
            Self::Paint => "Paint - (untitled)",
            Self::Write => "Write - (untitled)",
            Self::Cardfile => "Cardfile - (untitled)",
            Self::Calendar => "Calendar - (untitled)",
            Self::Terminal => "Terminal",
        }
    }
}

/// Calculator binary operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcOp {
    Add,
    Sub,
    Mul,
    Div,
}

/// Cell owner on the 8x8 Reversi board.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReversiCell {
    Empty,
    Player,
    Computer,
}

/// Interactive Rust-native state for each classic inbox application.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InboxAppInstance {
    Clock {
        hour: u8,
        minute: u8,
        second: u8,
        analog: bool,
    },
    Calc {
        accumulator: i64,
        memory: i64,
        last_error: Option<String>,
    },
    Notepad {
        text: String,
        dirty: bool,
        word_wrap: bool,
    },
    Reversi {
        board: [[ReversiCell; 8]; 8],
        player_turn: bool,
        moves_played: u32,
    },
    Paint {
        width: u16,
        height: u16,
        active_tool: String,
        strokes: u32,
    },
    Write {
        paragraphs: Vec<String>,
        font_name: String,
        dirty: bool,
    },
    Cardfile {
        cards: BTreeMap<String, String>,
    },
    Calendar {
        active_date: (u16, u8, u8),
        appointments: BTreeMap<(u16, u8, u8, u8), String>,
    },
    Terminal {
        baud_rate: u32,
        data_bits: u8,
        connected: bool,
        transcript: Vec<String>,
    },
}

impl InboxAppInstance {
    pub fn new(kind: InboxAppKind) -> Self {
        match kind {
            InboxAppKind::Clock => Self::Clock {
                hour: 12,
                minute: 0,
                second: 0,
                analog: true,
            },
            InboxAppKind::Calc => Self::Calc {
                accumulator: 0,
                memory: 0,
                last_error: None,
            },
            InboxAppKind::Notepad => Self::Notepad {
                text: String::new(),
                dirty: false,
                word_wrap: false,
            },
            InboxAppKind::Reversi => {
                let mut board = [[ReversiCell::Empty; 8]; 8];
                board[3][3] = ReversiCell::Computer;
                board[4][4] = ReversiCell::Computer;
                board[3][4] = ReversiCell::Player;
                board[4][3] = ReversiCell::Player;
                Self::Reversi {
                    board,
                    player_turn: true,
                    moves_played: 0,
                }
            }
            InboxAppKind::Paint => Self::Paint {
                width: 640,
                height: 400,
                active_tool: "Pencil".to_string(),
                strokes: 0,
            },
            InboxAppKind::Write => Self::Write {
                paragraphs: Vec::new(),
                font_name: "Helv".to_string(),
                dirty: false,
            },
            InboxAppKind::Cardfile => Self::Cardfile {
                cards: BTreeMap::new(),
            },
            InboxAppKind::Calendar => Self::Calendar {
                active_date: (1985, 11, 20),
                appointments: BTreeMap::new(),
            },
            InboxAppKind::Terminal => Self::Terminal {
                baud_rate: 1200,
                data_bits: 8,
                connected: false,
                transcript: Vec::new(),
            },
        }
    }

    pub fn kind(&self) -> InboxAppKind {
        match self {
            Self::Clock { .. } => InboxAppKind::Clock,
            Self::Calc { .. } => InboxAppKind::Calc,
            Self::Notepad { .. } => InboxAppKind::Notepad,
            Self::Reversi { .. } => InboxAppKind::Reversi,
            Self::Paint { .. } => InboxAppKind::Paint,
            Self::Write { .. } => InboxAppKind::Write,
            Self::Cardfile { .. } => InboxAppKind::Cardfile,
            Self::Calendar { .. } => InboxAppKind::Calendar,
            Self::Terminal { .. } => InboxAppKind::Terminal,
        }
    }

    /// Performs an integer arithmetic step on a Calculator instance.
    pub fn calc_apply(&mut self, op: CalcOp, rhs: i64) -> Result<i64, String> {
        match self {
            Self::Calc {
                accumulator,
                last_error,
                ..
            } => {
                *last_error = None;
                let res = match op {
                    CalcOp::Add => accumulator.saturating_add(rhs),
                    CalcOp::Sub => accumulator.saturating_sub(rhs),
                    CalcOp::Mul => accumulator.saturating_mul(rhs),
                    CalcOp::Div => {
                        if rhs == 0 {
                            *last_error = Some("Cannot divide by zero".to_string());
                            return Err("Cannot divide by zero".to_string());
                        }
                        *accumulator / rhs
                    }
                };
                *accumulator = res;
                Ok(res)
            }
            _ => Err("Instance is not CALC.EXE".to_string()),
        }
    }
}

/// Complete Windows 1.01 / 2.03 MS-DOS Executive shell and window manager.
#[derive(Debug, Clone)]
pub struct MsDosExecutive {
    era: Win1x2xEra,
    screen_width: i32,
    screen_height: i32,
    next_window_id: u32,
    next_z_order: u32,
    shell_window_id: u32,
    windows: BTreeMap<u32, ExecWindow>,
    tile_root: Option<TileNode>,
    icon_area_windows: Vec<u32>,
    active_drive: char,
    volumes: BTreeMap<char, DosVolume>,
    view: ViewSettings,
    print_queue: Vec<String>,
    inbox_apps: BTreeMap<u32, InboxAppInstance>,
    session_ended: bool,
    real_ms_binaries_loaded: usize,
}

impl MsDosExecutive {
    /// Boots MS-DOS Executive for Windows 1.01 or Windows 2.03.
    pub fn new(era: Win1x2xEra, screen_width: i32, screen_height: i32) -> Self {
        let mut volumes = BTreeMap::new();
        let mut c_drive = DosVolume::new('C', "WINDOWS", true);
        let release_date = match era {
            Win1x2xEra::Win101 => (1985, 11, 20),
            Win1x2xEra::Win203 => (1987, 12, 9),
        };
        let default_files = [
            ("MSDOS.EXE", 43_520),
            ("CLOCK.EXE", 7_936),
            ("CALC.EXE", 25_088),
            ("NOTEPAD.EXE", 18_688),
            ("REVERSI.EXE", 14_848),
            ("PAINT.EXE", 90_112),
            ("WRITE.EXE", 192_512),
            ("CARDFILE.EXE", 36_864),
            ("CALENDAR.EXE", 37_376),
            ("TERMINAL.EXE", 47_104),
            ("WIN.INI", 2_048),
            ("README.TXT", 4_096),
        ];
        for (name, size) in default_files {
            c_drive.insert(DosEntry::file(name, size, release_date, (12, 0, 0)));
        }
        c_drive.insert(DosEntry::dir("PIF", release_date));
        volumes.insert('C', c_drive);
        volumes.insert('A', DosVolume::new('A', "DATA", false));

        let mut exec = Self {
            era,
            screen_width: screen_width.max(320),
            screen_height: screen_height.max(200),
            next_window_id: 1,
            next_z_order: 1,
            shell_window_id: 0,
            windows: BTreeMap::new(),
            tile_root: None,
            icon_area_windows: Vec::new(),
            active_drive: 'C',
            volumes,
            view: ViewSettings::default(),
            print_queue: Vec::new(),
            inbox_apps: BTreeMap::new(),
            session_ended: false,
            real_ms_binaries_loaded: 0,
        };

        let shell_id = exec.create_window("MS-DOS Executive", "MSDOS.EXE", false, None);
        exec.shell_window_id = shell_id;
        exec
    }

    pub fn era(&self) -> Win1x2xEra {
        self.era
    }

    pub fn shell_window_id(&self) -> u32 {
        self.shell_window_id
    }

    pub fn session_ended(&self) -> bool {
        self.session_ended
    }

    pub fn real_ms_binaries_loaded(&self) -> usize {
        self.real_ms_binaries_loaded
    }

    pub fn view_settings(&self) -> &ViewSettings {
        &self.view
    }

    pub fn print_queue(&self) -> &[String] {
        &self.print_queue
    }

    pub fn icon_area_windows(&self) -> &[u32] {
        &self.icon_area_windows
    }

    pub fn windows(&self) -> &BTreeMap<u32, ExecWindow> {
        &self.windows
    }

    pub fn active_volume(&self) -> &DosVolume {
        self.volumes
            .get(&self.active_drive)
            .expect("active drive must exist")
    }

    pub fn volume(&self, drive: char) -> Option<&DosVolume> {
        self.volumes.get(&drive.to_ascii_uppercase())
    }

    pub fn inbox_app(&self, window_id: u32) -> Option<&InboxAppInstance> {
        self.inbox_apps.get(&window_id)
    }

    pub fn inbox_app_mut(&mut self, window_id: u32) -> Option<&mut InboxAppInstance> {
        self.inbox_apps.get_mut(&window_id)
    }

    /// Switches the active drive (e.g., 'A' or 'C').
    pub fn select_drive(&mut self, drive: char) -> Result<(), String> {
        let upper = drive.to_ascii_uppercase();
        if self.volumes.contains_key(&upper) {
            self.active_drive = upper;
            Ok(())
        } else {
            Err(format!("Drive {upper}: not ready"))
        }
    }

    /// Creates a new top-level window according to the Win 1.01 tiled or Win 2.03 overlapping policy.
    pub fn create_window(
        &mut self,
        title: &str,
        app_name: &str,
        iconized: bool,
        split_orientation: Option<SplitOrientation>,
    ) -> u32 {
        let id = self.next_window_id;
        self.next_window_id += 1;
        let z = self.next_z_order;
        self.next_z_order += 1;

        let default_rect = match self.era {
            Win1x2xEra::Win101 => self.work_area_rect(),
            Win1x2xEra::Win203 => {
                let step = ((id.saturating_sub(1)) % 8) as i32 * 24;
                let w = (self.screen_width * 2 / 3).max(200);
                let h = (self.screen_height * 2 / 3).max(140);
                Rect::new(
                    step.min((self.screen_width - w).max(0)),
                    MENU_BAR_HEIGHT + step.min((self.screen_height - h - MENU_BAR_HEIGHT).max(0)),
                    w,
                    h,
                )
            }
        };

        let state = if iconized {
            WindowState::Iconized
        } else {
            WindowState::Normal
        };

        let win = ExecWindow {
            id,
            title: title.to_string(),
            app_name: app_name.to_ascii_uppercase(),
            rect: default_rect,
            saved_rect: default_rect,
            z_order: z,
            state,
        };
        self.windows.insert(id, win);

        if iconized {
            self.icon_area_windows.push(id);
        } else if self.era == Win1x2xEra::Win101 {
            let orient = split_orientation.unwrap_or(if id % 2 == 0 {
                SplitOrientation::Vertical
            } else {
                SplitOrientation::Horizontal
            });
            let target = self
                .last_normal_window_before(id)
                .unwrap_or(self.shell_window_id);
            match self.tile_root.as_mut() {
                None => self.tile_root = Some(TileNode::Leaf(id)),
                Some(root) => {
                    if !root.split_leaf(target, id, orient, 50) {
                        let existing = root.clone();
                        *root = TileNode::Split {
                            orientation: orient,
                            ratio_pct: 50,
                            first: Box::new(existing),
                            second: Box::new(TileNode::Leaf(id)),
                        };
                    }
                }
            }
        }

        self.relayout_if_tiled();
        self.layout_icon_area();
        id
    }

    /// Launches one of the nine classic inbox applications.
    pub fn launch_inbox_app(
        &mut self,
        kind: InboxAppKind,
        iconized: bool,
        split_orientation: Option<SplitOrientation>,
    ) -> u32 {
        let win_id = self.create_window(
            kind.window_title(),
            kind.exe_name(),
            iconized,
            split_orientation,
        );
        self.inbox_apps.insert(win_id, InboxAppInstance::new(kind));
        win_id
    }

    /// Brings a window to the top of the z-order (Win 2.03 overlapping mode).
    pub fn bring_to_front(&mut self, id: u32) -> Result<(), String> {
        let z = self.next_z_order;
        self.next_z_order += 1;
        let win = self
            .windows
            .get_mut(&id)
            .ok_or_else(|| format!("Window {id} not found"))?;
        win.z_order = z;
        Ok(())
    }

    /// Moves a window in Win 2.03 overlapping mode. Returns an error in Win 1.01 tiled mode.
    pub fn move_window(&mut self, id: u32, x: i32, y: i32) -> Result<(), String> {
        if self.era == Win1x2xEra::Win101 {
            return Err("Win 1.01 uses tiled panes; free overlapping move is disabled".to_string());
        }
        let win = self
            .windows
            .get_mut(&id)
            .ok_or_else(|| format!("Window {id} not found"))?;
        win.rect.x = x;
        win.rect.y = y;
        win.saved_rect = win.rect;
        Ok(())
    }

    /// Resizes a window in Win 2.03 overlapping mode.
    pub fn resize_window(&mut self, id: u32, width: i32, height: i32) -> Result<(), String> {
        if self.era == Win1x2xEra::Win101 {
            return Err("Win 1.01 uses tiled panes; free overlapping resize is disabled".to_string());
        }
        let win = self
            .windows
            .get_mut(&id)
            .ok_or_else(|| format!("Window {id} not found"))?;
        win.rect.width = width.max(80);
        win.rect.height = height.max(60);
        win.saved_rect = win.rect;
        Ok(())
    }

    /// Minimizes a window into the bottom icon area (Win 1.01) or desktop icon slot (Win 2.03).
    pub fn iconize_window(&mut self, id: u32) -> Result<(), String> {
        let win = self
            .windows
            .get_mut(&id)
            .ok_or_else(|| format!("Window {id} not found"))?;
        if win.state == WindowState::Iconized {
            return Ok(());
        }
        win.saved_rect = win.rect;
        win.state = WindowState::Iconized;
        if self.era == Win1x2xEra::Win101 {
            self.tile_root = TileNode::remove_leaf(self.tile_root.take(), id);
        }
        if !self.icon_area_windows.contains(&id) {
            self.icon_area_windows.push(id);
        }
        self.relayout_if_tiled();
        self.layout_icon_area();
        Ok(())
    }

    /// Zooms (maximizes) a window to fill the desktop work area.
    pub fn zoom_window(&mut self, id: u32) -> Result<(), String> {
        let work = self.work_area_rect();
        let win = self
            .windows
            .get_mut(&id)
            .ok_or_else(|| format!("Window {id} not found"))?;
        if win.state == WindowState::Normal {
            win.saved_rect = win.rect;
        }
        win.state = WindowState::Zoomed;
        win.rect = work;
        self.icon_area_windows.retain(|&w| w != id);
        Ok(())
    }

    /// Restores an iconized or zoomed window to normal state.
    pub fn restore_window(&mut self, id: u32) -> Result<(), String> {
        let was_iconized = {
            let win = self
                .windows
                .get_mut(&id)
                .ok_or_else(|| format!("Window {id} not found"))?;
            let prev = win.state == WindowState::Iconized;
            win.state = WindowState::Normal;
            if self.era == Win1x2xEra::Win203 {
                win.rect = win.saved_rect;
            }
            prev
        };
        self.icon_area_windows.retain(|&w| w != id);
        if self.era == Win1x2xEra::Win101 && was_iconized {
            match self.tile_root.take() {
                None => self.tile_root = Some(TileNode::Leaf(id)),
                Some(existing) => {
                    self.tile_root = Some(TileNode::Split {
                        orientation: SplitOrientation::Vertical,
                        ratio_pct: 50,
                        first: Box::new(existing),
                        second: Box::new(TileNode::Leaf(id)),
                    });
                }
            }
        }
        self.relayout_if_tiled();
        self.layout_icon_area();
        Ok(())
    }

    /// Verifies that no two normal windows overlap (the Win 1.01 tiling invariant).
    pub fn verify_tiled_non_overlapping(&self) -> bool {
        let normal_rects: Vec<Rect> = self
            .windows
            .values()
            .filter(|w| w.state == WindowState::Normal)
            .map(|w| w.rect)
            .collect();
        for i in 0..normal_rects.len() {
            for j in (i + 1)..normal_rects.len() {
                if normal_rects[i].overlaps(&normal_rects[j]) {
                    return false;
                }
            }
        }
        true
    }

    /// Executes an MS-DOS Executive `File` menu command.
    pub fn exec_file(&mut self, cmd: FileCommand) -> Result<FileCommandOutcome, String> {
        match cmd {
            FileCommand::Run {
                command_line,
                minimized,
            } => {
                let program = command_line
                    .split_whitespace()
                    .next()
                    .ok_or_else(|| "Empty command line".to_string())?
                    .to_ascii_uppercase();
                let window_id = if let Some(kind) = InboxAppKind::from_exe_name(&program) {
                    self.launch_inbox_app(kind, minimized, None)
                } else {
                    self.create_window(&program, &program, minimized, None)
                };
                Ok(FileCommandOutcome::Launched {
                    window_id,
                    app: program,
                })
            }
            FileCommand::Load { program } => {
                let upper = program.trim().to_ascii_uppercase();
                let window_id = if let Some(kind) = InboxAppKind::from_exe_name(&upper) {
                    self.launch_inbox_app(kind, true, None)
                } else {
                    self.create_window(&upper, &upper, true, None)
                };
                Ok(FileCommandOutcome::Launched {
                    window_id,
                    app: upper,
                })
            }
            FileCommand::Copy { source, dest } => {
                let src_key = source.trim().to_ascii_uppercase();
                let dst_key = dest.trim().to_ascii_uppercase();
                let vol = self
                    .volumes
                    .get_mut(&self.active_drive)
                    .ok_or_else(|| "Active drive missing".to_string())?;
                let mut entry = vol
                    .entries
                    .get(&src_key)
                    .cloned()
                    .ok_or_else(|| format!("File not found: {src_key}"))?;
                entry.name = dst_key.clone();
                vol.entries.insert(dst_key.clone(), entry);
                Ok(FileCommandOutcome::Copied {
                    source: src_key,
                    dest: dst_key,
                })
            }
            FileCommand::GetInfo { target } => {
                let key = target.trim().to_ascii_uppercase();
                let vol = self.active_volume();
                let entry = vol
                    .entries
                    .get(&key)
                    .ok_or_else(|| format!("File not found: {key}"))?;
                Ok(FileCommandOutcome::Info(FileInfo {
                    name: entry.name.clone(),
                    size: entry.size,
                    date_ymd: entry.date_ymd,
                    time_hms: entry.time_hms,
                    kind: entry.kind(),
                    is_readonly: entry.is_readonly,
                    is_system: entry.is_system,
                    is_hidden: entry.is_hidden,
                }))
            }
            FileCommand::Delete { target } => {
                let key = target.trim().to_ascii_uppercase();
                let vol = self
                    .volumes
                    .get_mut(&self.active_drive)
                    .ok_or_else(|| "Active drive missing".to_string())?;
                if vol.entries.remove(&key).is_none() {
                    return Err(format!("File not found: {key}"));
                }
                Ok(FileCommandOutcome::Deleted(key))
            }
            FileCommand::Print { target } => {
                let key = target.trim().to_ascii_uppercase();
                if !self.active_volume().entries.contains_key(&key) {
                    return Err(format!("File not found: {key}"));
                }
                self.print_queue.push(key.clone());
                Ok(FileCommandOutcome::QueuedForPrint(key))
            }
            FileCommand::Rename { old_name, new_name } => {
                let old_key = old_name.trim().to_ascii_uppercase();
                let new_key = new_name.trim().to_ascii_uppercase();
                let vol = self
                    .volumes
                    .get_mut(&self.active_drive)
                    .ok_or_else(|| "Active drive missing".to_string())?;
                if vol.entries.contains_key(&new_key) {
                    return Err(format!("Target already exists: {new_key}"));
                }
                let mut entry = vol
                    .entries
                    .remove(&old_key)
                    .ok_or_else(|| format!("File not found: {old_key}"))?;
                entry.name = new_key.clone();
                vol.entries.insert(new_key.clone(), entry);
                Ok(FileCommandOutcome::Renamed {
                    old_name: old_key,
                    new_name: new_key,
                })
            }
        }
    }

    /// Updates MS-DOS Executive `View` menu settings.
    pub fn exec_view(&mut self, cmd: ViewCommand) {
        match cmd {
            ViewCommand::Short => self.view.format = ViewFormat::Short,
            ViewCommand::Long => self.view.format = ViewFormat::Long,
            ViewCommand::All => self.view.filter = ViewFilter::All,
            ViewCommand::Partial(pattern) => {
                self.view.filter = ViewFilter::Partial(pattern.to_ascii_uppercase());
            }
            ViewCommand::Programs => self.view.filter = ViewFilter::Programs,
            ViewCommand::ByName => self.view.sort = ViewSort::ByName,
            ViewCommand::ByDate => self.view.sort = ViewSort::ByDate,
            ViewCommand::BySize => self.view.sort = ViewSort::BySize,
            ViewCommand::ByKind => self.view.sort = ViewSort::ByKind,
        }
    }

    /// Executes an MS-DOS Executive `Special` menu command.
    pub fn exec_special(&mut self, cmd: SpecialCommand) -> Result<String, String> {
        match cmd {
            SpecialCommand::EndSession => {
                self.session_ended = true;
                self.windows.clear();
                self.tile_root = None;
                self.icon_area_windows.clear();
                Ok("Windows session ended cleanly".to_string())
            }
            SpecialCommand::CreateDirectory { name } => {
                let key = name.trim().to_ascii_uppercase();
                if key.is_empty() {
                    return Err("Directory name cannot be empty".to_string());
                }
                let vol = self
                    .volumes
                    .get_mut(&self.active_drive)
                    .ok_or_else(|| "Active drive missing".to_string())?;
                if vol.entries.contains_key(&key) {
                    return Err(format!("Directory already exists: {key}"));
                }
                vol.insert(DosEntry::dir(&key, (1985, 11, 20)));
                Ok(format!("Created directory {key}"))
            }
            SpecialCommand::ChangeVolumeName { label } => {
                let clean: String = label
                    .trim()
                    .to_ascii_uppercase()
                    .chars()
                    .take(11)
                    .collect();
                let vol = self
                    .volumes
                    .get_mut(&self.active_drive)
                    .ok_or_else(|| "Active drive missing".to_string())?;
                vol.label = clean.clone();
                Ok(format!("Volume {}: labeled {clean}", vol.drive_letter))
            }
            SpecialCommand::FormatDataDisk { drive, label } => {
                let upper = drive.to_ascii_uppercase();
                if upper == 'C' {
                    return Err("Refusing to format system hard disk C:".to_string());
                }
                let clean_label: String = label
                    .trim()
                    .to_ascii_uppercase()
                    .chars()
                    .take(11)
                    .collect();
                self.volumes
                    .insert(upper, DosVolume::new(upper, &clean_label, false));
                Ok(format!("Formatted data disk {upper}: ({clean_label})"))
            }
            SpecialCommand::MakeSystemDisk { drive } => {
                let upper = drive.to_ascii_uppercase();
                let vol = self
                    .volumes
                    .entry(upper)
                    .or_insert_with(|| DosVolume::new(upper, "SYSTEM", false));
                vol.bootable_system = true;
                for (sys_file, size) in [
                    ("IO.SYS", 16_384),
                    ("MSDOS.SYS", 28_672),
                    ("COMMAND.COM", 23_210),
                ] {
                    let mut entry = DosEntry::file(sys_file, size, (1985, 11, 20), (12, 0, 0));
                    entry.is_system = sys_file != "COMMAND.COM";
                    entry.is_hidden = sys_file != "COMMAND.COM";
                    vol.insert(entry);
                }
                Ok(format!("Transferred system files to {upper}:"))
            }
        }
    }

    /// Returns directory entries filtered and sorted according to the active `View` settings.
    pub fn list_visible_entries(&self) -> Vec<DosEntry> {
        let mut items: Vec<DosEntry> = self
            .active_volume()
            .entries
            .values()
            .filter(|e| match &self.view.filter {
                ViewFilter::All => true,
                ViewFilter::Programs => e.kind() == FileKind::Program,
                ViewFilter::Partial(pat) => wildcard_match(pat, &e.name),
            })
            .cloned()
            .collect();

        match self.view.sort {
            ViewSort::ByName => items.sort_by(|a, b| a.name.cmp(&b.name)),
            ViewSort::ByDate => items.sort_by(|a, b| {
                b.date_ymd
                    .cmp(&a.date_ymd)
                    .then_with(|| b.time_hms.cmp(&a.time_hms))
                    .then_with(|| a.name.cmp(&b.name))
            }),
            ViewSort::BySize => {
                items.sort_by(|a, b| b.size.cmp(&a.size).then_with(|| a.name.cmp(&b.name)))
            }
            ViewSort::ByKind => {
                items.sort_by(|a, b| a.kind().cmp(&b.kind()).then_with(|| a.name.cmp(&b.name)))
            }
        }
        items
    }

    /// Renders formatted rows for Short or Long view mode.
    pub fn format_visible_listing(&self) -> Vec<String> {
        self.list_visible_entries()
            .into_iter()
            .map(|e| match self.view.format {
                ViewFormat::Short => e.name,
                ViewFormat::Long => {
                    let (y, m, d) = e.date_ymd;
                    let size_col = if e.is_dir {
                        "<DIR>".to_string()
                    } else {
                        format!("{:>8}", e.size)
                    };
                    format!("{:<12} {} {:04}-{:02}-{:02}", e.name, size_col, y, m, d)
                }
            })
            .collect()
    }

    fn work_area_rect(&self) -> Rect {
        let bottom_reserve = match self.era {
            Win1x2xEra::Win101 => WIN101_ICON_AREA_HEIGHT,
            Win1x2xEra::Win203 => 0,
        };
        Rect::new(
            0,
            MENU_BAR_HEIGHT,
            self.screen_width,
            (self.screen_height - MENU_BAR_HEIGHT - bottom_reserve).max(60),
        )
    }

    fn last_normal_window_before(&self, exclude_id: u32) -> Option<u32> {
        self.windows
            .values()
            .rev()
            .find(|w| w.id != exclude_id && w.state == WindowState::Normal)
            .map(|w| w.id)
    }

    fn relayout_if_tiled(&mut self) {
        if self.era != Win1x2xEra::Win101 {
            return;
        }
        if let Some(root) = &self.tile_root {
            let mut rects = BTreeMap::new();
            root.layout(self.work_area_rect(), &mut rects);
            for (id, rect) in rects {
                if let Some(win) = self.windows.get_mut(&id) {
                    if win.state == WindowState::Normal {
                        win.rect = rect;
                    }
                }
            }
        }
    }

    fn layout_icon_area(&mut self) {
        let icon_y = (self.screen_height - WIN101_ICON_AREA_HEIGHT).max(0);
        for (idx, &id) in self.icon_area_windows.iter().enumerate() {
            if let Some(win) = self.windows.get_mut(&id) {
                win.rect = Rect::new((idx as i32) * 64, icon_y, 64, WIN101_ICON_AREA_HEIGHT);
            }
        }
    }
}

/// Simple DOS `*` and `?` wildcard matcher (case-insensitive).
pub fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_ascii_uppercase().chars().collect();
    let t: Vec<char> = text.to_ascii_uppercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None, 0usize);

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_p = Some(pi);
            pi += 1;
            star_t = ti;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}
