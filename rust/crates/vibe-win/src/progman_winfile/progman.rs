//! Authentic Windows 3.0 / 3.1 / NT 3.x Program Manager (`progman.exe`).
//!
//! Implements:
//! - Binary `PMCC` (`0x43434D50`) `.GRP` group file parser and writer, including
//!   16-bit twos-complement checksum, `ITEMDATA` records, and Windows 3.1 `TAGDATA`
//!   extensions (working directory, hotkey, minimize flag, separate VDM flag).
//! - `PROGMAN.INI` parser and serializer (`[Settings]`, `[Groups]`, `[Restrictions]`).
//! - Full `PROGMAN` DDE execute command processor (`CreateGroup`, `ShowGroup`,
//!   `AddItem`, `DeleteGroup`, `DeleteItem`, `ReplaceItem`, `Reload`, `ExitProgman`)
//!   and DDE item requests (`GROUPS`, `<GroupName>`).
//! - MDI group window manager (`Cascade`, `Tile`, `Arrange Icons`, `Auto Arrange`,
//!   `Minimize on Use`, `Save Settings on Exit`).

use std::collections::BTreeMap;
use std::fmt;

/// Magic signature for Windows 3.0 / 3.1 `.GRP` files: `"PMCC"` (`0x43434D50` LE).
pub const GRP_MAGIC_PMCC: u32 = 0x4343_4D50;

/// Windows 3.1 `TAGDATA` magic tag id.
pub const TAG_ID_MAGIC: u16 = 0x8000;
/// Windows 3.1 `TAGDATA` working directory tag id.
pub const TAG_ID_APPLICATIONDIR: u16 = 0x8101;
/// Windows 3.1 `TAGDATA` hotkey tag id.
pub const TAG_ID_HOTKEY: u16 = 0x8102;
/// Windows 3.1 `TAGDATA` minimize-on-run flag tag id.
pub const TAG_ID_MINIMIZE: u16 = 0x8103;
/// Windows NT 3.x `TAGDATA` run-in-separate-VDM flag tag id.
pub const TAG_ID_NEWVDM: u16 = 0x8104;
/// Windows 3.1 `TAGDATA` terminator tag id.
pub const TAG_ID_LAST: u16 = 0xFFFF;

/// Standard `SW_*` window show commands used by `.GRP` files and `ShowGroup`.
pub const SW_HIDE: u16 = 0;
pub const SW_SHOWNORMAL: u16 = 1;
pub const SW_SHOWMINIMIZED: u16 = 2;
pub const SW_SHOWMAXIMIZED: u16 = 3;
pub const SW_SHOWNOACTIVATE: u16 = 4;
pub const SW_SHOW: u16 = 5;
pub const SW_MINIMIZE: u16 = 6;
pub const SW_SHOWMINNOACTIVE: u16 = 7;
pub const SW_SHOWNA: u16 = 8;
pub const SW_RESTORE: u16 = 9;

/// Default Program Manager icon grid spacing in pixels.
pub const ICON_SPACING_X: i16 = 75;
pub const ICON_SPACING_Y: i16 = 64;
pub const ICON_MARGIN_X: i16 = 20;
pub const ICON_MARGIN_Y: i16 = 12;

/// 16-bit signed point matching Win16 `POINTS`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Point16 {
    pub x: i16,
    pub y: i16,
}

/// 16-bit signed rectangle matching Win16 `RECT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect16 {
    pub left: i16,
    pub top: i16,
    pub right: i16,
    pub bottom: i16,
}

impl Rect16 {
    pub const fn new(left: i16, top: i16, right: i16, bottom: i16) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn width(&self) -> i16 {
        self.right.saturating_sub(self.left)
    }

    pub const fn height(&self) -> i16 {
        self.bottom.saturating_sub(self.top)
    }
}

/// Error returned when parsing a binary `.GRP` file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GrpError {
    TooShort,
    InvalidMagic(u32),
    InvalidOffset { field: &'static str, offset: usize },
    UnterminatedString { field: &'static str, offset: usize },
    TruncatedTag { offset: usize },
}

impl fmt::Display for GrpError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooShort => write!(f, "GRP buffer too short for GROUPDEF header"),
            Self::InvalidMagic(m) => write!(f, "invalid GRP magic 0x{m:08X} (expected PMCC)"),
            Self::InvalidOffset { field, offset } => {
                write!(f, "out-of-bounds offset {offset} for {field}")
            }
            Self::UnterminatedString { field, offset } => {
                write!(f, "unterminated string for {field} at offset {offset}")
            }
            Self::TruncatedTag { offset } => write!(f, "truncated TAGDATA record at offset {offset}"),
        }
    }
}

impl std::error::Error for GrpError {}

/// One program item inside a Program Manager `.GRP` file (`ITEMDATA` + `TAGDATA`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrpItem {
    pub name: String,
    pub command: String,
    pub icon_path: String,
    pub icon_index: u16,
    pub position: Point16,
    pub working_dir: String,
    pub hotkey: u16,
    pub minimize_on_run: bool,
    pub separate_vdm: bool,
    pub icon_header: Vec<u8>,
    pub icon_and_plane: Vec<u8>,
    pub icon_xor_plane: Vec<u8>,
}

impl GrpItem {
    pub fn new(name: impl Into<String>, command: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            command: command.into(),
            icon_path: String::new(),
            icon_index: 0,
            position: Point16::default(),
            working_dir: String::new(),
            hotkey: 0,
            minimize_on_run: false,
            separate_vdm: false,
            icon_header: Vec::new(),
            icon_and_plane: Vec::new(),
            icon_xor_plane: Vec::new(),
        }
    }
}

/// Decoded representation of a Windows 3.0 / 3.1 `.GRP` file (`GROUPDEF`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrpFile {
    pub magic: u32,
    pub checksum: u16,
    pub cb_group: u16,
    pub cmd_show: u16,
    pub rc_normal: Rect16,
    pub pt_min: Point16,
    pub name: String,
    pub log_pixels_x: u16,
    pub log_pixels_y: u16,
    pub bits_per_pixel: u8,
    pub planes: u8,
    pub items: Vec<GrpItem>,
}

impl GrpFile {
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            magic: GRP_MAGIC_PMCC,
            checksum: 0,
            cb_group: 0,
            cmd_show: SW_SHOWNORMAL,
            rc_normal: Rect16::new(4, 4, 380, 240),
            pt_min: Point16 { x: -1, y: -1 },
            name: name.into(),
            log_pixels_x: 96,
            log_pixels_y: 96,
            bits_per_pixel: 4,
            planes: 1,
            items: Vec::new(),
        }
    }

    /// Computes the 16-bit word sum of a `.GRP` buffer. A valid file sums to 0.
    pub fn verify_checksum(data: &[u8]) -> bool {
        if data.len() < 34 {
            return false;
        }
        let mut sum: u16 = 0;
        let mut i = 0;
        while i + 1 < data.len() {
            let word = u16::from_le_bytes([data[i], data[i + 1]]);
            sum = sum.wrapping_add(word);
            i += 2;
        }
        if i < data.len() {
            sum = sum.wrapping_add(u16::from(data[i]));
        }
        sum == 0
    }

    /// Parses a binary Windows 3.0 / 3.1 `PMCC` `.GRP` file.
    pub fn parse(data: &[u8]) -> Result<Self, GrpError> {
        // Fixed GROUPDEF header size up through cItems is 34 bytes.
        if data.len() < 34 {
            return Err(GrpError::TooShort);
        }
        let magic = read_u32_le(data, 0)?;
        if magic != GRP_MAGIC_PMCC {
            return Err(GrpError::InvalidMagic(magic));
        }
        let checksum = read_u16_le(data, 4)?;
        let cb_group = read_u16_le(data, 6)?;
        let cmd_show = read_u16_le(data, 8)?;
        let rc_normal = Rect16 {
            left: read_i16_le(data, 10)?,
            top: read_i16_le(data, 12)?,
            right: read_i16_le(data, 14)?,
            bottom: read_i16_le(data, 16)?,
        };
        let pt_min = Point16 {
            x: read_i16_le(data, 18)?,
            y: read_i16_le(data, 20)?,
        };
        let p_name = read_u16_le(data, 22)? as usize;
        let log_pixels_x = read_u16_le(data, 24)?;
        let log_pixels_y = read_u16_le(data, 26)?;
        let bits_per_pixel = data[28];
        let planes = data[29];
        // bytes 30..32: wReserved
        let c_items = read_u16_le(data, 32)? as usize;

        let item_table_end = 34usize
            .checked_add(c_items.checked_mul(2).ok_or(GrpError::TooShort)?)
            .ok_or(GrpError::TooShort)?;
        if item_table_end > data.len() {
            return Err(GrpError::TooShort);
        }

        let name = read_cstr(data, p_name, "pName")?;

        // Track slot index -> Vec index so TAGDATA wItem matches the original slot index.
        let mut slot_to_idx: Vec<Option<usize>> = vec![None; c_items];
        let mut items = Vec::new();

        for slot in 0..c_items {
            let item_off = read_u16_le(data, 34 + slot * 2)? as usize;
            if item_off == 0 {
                continue;
            }
            // ITEMDATA is 24 bytes: pt(4), iIcon(2), cbHeader(2), cbAND(2), cbXOR(2),
            // pHeader(2), pAND(2), pXOR(2), pName(2), pCommand(2), pIconPath(2).
            if item_off + 24 > data.len() {
                return Err(GrpError::InvalidOffset {
                    field: "ITEMDATA",
                    offset: item_off,
                });
            }
            let pos = Point16 {
                x: read_i16_le(data, item_off)?,
                y: read_i16_le(data, item_off + 2)?,
            };
            let icon_index = read_u16_le(data, item_off + 4)?;
            let cb_header = read_u16_le(data, item_off + 6)? as usize;
            let cb_and = read_u16_le(data, item_off + 8)? as usize;
            let cb_xor = read_u16_le(data, item_off + 10)? as usize;
            let p_header = read_u16_le(data, item_off + 12)? as usize;
            let p_and = read_u16_le(data, item_off + 14)? as usize;
            let p_xor = read_u16_le(data, item_off + 16)? as usize;
            let p_item_name = read_u16_le(data, item_off + 18)? as usize;
            let p_command = read_u16_le(data, item_off + 20)? as usize;
            let p_icon_path = read_u16_le(data, item_off + 22)? as usize;

            let icon_header = read_blob(data, p_header, cb_header, "pHeader")?;
            let icon_and_plane = read_blob(data, p_and, cb_and, "pANDPlane")?;
            let icon_xor_plane = read_blob(data, p_xor, cb_xor, "pXORPlane")?;

            let item_name = if p_item_name == 0 {
                String::new()
            } else {
                read_cstr(data, p_item_name, "item.pName")?
            };
            let command = if p_command == 0 {
                String::new()
            } else {
                read_cstr(data, p_command, "item.pCommand")?
            };
            let icon_path = if p_icon_path == 0 {
                String::new()
            } else {
                read_cstr(data, p_icon_path, "item.pIconPath")?
            };

            slot_to_idx[slot] = Some(items.len());
            items.push(GrpItem {
                name: item_name,
                command,
                icon_path,
                icon_index,
                position: pos,
                working_dir: String::new(),
                hotkey: 0,
                minimize_on_run: false,
                separate_vdm: false,
                icon_header,
                icon_and_plane,
                icon_xor_plane,
            });
        }

        // Parse optional Windows 3.1 TAGDATA section starting at cb_group.
        let mut cursor = cb_group as usize;
        if cursor > 0 && cursor + 6 <= data.len() {
            let first_id = read_u16_le(data, cursor)?;
            let first_item = read_u16_le(data, cursor + 2)?;
            let first_cb = read_u16_le(data, cursor + 4)? as usize;
            if first_id == TAG_ID_MAGIC
                && first_item == 0xFFFF
                && first_cb >= 10
                && cursor + first_cb <= data.len()
                && &data[cursor + 6..cursor + 10] == b"PMCC"
            {
                cursor += first_cb;
                while cursor + 6 <= data.len() {
                    let tag_id = read_u16_le(data, cursor)?;
                    let tag_item = read_u16_le(data, cursor + 2)?;
                    let tag_cb = read_u16_le(data, cursor + 4)? as usize;
                    if tag_id == TAG_ID_LAST {
                        break;
                    }
                    if tag_cb < 6 || cursor + tag_cb > data.len() {
                        return Err(GrpError::TruncatedTag { offset: cursor });
                    }
                    let payload = &data[cursor + 6..cursor + tag_cb];
                    if let Some(Some(idx)) = slot_to_idx.get(tag_item as usize) {
                        let item = &mut items[*idx];
                        match tag_id {
                            TAG_ID_APPLICATIONDIR => {
                                item.working_dir = bytes_to_cstr(payload);
                            }
                            TAG_ID_HOTKEY => {
                                if payload.len() >= 2 {
                                    item.hotkey = u16::from_le_bytes([payload[0], payload[1]]);
                                }
                            }
                            TAG_ID_MINIMIZE => {
                                item.minimize_on_run = true;
                            }
                            TAG_ID_NEWVDM => {
                                item.separate_vdm = true;
                            }
                            _ => {}
                        }
                    }
                    cursor += tag_cb;
                }
            }
        }

        Ok(Self {
            magic,
            checksum,
            cb_group,
            cmd_show,
            rc_normal,
            pt_min,
            name,
            log_pixels_x,
            log_pixels_y,
            bits_per_pixel,
            planes,
            items,
        })
    }

    /// Serializes this group to an authentic Windows 3.1 `PMCC` `.GRP` byte stream
    /// with valid `cbGroup`, `TAGDATA` extensions, and twos-complement checksum.
    pub fn to_bytes(&self) -> Vec<u8> {
        let c_items = self.items.len();
        let header_size = 34 + c_items * 2;
        let mut buf = vec![0u8; header_size];

        // Reserve group name string right after rgiItems.
        let p_name = buf.len() as u16;
        push_cstr(&mut buf, &self.name);

        // Emit each ITEMDATA record and its strings/icon blobs.
        let mut item_offsets = Vec::with_capacity(c_items);
        for item in &self.items {
            let item_off = buf.len() as u16;
            item_offsets.push(item_off);
            buf.resize(buf.len() + 24, 0);

            let p_header = if item.icon_header.is_empty() {
                0
            } else {
                let off = buf.len() as u16;
                buf.extend_from_slice(&item.icon_header);
                off
            };
            let p_and = if item.icon_and_plane.is_empty() {
                0
            } else {
                let off = buf.len() as u16;
                buf.extend_from_slice(&item.icon_and_plane);
                off
            };
            let p_xor = if item.icon_xor_plane.is_empty() {
                0
            } else {
                let off = buf.len() as u16;
                buf.extend_from_slice(&item.icon_xor_plane);
                off
            };

            let p_item_name = buf.len() as u16;
            push_cstr(&mut buf, &item.name);
            let p_command = buf.len() as u16;
            push_cstr(&mut buf, &item.command);
            let p_icon_path = buf.len() as u16;
            push_cstr(&mut buf, &item.icon_path);

            let base = item_off as usize;
            write_i16_le(&mut buf, base, item.position.x);
            write_i16_le(&mut buf, base + 2, item.position.y);
            write_u16_le(&mut buf, base + 4, item.icon_index);
            write_u16_le(&mut buf, base + 6, item.icon_header.len() as u16);
            write_u16_le(&mut buf, base + 8, item.icon_and_plane.len() as u16);
            write_u16_le(&mut buf, base + 10, item.icon_xor_plane.len() as u16);
            write_u16_le(&mut buf, base + 12, p_header);
            write_u16_le(&mut buf, base + 14, p_and);
            write_u16_le(&mut buf, base + 16, p_xor);
            write_u16_le(&mut buf, base + 18, p_item_name);
            write_u16_le(&mut buf, base + 20, p_command);
            write_u16_le(&mut buf, base + 22, p_icon_path);
        }

        // Pad to even boundary before TAGDATA so checksum word alignment is clean.
        if buf.len() % 2 != 0 {
            buf.push(0);
        }
        let cb_group = buf.len() as u16;

        // Emit Windows 3.1 TAGDATA section.
        let has_tags = self.items.iter().any(|it| {
            !it.working_dir.is_empty() || it.hotkey != 0 || it.minimize_on_run || it.separate_vdm
        });
        if has_tags {
            // Magic tag: wID=0x8000, wItem=0xFFFF, cb=10, "PMCC"
            push_tag(&mut buf, TAG_ID_MAGIC, 0xFFFF, b"PMCC");
            for (slot, item) in self.items.iter().enumerate() {
                let w_item = slot as u16;
                if !item.working_dir.is_empty() {
                    let mut dir_bytes = item.working_dir.as_bytes().to_vec();
                    dir_bytes.push(0);
                    push_tag(&mut buf, TAG_ID_APPLICATIONDIR, w_item, &dir_bytes);
                }
                if item.hotkey != 0 {
                    push_tag(&mut buf, TAG_ID_HOTKEY, w_item, &item.hotkey.to_le_bytes());
                }
                if item.minimize_on_run {
                    push_tag(&mut buf, TAG_ID_MINIMIZE, w_item, &[]);
                }
                if item.separate_vdm {
                    push_tag(&mut buf, TAG_ID_NEWVDM, w_item, &[]);
                }
            }
            // Terminator tag: wID=0xFFFF, wItem=0xFFFF, cb=0
            buf.extend_from_slice(&TAG_ID_LAST.to_le_bytes());
            buf.extend_from_slice(&0xFFFFu16.to_le_bytes());
            buf.extend_from_slice(&0u16.to_le_bytes());
        }

        if buf.len() % 2 != 0 {
            buf.push(0);
        }

        // Fill GROUPDEF header fields.
        write_u32_le(&mut buf, 0, GRP_MAGIC_PMCC);
        write_u16_le(&mut buf, 4, 0); // checksum placeholder
        write_u16_le(&mut buf, 6, cb_group);
        write_u16_le(&mut buf, 8, self.cmd_show);
        write_i16_le(&mut buf, 10, self.rc_normal.left);
        write_i16_le(&mut buf, 12, self.rc_normal.top);
        write_i16_le(&mut buf, 14, self.rc_normal.right);
        write_i16_le(&mut buf, 16, self.rc_normal.bottom);
        write_i16_le(&mut buf, 18, self.pt_min.x);
        write_i16_le(&mut buf, 20, self.pt_min.y);
        write_u16_le(&mut buf, 22, p_name);
        write_u16_le(&mut buf, 24, self.log_pixels_x);
        write_u16_le(&mut buf, 26, self.log_pixels_y);
        buf[28] = self.bits_per_pixel;
        buf[29] = self.planes;
        write_u16_le(&mut buf, 30, 0); // wReserved
        write_u16_le(&mut buf, 32, c_items as u16);

        for (slot, off) in item_offsets.into_iter().enumerate() {
            write_u16_le(&mut buf, 34 + slot * 2, off);
        }

        // Compute 16-bit twos-complement checksum so sum of all u16 words == 0.
        let mut sum: u16 = 0;
        let mut i = 0;
        while i + 1 < buf.len() {
            sum = sum.wrapping_add(u16::from_le_bytes([buf[i], buf[i + 1]]));
            i += 2;
        }
        let checksum = 0u16.wrapping_sub(sum);
        write_u16_le(&mut buf, 4, checksum);

        buf
    }
}

/// `[Settings]` section of `PROGMAN.INI`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgmanSettings {
    pub window_rect: Rect16,
    pub window_show: u16,
    pub save_settings: bool,
    pub min_on_run: bool,
    pub auto_arrange: bool,
    pub startup_group: String,
    pub order: Vec<u16>,
    pub display_drv: String,
}

impl Default for ProgmanSettings {
    fn default() -> Self {
        Self {
            window_rect: Rect16::new(68, 48, 580, 384),
            window_show: SW_SHOWNORMAL,
            save_settings: true,
            min_on_run: false,
            auto_arrange: true,
            startup_group: "StartUp".to_string(),
            order: Vec::new(),
            display_drv: "vga.drv".to_string(),
        }
    }
}

/// `[Restrictions]` section of `PROGMAN.INI`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ProgmanRestrictions {
    pub no_run: bool,
    pub no_close: bool,
    pub no_save_settings: bool,
    pub no_file_menu: bool,
    /// `0` = full access, `1` = no group create/delete/rename,
    /// `2` = no item create/delete/edit, `3` = no command-line edits, `4` = read-only.
    pub edit_level: u8,
}

/// Parsed `PROGMAN.INI` file.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ProgmanIni {
    pub settings: ProgmanSettings,
    /// Group number (`Group1` -> `1`) mapped to `.GRP` path.
    pub groups: BTreeMap<u16, String>,
    pub restrictions: ProgmanRestrictions,
}

impl ProgmanIni {
    pub fn parse(text: &str) -> Self {
        let mut ini = Self::default();
        let mut section = String::new();

        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') {
                section = line[1..line.len() - 1].trim().to_ascii_lowercase();
                continue;
            }
            let Some((k, v)) = line.split_once('=') else {
                continue;
            };
            let key = k.trim();
            let val = v.trim();
            match section.as_str() {
                "settings" => match key.to_ascii_lowercase().as_str() {
                    "window" => {
                        let nums: Vec<i32> = val
                            .split_whitespace()
                            .filter_map(|s| s.parse::<i32>().ok())
                            .collect();
                        if nums.len() >= 4 {
                            ini.settings.window_rect = Rect16::new(
                                nums[0] as i16,
                                nums[1] as i16,
                                nums[2] as i16,
                                nums[3] as i16,
                            );
                        }
                        if nums.len() >= 5 {
                            ini.settings.window_show = nums[4] as u16;
                        }
                    }
                    "savesettings" => ini.settings.save_settings = parse_ini_bool(val),
                    "minonrun" => ini.settings.min_on_run = parse_ini_bool(val),
                    "autoarrange" => ini.settings.auto_arrange = parse_ini_bool(val),
                    "startup" => ini.settings.startup_group = val.to_string(),
                    "order" => {
                        ini.settings.order = val
                            .split_whitespace()
                            .filter_map(|s| s.parse::<u16>().ok())
                            .collect();
                    }
                    "display.drv" => ini.settings.display_drv = val.to_string(),
                    _ => {}
                },
                "groups" => {
                    let lower = key.to_ascii_lowercase();
                    if let Some(num_str) = lower.strip_prefix("group")
                        && let Ok(num) = num_str.parse::<u16>()
                    {
                        ini.groups.insert(num, val.to_string());
                    }
                }
                "restrictions" => match key.to_ascii_lowercase().as_str() {
                    "norun" => ini.restrictions.no_run = parse_ini_bool(val),
                    "noclose" => ini.restrictions.no_close = parse_ini_bool(val),
                    "nosavesettings" => ini.restrictions.no_save_settings = parse_ini_bool(val),
                    "nofilemenu" => ini.restrictions.no_file_menu = parse_ini_bool(val),
                    "editlevel" => {
                        if let Ok(lvl) = val.parse::<u8>() {
                            ini.restrictions.edit_level = lvl.min(4);
                        }
                    }
                    _ => {}
                },
                _ => {}
            }
        }

        ini
    }

    pub fn to_ini_string(&self) -> String {
        let mut out = String::new();
        out.push_str("[Settings]\r\n");
        out.push_str(&format!(
            "Window={} {} {} {} {}\r\n",
            self.settings.window_rect.left,
            self.settings.window_rect.top,
            self.settings.window_rect.right,
            self.settings.window_rect.bottom,
            self.settings.window_show
        ));
        out.push_str(&format!(
            "SaveSettings={}\r\n",
            u8::from(self.settings.save_settings)
        ));
        out.push_str(&format!("MinOnRun={}\r\n", u8::from(self.settings.min_on_run)));
        out.push_str(&format!(
            "AutoArrange={}\r\n",
            u8::from(self.settings.auto_arrange)
        ));
        if !self.settings.startup_group.is_empty() {
            out.push_str(&format!("Startup={}\r\n", self.settings.startup_group));
        }
        if !self.settings.order.is_empty() {
            let order_str: Vec<String> = self.settings.order.iter().map(|n| n.to_string()).collect();
            out.push_str(&format!("Order= {}\r\n", order_str.join(" ")));
        }
        if !self.settings.display_drv.is_empty() {
            out.push_str(&format!("display.drv={}\r\n", self.settings.display_drv));
        }

        out.push_str("\r\n[Groups]\r\n");
        for (num, path) in &self.groups {
            out.push_str(&format!("Group{num}={path}\r\n"));
        }

        let r = &self.restrictions;
        if r.no_run || r.no_close || r.no_save_settings || r.no_file_menu || r.edit_level > 0 {
            out.push_str("\r\n[Restrictions]\r\n");
            if r.no_run {
                out.push_str("NoRun=1\r\n");
            }
            if r.no_close {
                out.push_str("NoClose=1\r\n");
            }
            if r.no_save_settings {
                out.push_str("NoSaveSettings=1\r\n");
            }
            if r.no_file_menu {
                out.push_str("NoFileMenu=1\r\n");
            }
            if r.edit_level > 0 {
                out.push_str(&format!("EditLevel={}\r\n", r.edit_level));
            }
        }
        out
    }
}

/// Parsed `PROGMAN` DDE execute command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DdeCommand {
    CreateGroup {
        name: String,
        group_path: Option<String>,
    },
    ShowGroup {
        name: String,
        show_cmd: u16,
    },
    AddItem {
        cmd_line: String,
        name: Option<String>,
        icon_path: Option<String>,
        icon_index: u16,
        x_pos: Option<i16>,
        y_pos: Option<i16>,
        def_dir: Option<String>,
        hotkey: u16,
        minimize: bool,
        separate_vdm: bool,
    },
    DeleteGroup {
        name: String,
    },
    DeleteItem {
        name: String,
    },
    ReplaceItem {
        name: String,
    },
    Reload {
        name: Option<String>,
    },
    ExitProgman {
        save_groups: bool,
    },
}

/// Error returned when parsing or executing a `PROGMAN` DDE script.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DdeError {
    SyntaxError(String),
    UnknownCommand(String),
    InvalidArguments(String),
    NoActiveGroup,
    GroupNotFound(String),
    ItemNotFound(String),
    Restricted(&'static str),
}

impl fmt::Display for DdeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SyntaxError(s) => write!(f, "DDE syntax error: {s}"),
            Self::UnknownCommand(c) => write!(f, "unknown PROGMAN DDE command: {c}"),
            Self::InvalidArguments(s) => write!(f, "invalid DDE arguments: {s}"),
            Self::NoActiveGroup => write!(f, "no active group in Program Manager"),
            Self::GroupNotFound(g) => write!(f, "group not found: {g}"),
            Self::ItemNotFound(i) => write!(f, "item not found: {i}"),
            Self::Restricted(r) => write!(f, "operation blocked by PROGMAN.INI restriction: {r}"),
        }
    }
}

impl std::error::Error for DdeError {}

/// Parses a `PROGMAN` DDE execute script containing one or more `[Command(args...)]` calls.
pub fn parse_dde_script(script: &str) -> Result<Vec<DdeCommand>, DdeError> {
    let bytes = script.as_bytes();
    let mut i = 0;
    let mut cmds = Vec::new();

    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        if bytes[i] != b'[' {
            return Err(DdeError::SyntaxError(format!(
                "expected '[' at byte {i}"
            )));
        }
        i += 1;
        let cmd_start = i;
        while i < bytes.len() && bytes[i] != b'(' && bytes[i] != b']' {
            i += 1;
        }
        let cmd_name = script[cmd_start..i].trim();
        let mut args = Vec::new();
        if i < bytes.len() && bytes[i] == b'(' {
            i += 1;
            let (parsed_args, next_i) = parse_dde_args(script, i)?;
            args = parsed_args;
            i = next_i;
        }
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b']' {
            return Err(DdeError::SyntaxError(format!(
                "expected ']' closing command {cmd_name}"
            )));
        }
        i += 1;

        cmds.push(build_dde_command(cmd_name, &args)?);
    }

    Ok(cmds)
}

fn parse_dde_args(script: &str, mut i: usize) -> Result<(Vec<String>, usize), DdeError> {
    let bytes = script.as_bytes();
    let mut args = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut saw_any = false;

    while i < bytes.len() {
        let ch = bytes[i] as char;
        if in_quotes {
            if ch == '"' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                    current.push('"');
                    i += 2;
                } else {
                    in_quotes = false;
                    i += 1;
                }
            } else {
                current.push(ch);
                i += 1;
            }
        } else {
            match ch {
                '"' => {
                    in_quotes = true;
                    saw_any = true;
                    i += 1;
                }
                ',' => {
                    args.push(current.trim().to_string());
                    current.clear();
                    saw_any = true;
                    i += 1;
                }
                ')' => {
                    if saw_any || !current.trim().is_empty() {
                        args.push(current.trim().to_string());
                    }
                    return Ok((args, i + 1));
                }
                _ => {
                    if !ch.is_ascii_whitespace() || !current.is_empty() {
                        current.push(ch);
                    }
                    i += 1;
                }
            }
        }
    }

    Err(DdeError::SyntaxError("unterminated '(' in DDE command".into()))
}

fn build_dde_command(cmd_name: &str, args: &[String]) -> Result<DdeCommand, DdeError> {
    let arg_opt = |idx: usize| -> Option<String> {
        args.get(idx).and_then(|s| {
            if s.is_empty() {
                None
            } else {
                Some(s.clone())
            }
        })
    };

    match cmd_name.to_ascii_lowercase().as_str() {
        "creategroup" => {
            let name = arg_opt(0)
                .ok_or_else(|| DdeError::InvalidArguments("CreateGroup requires GroupName".into()))?;
            let group_path = arg_opt(1);
            Ok(DdeCommand::CreateGroup { name, group_path })
        }
        "showgroup" => {
            let name = arg_opt(0)
                .ok_or_else(|| DdeError::InvalidArguments("ShowGroup requires GroupName".into()))?;
            let show_cmd = arg_opt(1)
                .and_then(|s| s.parse::<u16>().ok())
                .ok_or_else(|| DdeError::InvalidArguments("ShowGroup requires numeric ShowCommand".into()))?;
            Ok(DdeCommand::ShowGroup { name, show_cmd })
        }
        "additem" => {
            let cmd_line = arg_opt(0)
                .ok_or_else(|| DdeError::InvalidArguments("AddItem requires CmdLine".into()))?;
            let name = arg_opt(1);
            let icon_path = arg_opt(2);
            let icon_index = arg_opt(3)
                .and_then(|s| s.parse::<u16>().ok())
                .unwrap_or(0);
            let x_pos = arg_opt(4).and_then(|s| s.parse::<i16>().ok()).filter(|&x| x >= 0);
            let y_pos = arg_opt(5).and_then(|s| s.parse::<i16>().ok()).filter(|&y| y >= 0);
            let def_dir = arg_opt(6);
            let hotkey = arg_opt(7)
                .and_then(|s| s.parse::<u16>().ok())
                .unwrap_or(0);
            let minimize = arg_opt(8).map(|s| parse_ini_bool(&s)).unwrap_or(false);
            let separate_vdm = arg_opt(9).map(|s| parse_ini_bool(&s)).unwrap_or(false);
            Ok(DdeCommand::AddItem {
                cmd_line,
                name,
                icon_path,
                icon_index,
                x_pos,
                y_pos,
                def_dir,
                hotkey,
                minimize,
                separate_vdm,
            })
        }
        "deletegroup" => {
            let name = arg_opt(0)
                .ok_or_else(|| DdeError::InvalidArguments("DeleteGroup requires GroupName".into()))?;
            Ok(DdeCommand::DeleteGroup { name })
        }
        "deleteitem" => {
            let name = arg_opt(0)
                .ok_or_else(|| DdeError::InvalidArguments("DeleteItem requires ItemName".into()))?;
            Ok(DdeCommand::DeleteItem { name })
        }
        "replaceitem" => {
            let name = arg_opt(0)
                .ok_or_else(|| DdeError::InvalidArguments("ReplaceItem requires ItemName".into()))?;
            Ok(DdeCommand::ReplaceItem { name })
        }
        "reload" => Ok(DdeCommand::Reload { name: arg_opt(0) }),
        "exitprogman" => {
            let save_groups = arg_opt(0).map(|s| parse_ini_bool(&s)).unwrap_or(false);
            Ok(DdeCommand::ExitProgman { save_groups })
        }
        _ => Err(DdeError::UnknownCommand(cmd_name.to_string())),
    }
}

/// MDI child window representing a Program Manager group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupWindow {
    pub id: u16,
    pub file_path: String,
    pub group: GrpFile,
    pub dirty: bool,
    /// Last persisted `.GRP` image, used by `[Reload(name)]`.
    pub saved_snapshot: Option<Vec<u8>>,
}

/// Descriptor returned when the user launches an item from Program Manager.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchRequest {
    pub command: String,
    pub working_dir: String,
    pub minimize_item: bool,
    pub minimize_progman: bool,
    pub separate_vdm: bool,
}

/// Live Program Manager (`progman.exe`) MDI shell state.
#[derive(Debug, Clone)]
pub struct ProgramManager {
    pub client_width: i16,
    pub client_height: i16,
    pub settings: ProgmanSettings,
    pub restrictions: ProgmanRestrictions,
    pub groups: Vec<GroupWindow>,
    pub active_group: Option<usize>,
    pub z_order: Vec<u16>,
    pub minimized: bool,
    pub exit_requested: Option<bool>,
    next_group_id: u16,
    pending_replace_pos: Option<Point16>,
}

impl ProgramManager {
    pub fn new(client_width: i16, client_height: i16) -> Self {
        Self {
            client_width: client_width.max(160),
            client_height: client_height.max(120),
            settings: ProgmanSettings::default(),
            restrictions: ProgmanRestrictions::default(),
            groups: Vec::new(),
            active_group: None,
            z_order: Vec::new(),
            minimized: false,
            exit_requested: None,
            next_group_id: 1,
            pending_replace_pos: None,
        }
    }

    pub fn from_ini(ini: ProgmanIni, client_width: i16, client_height: i16) -> Self {
        let mut pm = Self::new(client_width, client_height);
        pm.settings = ini.settings;
        pm.restrictions = ini.restrictions;
        for (num, path) in ini.groups {
            let group_name = stem_from_path(&path);
            let mut grp = GrpFile::new(group_name);
            let snapshot = grp.to_bytes();
            grp.cb_group = read_u16_le(&snapshot, 6).unwrap_or(0);
            pm.groups.push(GroupWindow {
                id: num,
                file_path: path,
                group: grp,
                dirty: false,
                saved_snapshot: Some(snapshot),
            });
            pm.z_order.push(num);
            pm.next_group_id = pm.next_group_id.max(num.saturating_add(1));
        }
        if !pm.groups.is_empty() {
            pm.active_group = Some(0);
        }
        pm
    }

    pub fn to_ini(&self) -> ProgmanIni {
        let mut groups = BTreeMap::new();
        for gw in &self.groups {
            groups.insert(gw.id, gw.file_path.clone());
        }
        let mut settings = self.settings.clone();
        settings.order = self.z_order.clone();
        ProgmanIni {
            settings,
            groups,
            restrictions: self.restrictions.clone(),
        }
    }

    pub fn find_group_index(&self, name: &str) -> Option<usize> {
        self.groups
            .iter()
            .position(|g| g.group.name.eq_ignore_ascii_case(name))
    }

    pub fn import_group_bytes(
        &mut self,
        file_path: impl Into<String>,
        bytes: &[u8],
    ) -> Result<usize, GrpError> {
        let grp = GrpFile::parse(bytes)?;
        let id = self.next_group_id;
        self.next_group_id = self.next_group_id.saturating_add(1);
        self.groups.push(GroupWindow {
            id,
            file_path: file_path.into(),
            group: grp,
            dirty: false,
            saved_snapshot: Some(bytes.to_vec()),
        });
        let idx = self.groups.len() - 1;
        self.z_order.push(id);
        self.active_group = Some(idx);
        Ok(idx)
    }

    pub fn export_group_bytes(&mut self, group_idx: usize) -> Option<Vec<u8>> {
        let gw = self.groups.get_mut(group_idx)?;
        let bytes = gw.group.to_bytes();
        gw.saved_snapshot = Some(bytes.clone());
        gw.dirty = false;
        Some(bytes)
    }

    /// Executes a `PROGMAN` DDE execute script (one or more `[Command(...)]` calls).
    pub fn execute_dde(&mut self, script: &str) -> Result<usize, DdeError> {
        let commands = parse_dde_script(script)?;
        let mut executed = 0;
        for cmd in commands {
            self.execute_dde_command(cmd)?;
            executed += 1;
        }
        Ok(executed)
    }

    /// Answers a `PROGMAN` DDE request item (`"GROUPS"` or a group name).
    pub fn request_dde(&self, item: &str) -> Result<String, DdeError> {
        if item.eq_ignore_ascii_case("GROUPS") {
            let mut out = String::new();
            for gw in &self.groups {
                out.push_str(&gw.group.name);
                out.push_str("\r\n");
            }
            return Ok(out);
        }
        let idx = self
            .find_group_index(item)
            .ok_or_else(|| DdeError::GroupNotFound(item.to_string()))?;
        let gw = &self.groups[idx];
        let mut out = format!(
            "\"{}\",\"{}\",{},{}\r\n",
            gw.group.name,
            gw.file_path,
            gw.group.items.len(),
            gw.group.cmd_show
        );
        for it in &gw.group.items {
            out.push_str(&format!(
                "\"{}\",\"{}\",\"{}\",\"{}\",{},{},{},{},{}\r\n",
                it.name,
                it.command,
                it.working_dir,
                it.icon_path,
                it.position.x,
                it.position.y,
                it.icon_index,
                it.hotkey,
                u8::from(it.minimize_on_run)
            ));
        }
        Ok(out)
    }

    pub fn execute_dde_command(&mut self, cmd: DdeCommand) -> Result<(), DdeError> {
        match cmd {
            DdeCommand::CreateGroup { name, group_path } => {
                if let Some(idx) = self.find_group_index(&name) {
                    self.activate_group(idx);
                    self.pending_replace_pos = None;
                    return Ok(());
                }
                if self.restrictions.edit_level >= 1 {
                    return Err(DdeError::Restricted("EditLevel >= 1"));
                }
                let id = self.next_group_id;
                self.next_group_id = self.next_group_id.saturating_add(1);
                let path = group_path.unwrap_or_else(|| default_grp_filename(&name));
                let mut grp = GrpFile::new(name);
                let step = ((self.groups.len() as i16) % 8) * 22;
                grp.rc_normal = Rect16::new(
                    step,
                    step,
                    (step + (self.client_width * 3 / 4)).min(self.client_width),
                    (step + (self.client_height * 3 / 4)).min(self.client_height),
                );
                let snap = grp.to_bytes();
                self.groups.push(GroupWindow {
                    id,
                    file_path: path,
                    group: grp,
                    dirty: true,
                    saved_snapshot: Some(snap),
                });
                let idx = self.groups.len() - 1;
                self.z_order.push(id);
                self.active_group = Some(idx);
                self.pending_replace_pos = None;
                Ok(())
            }
            DdeCommand::ShowGroup { name, show_cmd } => {
                let idx = self
                    .find_group_index(&name)
                    .ok_or_else(|| DdeError::GroupNotFound(name))?;
                self.groups[idx].group.cmd_show = show_cmd;
                self.groups[idx].dirty = true;
                if show_cmd != SW_SHOWNOACTIVATE && show_cmd != SW_SHOWMINNOACTIVE && show_cmd != SW_SHOWNA {
                    self.activate_group(idx);
                }
                Ok(())
            }
            DdeCommand::AddItem {
                cmd_line,
                name,
                icon_path,
                icon_index,
                x_pos,
                y_pos,
                def_dir,
                hotkey,
                minimize,
                separate_vdm,
            } => {
                if self.restrictions.edit_level >= 2 {
                    return Err(DdeError::Restricted("EditLevel >= 2"));
                }
                let idx = self.active_group.ok_or(DdeError::NoActiveGroup)?;
                let item_name = name.unwrap_or_else(|| stem_from_path(&cmd_line));
                let pos = if let (Some(x), Some(y)) = (x_pos, y_pos) {
                    Point16 { x, y }
                } else if let Some(replaced) = self.pending_replace_pos.take() {
                    replaced
                } else {
                    self.next_icon_position(idx)
                };
                let mut item = GrpItem::new(item_name, cmd_line);
                item.icon_path = icon_path.unwrap_or_default();
                item.icon_index = icon_index;
                item.position = pos;
                item.working_dir = def_dir.unwrap_or_default();
                item.hotkey = hotkey;
                item.minimize_on_run = minimize;
                item.separate_vdm = separate_vdm;

                self.groups[idx].group.items.push(item);
                self.groups[idx].dirty = true;
                if self.settings.auto_arrange && x_pos.is_none() && y_pos.is_none() {
                    self.arrange_icons_in_group(idx);
                }
                Ok(())
            }
            DdeCommand::DeleteGroup { name } => {
                if self.restrictions.edit_level >= 1 {
                    return Err(DdeError::Restricted("EditLevel >= 1"));
                }
                let idx = self
                    .find_group_index(&name)
                    .ok_or_else(|| DdeError::GroupNotFound(name))?;
                let removed = self.groups.remove(idx);
                self.z_order.retain(|&id| id != removed.id);
                self.active_group = if self.groups.is_empty() {
                    None
                } else {
                    Some(idx.min(self.groups.len() - 1))
                };
                self.pending_replace_pos = None;
                Ok(())
            }
            DdeCommand::DeleteItem { name } => {
                if self.restrictions.edit_level >= 2 {
                    return Err(DdeError::Restricted("EditLevel >= 2"));
                }
                let idx = self.active_group.ok_or(DdeError::NoActiveGroup)?;
                let items = &mut self.groups[idx].group.items;
                let before = items.len();
                items.retain(|it| !it.name.eq_ignore_ascii_case(&name));
                if items.len() == before {
                    return Err(DdeError::ItemNotFound(name));
                }
                self.groups[idx].dirty = true;
                if self.settings.auto_arrange {
                    self.arrange_icons_in_group(idx);
                }
                Ok(())
            }
            DdeCommand::ReplaceItem { name } => {
                if self.restrictions.edit_level >= 2 {
                    return Err(DdeError::Restricted("EditLevel >= 2"));
                }
                let idx = self.active_group.ok_or(DdeError::NoActiveGroup)?;
                let items = &mut self.groups[idx].group.items;
                let pos_idx = items
                    .iter()
                    .position(|it| it.name.eq_ignore_ascii_case(&name))
                    .ok_or_else(|| DdeError::ItemNotFound(name))?;
                let removed = items.remove(pos_idx);
                self.pending_replace_pos = Some(removed.position);
                self.groups[idx].dirty = true;
                Ok(())
            }
            DdeCommand::Reload { name } => {
                if let Some(group_name) = name {
                    let idx = self
                        .find_group_index(&group_name)
                        .ok_or_else(|| DdeError::GroupNotFound(group_name))?;
                    if let Some(snap) = self.groups[idx].saved_snapshot.clone()
                        && let Ok(parsed) = GrpFile::parse(&snap)
                    {
                        self.groups[idx].group = parsed;
                        self.groups[idx].dirty = false;
                    }
                } else {
                    for gw in &mut self.groups {
                        if let Some(snap) = gw.saved_snapshot.clone()
                            && let Ok(parsed) = GrpFile::parse(&snap)
                        {
                            gw.group = parsed;
                            gw.dirty = false;
                        }
                    }
                }
                Ok(())
            }
            DdeCommand::ExitProgman { save_groups } => {
                if self.restrictions.no_close {
                    return Err(DdeError::Restricted("NoClose=1"));
                }
                if save_groups && !self.restrictions.no_save_settings {
                    for gw in &mut self.groups {
                        let bytes = gw.group.to_bytes();
                        gw.saved_snapshot = Some(bytes);
                        gw.dirty = false;
                    }
                }
                self.exit_requested = Some(save_groups);
                Ok(())
            }
        }
    }

    pub fn activate_group(&mut self, idx: usize) {
        if idx < self.groups.len() {
            let id = self.groups[idx].id;
            self.z_order.retain(|&z| z != id);
            self.z_order.push(id);
            self.active_group = Some(idx);
        }
    }

    /// MDI Window -> Cascade.
    pub fn cascade(&mut self) {
        let open_indices: Vec<usize> = self
            .groups
            .iter()
            .enumerate()
            .filter(|(_, g)| !is_minimized_show(g.group.cmd_show))
            .map(|(i, _)| i)
            .collect();
        if open_indices.is_empty() {
            return;
        }
        let step: i16 = 22;
        let win_w = ((self.client_width as i32) * 3 / 4).max(160) as i16;
        let win_h = ((self.client_height as i32) * 3 / 4).max(100) as i16;
        let max_steps = (((self.client_height - win_h).max(step)) / step).max(1);

        for (slot, idx) in open_indices.into_iter().enumerate() {
            let k = (slot as i16) % max_steps;
            let x = k * step;
            let y = k * step;
            let gw = &mut self.groups[idx];
            gw.group.cmd_show = SW_SHOWNORMAL;
            gw.group.rc_normal = Rect16::new(
                x,
                y,
                (x + win_w).min(self.client_width),
                (y + win_h).min(self.client_height),
            );
            gw.dirty = true;
        }
    }

    /// MDI Window -> Tile (classic horizontal/grid tiling across the MDI client area).
    pub fn tile(&mut self) {
        let open_indices: Vec<usize> = self
            .groups
            .iter()
            .enumerate()
            .filter(|(_, g)| !is_minimized_show(g.group.cmd_show))
            .map(|(i, _)| i)
            .collect();
        let count = open_indices.len();
        if count == 0 {
            return;
        }
        let has_minimized = self
            .groups
            .iter()
            .any(|g| is_minimized_show(g.group.cmd_show));
        let usable_h = if has_minimized {
            (self.client_height - ICON_SPACING_Y).max(80)
        } else {
            self.client_height
        };

        let cols = (count as f64).sqrt().ceil() as usize;
        let rows = count.div_ceil(cols);
        let cell_w = self.client_width / (cols as i16).max(1);
        let cell_h = usable_h / (rows as i16).max(1);

        for (n, idx) in open_indices.into_iter().enumerate() {
            let col = (n % cols) as i16;
            let row = (n / cols) as i16;
            let left = col * cell_w;
            let top = row * cell_h;
            let right = if col as usize + 1 == cols {
                self.client_width
            } else {
                left + cell_w
            };
            let bottom = if row as usize + 1 == rows {
                usable_h
            } else {
                top + cell_h
            };
            let gw = &mut self.groups[idx];
            gw.group.cmd_show = SW_SHOWNORMAL;
            gw.group.rc_normal = Rect16::new(left, top, right, bottom);
            gw.dirty = true;
        }

        if has_minimized {
            self.arrange_minimized_groups();
        }
    }

    /// Window -> Arrange Icons: arranges icons in the active group (or minimized groups if active is minimized).
    pub fn arrange_icons(&mut self) {
        if let Some(idx) = self.active_group {
            if is_minimized_show(self.groups[idx].group.cmd_show) {
                self.arrange_minimized_groups();
            } else {
                self.arrange_icons_in_group(idx);
            }
        } else {
            self.arrange_minimized_groups();
        }
    }

    pub fn arrange_icons_in_group(&mut self, group_idx: usize) {
        let Some(gw) = self.groups.get_mut(group_idx) else {
            return;
        };
        let inner_w = (gw.group.rc_normal.width() - ICON_MARGIN_X).max(ICON_SPACING_X);
        let cols = (inner_w / ICON_SPACING_X).max(1);
        for (i, item) in gw.group.items.iter_mut().enumerate() {
            let col = (i as i16) % cols;
            let row = (i as i16) / cols;
            item.position = Point16 {
                x: ICON_MARGIN_X + col * ICON_SPACING_X,
                y: ICON_MARGIN_Y + row * ICON_SPACING_Y,
            };
        }
        gw.dirty = true;
    }

    pub fn arrange_minimized_groups(&mut self) {
        let mut col: i16 = 0;
        let y = (self.client_height - ICON_SPACING_Y).max(0);
        for gw in &mut self.groups {
            if is_minimized_show(gw.group.cmd_show) {
                gw.group.pt_min = Point16 {
                    x: ICON_MARGIN_X + col * ICON_SPACING_X,
                    y,
                };
                col += 1;
                gw.dirty = true;
            }
        }
    }

    pub fn toggle_auto_arrange(&mut self) -> bool {
        self.settings.auto_arrange = !self.settings.auto_arrange;
        if self.settings.auto_arrange {
            for idx in 0..self.groups.len() {
                self.arrange_icons_in_group(idx);
            }
        }
        self.settings.auto_arrange
    }

    pub fn toggle_minimize_on_use(&mut self) -> bool {
        self.settings.min_on_run = !self.settings.min_on_run;
        self.settings.min_on_run
    }

    pub fn toggle_save_settings_on_exit(&mut self) -> bool {
        if self.restrictions.no_save_settings {
            return false;
        }
        self.settings.save_settings = !self.settings.save_settings;
        self.settings.save_settings
    }

    /// Launches a program item, applying `Minimize on Use` and item flags.
    pub fn launch_item(&mut self, group_idx: usize, item_idx: usize) -> Option<LaunchRequest> {
        let item = self.groups.get(group_idx)?.group.items.get(item_idx)?;
        let req = LaunchRequest {
            command: item.command.clone(),
            working_dir: item.working_dir.clone(),
            minimize_item: item.minimize_on_run,
            minimize_progman: self.settings.min_on_run,
            separate_vdm: item.separate_vdm,
        };
        if self.settings.min_on_run {
            self.minimized = true;
        }
        Some(req)
    }

    fn next_icon_position(&self, group_idx: usize) -> Point16 {
        let gw = &self.groups[group_idx];
        let inner_w = (gw.group.rc_normal.width() - ICON_MARGIN_X).max(ICON_SPACING_X);
        let cols = (inner_w / ICON_SPACING_X).max(1);
        let i = gw.group.items.len() as i16;
        Point16 {
            x: ICON_MARGIN_X + (i % cols) * ICON_SPACING_X,
            y: ICON_MARGIN_Y + (i / cols) * ICON_SPACING_Y,
        }
    }
}

fn is_minimized_show(show: u16) -> bool {
    matches!(show, SW_SHOWMINIMIZED | SW_MINIMIZE | SW_SHOWMINNOACTIVE)
}

fn parse_ini_bool(s: &str) -> bool {
    matches!(s.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes")
}

fn stem_from_path(path: &str) -> String {
    let base = path
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(path)
        .trim();
    match base.rsplit_once('.') {
        Some((stem, _)) if !stem.is_empty() => stem.to_string(),
        _ => base.to_string(),
    }
}

fn default_grp_filename(group_name: &str) -> String {
    let mut stem = String::new();
    for ch in group_name.chars() {
        if ch.is_ascii_alphanumeric() && stem.len() < 8 {
            stem.push(ch.to_ascii_uppercase());
        }
    }
    if stem.is_empty() {
        stem.push_str("GROUP");
    }
    format!("{stem}.GRP")
}

fn push_cstr(buf: &mut Vec<u8>, s: &str) {
    buf.extend_from_slice(s.as_bytes());
    buf.push(0);
}

fn push_tag(buf: &mut Vec<u8>, w_id: u16, w_item: u16, payload: &[u8]) {
    let cb = (6 + payload.len()) as u16;
    buf.extend_from_slice(&w_id.to_le_bytes());
    buf.extend_from_slice(&w_item.to_le_bytes());
    buf.extend_from_slice(&cb.to_le_bytes());
    buf.extend_from_slice(payload);
}

fn read_u16_le(data: &[u8], off: usize) -> Result<u16, GrpError> {
    if off + 2 > data.len() {
        return Err(GrpError::TooShort);
    }
    Ok(u16::from_le_bytes([data[off], data[off + 1]]))
}

fn read_i16_le(data: &[u8], off: usize) -> Result<i16, GrpError> {
    Ok(read_u16_le(data, off)? as i16)
}

fn read_u32_le(data: &[u8], off: usize) -> Result<u32, GrpError> {
    if off + 4 > data.len() {
        return Err(GrpError::TooShort);
    }
    Ok(u32::from_le_bytes([
        data[off],
        data[off + 1],
        data[off + 2],
        data[off + 3],
    ]))
}

fn write_u16_le(buf: &mut [u8], off: usize, val: u16) {
    buf[off..off + 2].copy_from_slice(&val.to_le_bytes());
}

fn write_i16_le(buf: &mut [u8], off: usize, val: i16) {
    buf[off..off + 2].copy_from_slice(&val.to_le_bytes());
}

fn write_u32_le(buf: &mut [u8], off: usize, val: u32) {
    buf[off..off + 4].copy_from_slice(&val.to_le_bytes());
}

fn read_cstr(data: &[u8], off: usize, field: &'static str) -> Result<String, GrpError> {
    if off >= data.len() {
        return Err(GrpError::InvalidOffset { field, offset: off });
    }
    let slice = &data[off..];
    let end = slice
        .iter()
        .position(|&b| b == 0)
        .ok_or(GrpError::UnterminatedString { field, offset: off })?;
    Ok(String::from_utf8_lossy(&slice[..end]).into_owned())
}

fn bytes_to_cstr(payload: &[u8]) -> String {
    let end = payload.iter().position(|&b| b == 0).unwrap_or(payload.len());
    String::from_utf8_lossy(&payload[..end]).into_owned()
}

fn read_blob(
    data: &[u8],
    off: usize,
    len: usize,
    field: &'static str,
) -> Result<Vec<u8>, GrpError> {
    if len == 0 || off == 0 {
        return Ok(Vec::new());
    }
    if off + len > data.len() {
        return Err(GrpError::InvalidOffset { field, offset: off });
    }
    Ok(data[off..off + len].to_vec())
}
