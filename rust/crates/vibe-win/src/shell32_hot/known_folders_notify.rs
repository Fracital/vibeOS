//! Known folders (`CSIDL_*` / `FOLDERID_*`), `SHGetFileInfoW`, `SHChangeNotify`
//! event bus, `ShellExecuteExW`, `SHFileOperationW`, and `shcore.dll` DPI / task pool APIs.

use std::collections::{BTreeMap, VecDeque};

use super::pidl_paths::{
    AssocQueryStringW, AssocRegistry, AssocStr, ILCreateFromPathW, ILIsEqual, ILIsParent,
    PathCanonicalizeW, PathCombineW, PathFindExtensionW, PathFindFileNameW, Pidl,
    SHGetPathFromIDListW, ASSOCF_NONE,
};

// ---------------------------------------------------------------------------
// Standard HRESULT and Win32 status constants
// ---------------------------------------------------------------------------

pub const S_OK: i32 = 0;
pub const E_FAIL: i32 = -2147467259; // 0x80004005
pub const E_INVALIDARG: i32 = -2147024809; // 0x80070057
pub const E_ACCESSDENIED: i32 = -2147024891; // 0x80070005
pub const HRESULT_ERROR_FILE_NOT_FOUND: i32 = -2147024894; // 0x80070002

/// 128-bit Windows `GUID` (`KNOWNFOLDERID` / `CLSID`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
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
}

// ---------------------------------------------------------------------------
// CSIDL_* constants
// ---------------------------------------------------------------------------

pub const CSIDL_DESKTOP: u32 = 0x0000;
pub const CSIDL_PROGRAMS: u32 = 0x0002;
pub const CSIDL_PERSONAL: u32 = 0x0005;
pub const CSIDL_MYDOCUMENTS: u32 = CSIDL_PERSONAL;
pub const CSIDL_STARTUP: u32 = 0x0007;
pub const CSIDL_RECENT: u32 = 0x0008;
pub const CSIDL_SENDTO: u32 = 0x0009;
pub const CSIDL_BITBUCKET: u32 = 0x000A;
pub const CSIDL_STARTMENU: u32 = 0x000B;
pub const CSIDL_MYMUSIC: u32 = 0x000D;
pub const CSIDL_MYVIDEO: u32 = 0x000E;
pub const CSIDL_DESKTOPDIRECTORY: u32 = 0x0010;
pub const CSIDL_FONTS: u32 = 0x0014;
pub const CSIDL_TEMPLATES: u32 = 0x0015;
pub const CSIDL_COMMON_STARTMENU: u32 = 0x0016;
pub const CSIDL_COMMON_PROGRAMS: u32 = 0x0017;
pub const CSIDL_COMMON_STARTUP: u32 = 0x0018;
pub const CSIDL_COMMON_DESKTOPDIRECTORY: u32 = 0x0019;
pub const CSIDL_APPDATA: u32 = 0x001A;
pub const CSIDL_LOCAL_APPDATA: u32 = 0x001C;
pub const CSIDL_COMMON_APPDATA: u32 = 0x0023;
pub const CSIDL_WINDOWS: u32 = 0x0024;
pub const CSIDL_SYSTEM: u32 = 0x0025;
pub const CSIDL_PROGRAM_FILES: u32 = 0x0026;
pub const CSIDL_MYPICTURES: u32 = 0x0027;
pub const CSIDL_PROFILE: u32 = 0x0028;
pub const CSIDL_SYSTEMX86: u32 = 0x0029;
pub const CSIDL_PROGRAM_FILESX86: u32 = 0x002A;
pub const CSIDL_PROGRAM_FILES_COMMON: u32 = 0x002B;
pub const CSIDL_FLAG_CREATE: u32 = 0x8000;
pub const CSIDL_FLAG_MASK: u32 = 0xFF00;

// ---------------------------------------------------------------------------
// FOLDERID_* GUIDs (exact Windows KnownFolders.h values)
// ---------------------------------------------------------------------------

#[allow(non_upper_case_globals)]
pub const FOLDERID_Desktop: Guid =
    Guid::new(0xB4BFCC3A, 0xDB2C, 0x424C, [0xB0, 0x29, 0x7F, 0xE9, 0x9A, 0x87, 0xC6, 0x41]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_Documents: Guid =
    Guid::new(0xFDD39AD0, 0x238F, 0x46AF, [0xAD, 0xB4, 0x6C, 0x85, 0x48, 0x03, 0x69, 0xC7]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_Downloads: Guid =
    Guid::new(0x374DE290, 0x123F, 0x4565, [0x91, 0x64, 0x39, 0xC4, 0x92, 0x5E, 0x46, 0x7B]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_Pictures: Guid =
    Guid::new(0x33E28130, 0x4E1E, 0x4676, [0x83, 0x5A, 0x98, 0x39, 0x5C, 0x3B, 0xC3, 0xBB]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_Music: Guid =
    Guid::new(0x4BD8D571, 0x6D19, 0x48D3, [0xBE, 0x97, 0x42, 0x22, 0x20, 0x08, 0x0E, 0x43]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_Videos: Guid =
    Guid::new(0x18989B1D, 0x99B5, 0x455B, [0x84, 0x1C, 0xAB, 0x7C, 0x74, 0xE4, 0xDD, 0xFC]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_ProgramFiles: Guid =
    Guid::new(0x905E63B6, 0xC1BF, 0x494E, [0xB2, 0x9C, 0x65, 0xB7, 0x32, 0xD3, 0xD2, 0x1A]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_ProgramFilesX86: Guid =
    Guid::new(0x7C5A40EF, 0xA0FB, 0x4BFC, [0x87, 0x4A, 0xC0, 0xF2, 0xE0, 0xB9, 0xFA, 0x8E]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_Windows: Guid =
    Guid::new(0xF38BF404, 0x1D43, 0x42F2, [0x93, 0x05, 0x67, 0xDE, 0x0B, 0x28, 0xFC, 0x23]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_System: Guid =
    Guid::new(0x1AC14E77, 0x02E7, 0x4E5D, [0xB7, 0x44, 0x2E, 0xB1, 0xAE, 0x51, 0x98, 0xB7]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_SystemX86: Guid =
    Guid::new(0xD65231B0, 0xB2F1, 0x4857, [0xA4, 0xCE, 0xA8, 0xE7, 0xC6, 0xEA, 0x7D, 0x27]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_RoamingAppData: Guid =
    Guid::new(0x3EB685DB, 0x65F9, 0x4CF6, [0xA0, 0x3A, 0xE3, 0xEF, 0x65, 0x72, 0x9F, 0x3D]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_LocalAppData: Guid =
    Guid::new(0xF1B32785, 0x6FBA, 0x4FCF, [0x9D, 0x55, 0x7B, 0x8E, 0x7F, 0x15, 0x70, 0x91]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_ProgramData: Guid =
    Guid::new(0x62AB5D82, 0xFDC1, 0x4DC3, [0xA9, 0xDD, 0x07, 0x0D, 0x1D, 0x49, 0x5D, 0x97]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_StartMenu: Guid =
    Guid::new(0x625B53C3, 0xAB48, 0x4EC1, [0xBA, 0x1F, 0xA1, 0xEF, 0x41, 0x46, 0xFC, 0x19]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_Startup: Guid =
    Guid::new(0xB97D20BB, 0xF46A, 0x4C97, [0xBA, 0x10, 0x5E, 0x36, 0x08, 0x43, 0x08, 0x54]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_Programs: Guid =
    Guid::new(0xA77F5D77, 0x2E2B, 0x44C3, [0xA6, 0xA2, 0xAB, 0xA6, 0x01, 0x05, 0x4A, 0x51]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_Fonts: Guid =
    Guid::new(0xFD228CB7, 0xAE11, 0x4AE3, [0x86, 0x4C, 0x16, 0xF3, 0x91, 0x0A, 0xB8, 0xFE]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_Profile: Guid =
    Guid::new(0x5E6C858F, 0x0E22, 0x4760, [0x9A, 0xFE, 0xEA, 0x33, 0x17, 0xB6, 0x71, 0x73]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_QuickLaunch: Guid =
    Guid::new(0x52A4F021, 0x7B75, 0x48A9, [0x9F, 0x6B, 0x4B, 0x87, 0xA2, 0x10, 0xBC, 0x8F]);
#[allow(non_upper_case_globals)]
pub const FOLDERID_RecycleBinFolder: Guid =
    Guid::new(0xB7534046, 0x3ECB, 0x4C18, [0xBE, 0x4E, 0x64, 0xCD, 0x4C, 0xB7, 0xD6, 0xAC]);

/// Known folder resolver backing `SHGetFolderPathW` and `SHGetKnownFolderPath`.
#[derive(Debug, Clone)]
pub struct KnownFolderStore {
    system_drive: String,
    username: String,
    overrides: BTreeMap<Guid, String>,
}

impl Default for KnownFolderStore {
    fn default() -> Self {
        Self::new("C:", "User")
    }
}

impl KnownFolderStore {
    pub fn new(system_drive: &str, username: &str) -> Self {
        Self {
            system_drive: system_drive.trim_end_matches('\\').to_string(),
            username: username.to_string(),
            overrides: BTreeMap::new(),
        }
    }

    pub fn set_override(&mut self, folder_id: Guid, path: &str) {
        self.overrides.insert(folder_id, path.to_string());
    }

    fn profile_dir(&self) -> String {
        format!("{}\\Users\\{}", self.system_drive, self.username)
    }

    /// Resolves a `FOLDERID_*` GUID (`shell32!SHGetKnownFolderPath`).
    #[allow(non_snake_case, non_upper_case_globals)]
    pub fn SHGetKnownFolderPath(&self, rfid: &Guid, _flags: u32) -> Result<String, i32> {
        if let Some(custom) = self.overrides.get(rfid) {
            return Ok(custom.clone());
        }
        let d = &self.system_drive;
        let profile = self.profile_dir();
        let path = match *rfid {
            FOLDERID_Desktop => format!("{}\\Desktop", profile),
            FOLDERID_Documents => format!("{}\\Documents", profile),
            FOLDERID_Downloads => format!("{}\\Downloads", profile),
            FOLDERID_Pictures => format!("{}\\Pictures", profile),
            FOLDERID_Music => format!("{}\\Music", profile),
            FOLDERID_Videos => format!("{}\\Videos", profile),
            FOLDERID_ProgramFiles => format!("{}\\Program Files", d),
            FOLDERID_ProgramFilesX86 => format!("{}\\Program Files (x86)", d),
            FOLDERID_Windows => format!("{}\\Windows", d),
            FOLDERID_System => format!("{}\\Windows\\System32", d),
            FOLDERID_SystemX86 => format!("{}\\Windows\\SysWOW64", d),
            FOLDERID_RoamingAppData => format!("{}\\AppData\\Roaming", profile),
            FOLDERID_LocalAppData => format!("{}\\AppData\\Local", profile),
            FOLDERID_ProgramData => format!("{}\\ProgramData", d),
            FOLDERID_StartMenu => {
                format!("{}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu", profile)
            }
            FOLDERID_Programs => format!(
                "{}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs",
                profile
            ),
            FOLDERID_Startup => format!(
                "{}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup",
                profile
            ),
            FOLDERID_Fonts => format!("{}\\Windows\\Fonts", d),
            FOLDERID_Profile => profile,
            FOLDERID_QuickLaunch => format!(
                "{}\\AppData\\Roaming\\Microsoft\\Internet Explorer\\Quick Launch",
                profile
            ),
            FOLDERID_RecycleBinFolder => "::{645FF040-5081-101B-9F08-00AA002F954E}".to_string(),
            _ => return Err(HRESULT_ERROR_FILE_NOT_FOUND),
        };
        Ok(path)
    }

    /// Resolves a legacy `CSIDL_*` identifier (`shell32!SHGetFolderPathW`).
    #[allow(non_snake_case)]
    pub fn SHGetFolderPathW(&self, csidl: u32, flags: u32) -> Result<String, i32> {
        let base = csidl & !CSIDL_FLAG_MASK;
        let d = &self.system_drive;
        let profile = self.profile_dir();
        match base {
            CSIDL_DESKTOP | CSIDL_DESKTOPDIRECTORY => {
                self.SHGetKnownFolderPath(&FOLDERID_Desktop, flags)
            }
            CSIDL_PERSONAL => self.SHGetKnownFolderPath(&FOLDERID_Documents, flags),
            CSIDL_MYPICTURES => self.SHGetKnownFolderPath(&FOLDERID_Pictures, flags),
            CSIDL_MYMUSIC => self.SHGetKnownFolderPath(&FOLDERID_Music, flags),
            CSIDL_MYVIDEO => self.SHGetKnownFolderPath(&FOLDERID_Videos, flags),
            CSIDL_PROGRAM_FILES => self.SHGetKnownFolderPath(&FOLDERID_ProgramFiles, flags),
            CSIDL_PROGRAM_FILESX86 => self.SHGetKnownFolderPath(&FOLDERID_ProgramFilesX86, flags),
            CSIDL_PROGRAM_FILES_COMMON => Ok(format!("{}\\Program Files\\Common Files", d)),
            CSIDL_WINDOWS => self.SHGetKnownFolderPath(&FOLDERID_Windows, flags),
            CSIDL_SYSTEM => self.SHGetKnownFolderPath(&FOLDERID_System, flags),
            CSIDL_SYSTEMX86 => self.SHGetKnownFolderPath(&FOLDERID_SystemX86, flags),
            CSIDL_APPDATA => self.SHGetKnownFolderPath(&FOLDERID_RoamingAppData, flags),
            CSIDL_LOCAL_APPDATA => self.SHGetKnownFolderPath(&FOLDERID_LocalAppData, flags),
            CSIDL_COMMON_APPDATA => self.SHGetKnownFolderPath(&FOLDERID_ProgramData, flags),
            CSIDL_STARTMENU => self.SHGetKnownFolderPath(&FOLDERID_StartMenu, flags),
            CSIDL_PROGRAMS => self.SHGetKnownFolderPath(&FOLDERID_Programs, flags),
            CSIDL_STARTUP => self.SHGetKnownFolderPath(&FOLDERID_Startup, flags),
            CSIDL_FONTS => self.SHGetKnownFolderPath(&FOLDERID_Fonts, flags),
            CSIDL_PROFILE => self.SHGetKnownFolderPath(&FOLDERID_Profile, flags),
            CSIDL_BITBUCKET => self.SHGetKnownFolderPath(&FOLDERID_RecycleBinFolder, flags),
            CSIDL_RECENT => Ok(format!(
                "{}\\AppData\\Roaming\\Microsoft\\Windows\\Recent",
                profile
            )),
            CSIDL_SENDTO => Ok(format!(
                "{}\\AppData\\Roaming\\Microsoft\\Windows\\SendTo",
                profile
            )),
            CSIDL_TEMPLATES => Ok(format!(
                "{}\\AppData\\Roaming\\Microsoft\\Windows\\Templates",
                profile
            )),
            CSIDL_COMMON_STARTMENU => Ok(format!("{}\\ProgramData\\Microsoft\\Windows\\Start Menu", d)),
            CSIDL_COMMON_PROGRAMS => Ok(format!(
                "{}\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs",
                d
            )),
            CSIDL_COMMON_STARTUP => Ok(format!(
                "{}\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Startup",
                d
            )),
            CSIDL_COMMON_DESKTOPDIRECTORY => Ok(format!("{}\\Users\\Public\\Desktop", d)),
            _ => Err(E_INVALIDARG),
        }
    }
}

// ---------------------------------------------------------------------------
// SHGetFileInfoW
// ---------------------------------------------------------------------------

pub const SHGFI_LARGEICON: u32 = 0x0000_0000;
pub const SHGFI_SMALLICON: u32 = 0x0000_0001;
pub const SHGFI_OPENICON: u32 = 0x0000_0002;
pub const SHGFI_SHELLICONSIZE: u32 = 0x0000_0004;
pub const SHGFI_PIDL: u32 = 0x0000_0008;
pub const SHGFI_USEFILEATTRIBUTES: u32 = 0x0000_0010;
pub const SHGFI_ICON: u32 = 0x0000_0100;
pub const SHGFI_DISPLAYNAME: u32 = 0x0000_0200;
pub const SHGFI_TYPENAME: u32 = 0x0000_0400;
pub const SHGFI_ATTRIBUTES: u32 = 0x0000_0800;
pub const SHGFI_ICONLOCATION: u32 = 0x0000_1000;
pub const SHGFI_SYSICONINDEX: u32 = 0x0000_4000;
pub const SHGFI_LINKOVERLAY: u32 = 0x0000_8000;

pub const FILE_ATTRIBUTE_READONLY: u32 = 0x0000_0001;
pub const FILE_ATTRIBUTE_HIDDEN: u32 = 0x0000_0002;
pub const FILE_ATTRIBUTE_SYSTEM: u32 = 0x0000_0004;
pub const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x0000_0010;
pub const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;

pub const SFGAO_CANCOPY: u32 = 0x0000_0001;
pub const SFGAO_CANMOVE: u32 = 0x0000_0002;
pub const SFGAO_CANRENAME: u32 = 0x0000_0010;
pub const SFGAO_CANDELETE: u32 = 0x0000_0020;
pub const SFGAO_HASPROPSHEET: u32 = 0x0000_0040;
pub const SFGAO_LINK: u32 = 0x0001_0000;
pub const SFGAO_READONLY: u32 = 0x0004_0000;
pub const SFGAO_HIDDEN: u32 = 0x0008_0000;
pub const SFGAO_FOLDER: u32 = 0x2000_0000;
pub const SFGAO_FILESYSTEM: u32 = 0x4000_0000;

/// Output structure for `SHGetFileInfoW` (`SHFILEINFOW`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ShFileInfoW {
    pub h_icon: u32,
    pub i_icon: i32,
    pub dw_attributes: u32,
    pub display_name: String,
    pub type_name: String,
    pub icon_size_px: u32,
}

fn deterministic_icon_index(is_dir: bool, ext: &str) -> i32 {
    if is_dir {
        return 3;
    }
    match ext {
        ".exe" => 2,
        ".txt" | ".log" | ".ini" => 70,
        ".png" | ".jpg" | ".jpeg" | ".bmp" | ".gif" => 72,
        ".zip" => 101,
        ".html" | ".htm" => 220,
        ".lnk" => 163,
        ".dll" => 67,
        ".bat" | ".cmd" => 68,
        _ => 1,
    }
}

/// Retrieves shell metadata, icon index, display name, type name, and attributes
/// for a file or folder (`shell32!SHGetFileInfoW`).
#[allow(non_snake_case)]
pub fn SHGetFileInfoW(
    path: &str,
    file_attributes: u32,
    flags: u32,
    assoc: &AssocRegistry,
) -> ShFileInfoW {
    let mut info = ShFileInfoW::default();
    let is_dir = (file_attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
    let ext = if is_dir {
        String::new()
    } else {
        PathFindExtensionW(path).to_ascii_lowercase()
    };

    if (flags & SHGFI_DISPLAYNAME) != 0 {
        let name = PathFindFileNameW(path);
        info.display_name = if name.is_empty() {
            path.to_string()
        } else {
            name.to_string()
        };
    }

    if (flags & SHGFI_TYPENAME) != 0 {
        if is_dir {
            info.type_name = "File folder".to_string();
        } else if let Some(friendly) =
            AssocQueryStringW(assoc, ASSOCF_NONE, AssocStr::FriendlyDocName, &ext, None)
        {
            info.type_name = friendly;
        } else if ext.len() > 1 {
            info.type_name = format!("{} File", ext[1..].to_ascii_uppercase());
        } else {
            info.type_name = "File".to_string();
        }
    }

    if (flags & (SHGFI_ICON | SHGFI_SYSICONINDEX)) != 0 {
        let idx = deterministic_icon_index(is_dir, &ext);
        info.i_icon = idx;
        let is_small = (flags & SHGFI_SMALLICON) != 0;
        info.icon_size_px = if is_small { 16 } else { 32 };
        if (flags & SHGFI_ICON) != 0 {
            let size_tag = if is_small { 0x0010_0000 } else { 0x0020_0000 };
            let overlay_tag = if (flags & SHGFI_LINKOVERLAY) != 0 || ext == ".lnk" {
                0x0001_0000
            } else {
                0
            };
            info.h_icon = size_tag | overlay_tag | (idx as u32 & 0xFFFF);
        }
    }

    if (flags & SHGFI_ATTRIBUTES) != 0 {
        let mut attrs = SFGAO_FILESYSTEM
            | SFGAO_CANCOPY
            | SFGAO_CANMOVE
            | SFGAO_CANRENAME
            | SFGAO_CANDELETE
            | SFGAO_HASPROPSHEET;
        if is_dir {
            attrs |= SFGAO_FOLDER;
        }
        if ext == ".lnk" {
            attrs |= SFGAO_LINK;
        }
        if (file_attributes & FILE_ATTRIBUTE_READONLY) != 0 {
            attrs |= SFGAO_READONLY;
        }
        if (file_attributes & FILE_ATTRIBUTE_HIDDEN) != 0 {
            attrs |= SFGAO_HIDDEN;
        }
        info.dw_attributes = attrs;
    }

    info
}

// ---------------------------------------------------------------------------
// SHChangeNotify / SHChangeNotifyRegister / SHChangeNotifyDeregister
// ---------------------------------------------------------------------------

pub const SHCNE_RENAMEITEM: u32 = 0x0000_0001;
pub const SHCNE_CREATE: u32 = 0x0000_0002;
pub const SHCNE_DELETE: u32 = 0x0000_0004;
pub const SHCNE_MKDIR: u32 = 0x0000_0008;
pub const SHCNE_RMDIR: u32 = 0x0000_0010;
pub const SHCNE_DRIVEREMOVED: u32 = 0x0000_0080;
pub const SHCNE_DRIVEADD: u32 = 0x0000_0100;
pub const SHCNE_ATTRIBUTES: u32 = 0x0000_0800;
pub const SHCNE_UPDATEDIR: u32 = 0x0000_1000;
pub const SHCNE_UPDATEITEM: u32 = 0x0000_2000;
pub const SHCNE_UPDATEIMAGE: u32 = 0x0000_8000;
pub const SHCNE_RENAMEFOLDER: u32 = 0x0002_0000;
pub const SHCNE_ASSOCCHANGED: u32 = 0x0800_0000;
pub const SHCNE_ALLEVENTS: u32 = 0x7FFF_FFFF;

pub const SHCNF_IDLIST: u32 = 0x0000;
pub const SHCNF_PATHW: u32 = 0x0005;
pub const SHCNF_FLUSH: u32 = 0x1000;
pub const SHCNF_FLUSHNOWAIT: u32 = 0x3000;

pub const SHCNRF_INTERRUPTLEVEL: u32 = 0x0001;
pub const SHCNRF_SHELLLEVEL: u32 = 0x0002;
pub const SHCNRF_RECURSIVEINTERRUPT: u32 = 0x1000;
pub const SHCNRF_NEWDELIVERY: u32 = 0x8000;

/// Scope filter entry passed to `SHChangeNotifyRegister` (`SHChangeNotifyEntry`).
#[derive(Debug, Clone)]
pub struct ShChangeNotifyEntry {
    pub pidl: Option<Pidl>,
    pub recursive: bool,
}

/// Delivered shell notification event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShChangeEvent {
    pub event_id: u32,
    pub flags: u32,
    pub item1: Option<Pidl>,
    pub item2: Option<Pidl>,
    pub path1: Option<String>,
    pub path2: Option<String>,
    pub sequence: u64,
}

#[derive(Debug, Clone)]
struct ShChangeRegistration {
    hwnd: u64,
    msg: u32,
    sources: u32,
    event_mask: u32,
    entries: Vec<ShChangeNotifyEntry>,
    inbox: VecDeque<ShChangeEvent>,
}

/// Live shell change notification bus (`SHChangeNotify*`).
#[derive(Debug, Default)]
pub struct ShellChangeNotifyBus {
    next_reg_id: u32,
    next_seq: u64,
    registrations: BTreeMap<u32, ShChangeRegistration>,
}

impl ShellChangeNotifyBus {
    pub fn new() -> Self {
        Self {
            next_reg_id: 1,
            next_seq: 1,
            registrations: BTreeMap::new(),
        }
    }

    /// Registers a window to receive shell change notifications (`shell32!SHChangeNotifyRegister`).
    #[allow(non_snake_case)]
    pub fn SHChangeNotifyRegister(
        &mut self,
        hwnd: u64,
        sources: u32,
        event_mask: u32,
        msg: u32,
        entries: Vec<ShChangeNotifyEntry>,
    ) -> u32 {
        let reg_id = self.next_reg_id;
        self.next_reg_id = self.next_reg_id.wrapping_add(1).max(1);
        self.registrations.insert(
            reg_id,
            ShChangeRegistration {
                hwnd,
                msg,
                sources,
                event_mask,
                entries,
                inbox: VecDeque::new(),
            },
        );
        reg_id
    }

    /// Unregisters a previous registration (`shell32!SHChangeNotifyDeregister`).
    #[allow(non_snake_case)]
    pub fn SHChangeNotifyDeregister(&mut self, reg_id: u32) -> bool {
        self.registrations.remove(&reg_id).is_some()
    }

    /// Broadcasts a shell change event by PIDL (`shell32!SHChangeNotify`).
    /// Returns the number of matching subscribers that received the event.
    #[allow(non_snake_case)]
    pub fn SHChangeNotify(
        &mut self,
        event_id: u32,
        flags: u32,
        item1: Option<&Pidl>,
        item2: Option<&Pidl>,
    ) -> usize {
        let seq = self.next_seq;
        self.next_seq += 1;

        let path1 = item1.and_then(SHGetPathFromIDListW);
        let path2 = item2.and_then(SHGetPathFromIDListW);

        let is_global = (event_id
            & (SHCNE_ASSOCCHANGED | SHCNE_DRIVEADD | SHCNE_DRIVEREMOVED | SHCNE_UPDATEIMAGE))
            != 0;

        let mut delivered = 0usize;
        for reg in self.registrations.values_mut() {
            if (reg.event_mask & event_id) == 0 {
                continue;
            }
            let matched = if is_global || reg.entries.is_empty() {
                true
            } else {
                reg.entries.iter().any(|entry| {
                    let Some(watch) = entry.pidl.as_ref() else {
                        return true;
                    };
                    if watch.is_empty() {
                        return true;
                    }
                    let matches_target = |t: Option<&Pidl>| -> bool {
                        match t {
                            Some(target) => {
                                ILIsEqual(watch, target)
                                    || ILIsParent(watch, target, !entry.recursive)
                            }
                            None => false,
                        }
                    };
                    matches_target(item1) || matches_target(item2)
                })
            };

            if matched {
                reg.inbox.push_back(ShChangeEvent {
                    event_id,
                    flags,
                    item1: item1.cloned(),
                    item2: item2.cloned(),
                    path1: path1.clone(),
                    path2: path2.clone(),
                    sequence: seq,
                });
                delivered += 1;
            }
        }
        delivered
    }

    /// Convenience wrapper for `SHChangeNotify` with `SHCNF_PATHW` paths.
    pub fn notify_paths(
        &mut self,
        event_id: u32,
        path1: Option<&str>,
        path2: Option<&str>,
    ) -> usize {
        let p1 = path1.and_then(ILCreateFromPathW);
        let p2 = path2.and_then(ILCreateFromPathW);
        self.SHChangeNotify(event_id, SHCNF_PATHW, p1.as_ref(), p2.as_ref())
    }

    /// Drains all queued events for a registration ID.
    pub fn drain_events(&mut self, reg_id: u32) -> Vec<ShChangeEvent> {
        match self.registrations.get_mut(&reg_id) {
            Some(reg) => reg.inbox.drain(..).collect(),
            None => Vec::new(),
        }
    }

    /// Returns metadata `(hwnd, msg, sources)` for an active registration.
    pub fn registration_info(&self, reg_id: u32) -> Option<(u64, u32, u32)> {
        self.registrations
            .get(&reg_id)
            .map(|r| (r.hwnd, r.msg, r.sources))
    }

    pub fn active_registration_count(&self) -> usize {
        self.registrations.len()
    }
}

// ---------------------------------------------------------------------------
// ShellExecuteExW & SHFileOperationW
// ---------------------------------------------------------------------------

pub const SE_ERR_FNF: u32 = 2;
pub const SE_ERR_NOASSOC: u32 = 31;

/// Input descriptor for `ShellExecuteExW` (`SHELLEXECUTEINFOW`).
#[derive(Debug, Clone, Default)]
pub struct ShellExecuteInfoW {
    pub verb: Option<String>,
    pub file: String,
    pub parameters: Option<String>,
    pub directory: Option<String>,
    pub show_cmd: i32,
    pub mask: u32,
}

/// Resolved launch plan returned by `ShellExecuteExW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellExecuteResult {
    pub verb_used: String,
    pub executable: String,
    pub arguments: String,
    pub resolved_command: String,
    pub elevated: bool,
    pub h_inst_app: u32,
    pub process_id: u32,
}

/// Resolves a shell verb and target into a concrete executable and command line
/// (`shell32!ShellExecuteExW`).
#[allow(non_snake_case)]
pub fn ShellExecuteExW(
    info: &ShellExecuteInfoW,
    assoc: &AssocRegistry,
    next_pid: &mut u32,
) -> Result<ShellExecuteResult, u32> {
    let target = info.file.trim();
    if target.is_empty() {
        return Err(SE_ERR_FNF);
    }

    let raw_verb = info
        .verb
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or("open")
        .to_ascii_lowercase();

    let elevated = raw_verb == "runas";
    let lookup_verb = if elevated { "open" } else { raw_verb.as_str() };
    let extra_params = info.parameters.as_deref().unwrap_or("").trim();

    let (executable, arguments, resolved_command) = match raw_verb.as_str() {
        "explore" => {
            let exe = "C:\\Windows\\explorer.exe".to_string();
            let args = format!("/e,\"{}\"", target);
            let cmd = format!("{} {}", exe, args);
            (exe, args, cmd)
        }
        "properties" => {
            let exe = "C:\\Windows\\System32\\rundll32.exe".to_string();
            let args = format!("shell32.dll,SHObjectProperties \"{}\"", target);
            let cmd = format!("{} {}", exe, args);
            (exe, args, cmd)
        }
        _ => {
            if target.starts_with("http://") || target.starts_with("https://") {
                let exe = AssocQueryStringW(
                    assoc,
                    ASSOCF_NONE,
                    AssocStr::Executable,
                    ".html",
                    Some("open"),
                )
                .unwrap_or_else(|| "C:\\Program Files\\Internet Explorer\\iexplore.exe".to_string());
                let args = format!("\"{}\"", target);
                let cmd = format!("\"{}\" {}", exe, args);
                (exe, args, cmd)
            } else {
                let ext = PathFindExtensionW(target).to_ascii_lowercase();
                if ext == ".exe" {
                    let exe = target.to_string();
                    let args = extra_params.to_string();
                    let cmd = if args.is_empty() {
                        format!("\"{}\"", exe)
                    } else {
                        format!("\"{}\" {}", exe, args)
                    };
                    (exe, args, cmd)
                } else if ext.is_empty() {
                    // Treat extensionless target as a directory / shell folder.
                    let exe = "C:\\Windows\\explorer.exe".to_string();
                    let args = format!("\"{}\"", target);
                    let cmd = format!("{} {}", exe, args);
                    (exe, args, cmd)
                } else {
                    let template = AssocQueryStringW(
                        assoc,
                        ASSOCF_NONE,
                        AssocStr::Command,
                        &ext,
                        Some(lookup_verb),
                    )
                    .ok_or(SE_ERR_NOASSOC)?;
                    let exe = AssocQueryStringW(
                        assoc,
                        ASSOCF_NONE,
                        AssocStr::Executable,
                        &ext,
                        Some(lookup_verb),
                    )
                    .unwrap_or_else(|| template.clone());
                    let resolved = template
                        .replace("%1", target)
                        .replace("%*", extra_params)
                        .trim()
                        .to_string();
                    let args = resolved
                        .strip_prefix(&format!("\"{}\"", exe))
                        .or_else(|| resolved.strip_prefix(&exe))
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    (exe, args, resolved)
                }
            }
        }
    };

    let pid = *next_pid;
    *next_pid = next_pid.wrapping_add(4).max(1000);

    Ok(ShellExecuteResult {
        verb_used: raw_verb,
        executable,
        arguments,
        resolved_command,
        elevated,
        h_inst_app: 42, // > 32 indicates success per Win32 ShellExecuteExW contract.
        process_id: pid,
    })
}

pub const FO_MOVE: u32 = 0x0001;
pub const FO_COPY: u32 = 0x0002;
pub const FO_DELETE: u32 = 0x0003;
pub const FO_RENAME: u32 = 0x0004;

pub const FOF_MULTIDESTFILES: u32 = 0x0001;
pub const FOF_SILENT: u32 = 0x0004;
pub const FOF_RENAMEONCOLLISION: u32 = 0x0008;
pub const FOF_NOCONFIRMATION: u32 = 0x0010;
pub const FOF_ALLOWUNDO: u32 = 0x0040;
pub const FOF_FILESONLY: u32 = 0x0080;
pub const FOF_NOCONFIRMMKDIR: u32 = 0x0200;

/// In-memory virtual filesystem entry used by `SHFileOperationW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VfsEntry {
    pub path: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub attributes: u32,
}

/// Input descriptor for `SHFileOperationW` (`SHFILEOPSTRUCTW`).
#[derive(Debug, Clone)]
pub struct ShFileOpStructW {
    pub func: u32,
    pub from: Vec<String>,
    pub to: Vec<String>,
    pub flags: u32,
}

/// Executed file operation result from `SHFileOperationW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShFileOpOutcome {
    pub return_code: u32,
    pub any_operations_aborted: bool,
    pub affected_paths: Vec<String>,
    pub notifications_sent: usize,
}

fn vfs_key(path: &str) -> String {
    PathCanonicalizeW(path).to_ascii_lowercase()
}

/// Performs copy, move, delete, or rename on the shell virtual filesystem and
/// broadcasts matching `SHChangeNotify` events (`shell32!SHFileOperationW`).
#[allow(non_snake_case)]
pub fn SHFileOperationW(
    op: &ShFileOpStructW,
    vfs: &mut BTreeMap<String, VfsEntry>,
    bus: &mut ShellChangeNotifyBus,
) -> ShFileOpOutcome {
    let mut affected = Vec::new();
    let mut notifications = 0usize;

    match op.func {
        FO_COPY => {
            for (idx, src_raw) in op.from.iter().enumerate() {
                let src = PathCanonicalizeW(src_raw);
                let Some(entry) = vfs.get(&vfs_key(&src)).cloned() else {
                    return ShFileOpOutcome {
                        return_code: 2, // ERROR_FILE_NOT_FOUND
                        any_operations_aborted: true,
                        affected_paths: affected,
                        notifications_sent: notifications,
                    };
                };
                let Some(dst_raw) = op.to.get(idx).or_else(|| op.to.first()) else {
                    return ShFileOpOutcome {
                        return_code: 87, // ERROR_INVALID_PARAMETER
                        any_operations_aborted: true,
                        affected_paths: affected,
                        notifications_sent: notifications,
                    };
                };
                let dst_canon = PathCanonicalizeW(dst_raw);
                let final_dst = if vfs
                    .get(&vfs_key(&dst_canon))
                    .is_some_and(|e| e.is_dir)
                {
                    PathCombineW(Some(&dst_canon), Some(PathFindFileNameW(&src)))
                        .unwrap_or(dst_canon)
                } else {
                    dst_canon
                };
                let mut copied = entry;
                copied.path = final_dst.clone();
                let is_dir = copied.is_dir;
                vfs.insert(vfs_key(&final_dst), copied);
                let ev = if is_dir { SHCNE_MKDIR } else { SHCNE_CREATE };
                notifications += bus.notify_paths(ev, Some(&final_dst), None);
                affected.push(final_dst);
            }
        }
        FO_MOVE | FO_RENAME => {
            for (idx, src_raw) in op.from.iter().enumerate() {
                let src = PathCanonicalizeW(src_raw);
                let Some(mut entry) = vfs.remove(&vfs_key(&src)) else {
                    return ShFileOpOutcome {
                        return_code: 2,
                        any_operations_aborted: true,
                        affected_paths: affected,
                        notifications_sent: notifications,
                    };
                };
                let Some(dst_raw) = op.to.get(idx).or_else(|| op.to.first()) else {
                    vfs.insert(vfs_key(&src), entry);
                    return ShFileOpOutcome {
                        return_code: 87,
                        any_operations_aborted: true,
                        affected_paths: affected,
                        notifications_sent: notifications,
                    };
                };
                let dst_canon = PathCanonicalizeW(dst_raw);
                let final_dst = if op.func == FO_MOVE
                    && vfs.get(&vfs_key(&dst_canon)).is_some_and(|e| e.is_dir)
                {
                    PathCombineW(Some(&dst_canon), Some(PathFindFileNameW(&src)))
                        .unwrap_or(dst_canon)
                } else {
                    dst_canon
                };
                let is_dir = entry.is_dir;
                entry.path = final_dst.clone();
                vfs.insert(vfs_key(&final_dst), entry);
                let ev = if is_dir {
                    SHCNE_RENAMEFOLDER
                } else {
                    SHCNE_RENAMEITEM
                };
                notifications += bus.notify_paths(ev, Some(&src), Some(&final_dst));
                affected.push(final_dst);
            }
        }
        FO_DELETE => {
            for src_raw in &op.from {
                let src = PathCanonicalizeW(src_raw);
                let Some(removed) = vfs.remove(&vfs_key(&src)) else {
                    return ShFileOpOutcome {
                        return_code: 2,
                        any_operations_aborted: true,
                        affected_paths: affected,
                        notifications_sent: notifications,
                    };
                };
                let ev = if removed.is_dir {
                    SHCNE_RMDIR
                } else {
                    SHCNE_DELETE
                };
                notifications += bus.notify_paths(ev, Some(&src), None);
                affected.push(src);
            }
        }
        _ => {
            return ShFileOpOutcome {
                return_code: 87,
                any_operations_aborted: true,
                affected_paths: affected,
                notifications_sent: notifications,
            };
        }
    }

    ShFileOpOutcome {
        return_code: 0,
        any_operations_aborted: false,
        affected_paths: affected,
        notifications_sent: notifications,
    }
}

// ---------------------------------------------------------------------------
// shcore.dll: DPI scaling & SHTaskPoolQueueTask / SHTaskPoolDrain
// ---------------------------------------------------------------------------

/// `PROCESS_DPI_AWARENESS` (`shcore.dll`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessDpiAwareness {
    Unaware = 0,
    SystemDpiAware = 1,
    PerMonitorDpiAware = 2,
}

/// `MONITOR_DPI_TYPE` (`shcore.dll`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MonitorDpiType {
    MdtEffectiveDpi = 0,
    MdtAngularDpi = 1,
    MdtRawDpi = 2,
}

pub const MDT_EFFECTIVE_DPI: MonitorDpiType = MonitorDpiType::MdtEffectiveDpi;
pub const MDT_ANGULAR_DPI: MonitorDpiType = MonitorDpiType::MdtAngularDpi;
pub const MDT_RAW_DPI: MonitorDpiType = MonitorDpiType::MdtRawDpi;

/// Per-monitor DPI and scale factor record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorDpiInfo {
    pub hmonitor: u64,
    pub is_primary: bool,
    pub effective_dpi_x: u32,
    pub effective_dpi_y: u32,
    pub angular_dpi_x: u32,
    pub angular_dpi_y: u32,
    pub raw_dpi_x: u32,
    pub raw_dpi_y: u32,
    pub scale_factor: u32,
}

/// `shcore.dll` DPI state for monitors and process awareness.
#[derive(Debug, Clone)]
pub struct ShCoreState {
    awareness: ProcessDpiAwareness,
    awareness_locked: bool,
    monitors: BTreeMap<u64, MonitorDpiInfo>,
}

impl Default for ShCoreState {
    fn default() -> Self {
        let mut monitors = BTreeMap::new();
        monitors.insert(
            1,
            MonitorDpiInfo {
                hmonitor: 1,
                is_primary: true,
                effective_dpi_x: 96,
                effective_dpi_y: 96,
                angular_dpi_x: 96,
                angular_dpi_y: 96,
                raw_dpi_x: 96,
                raw_dpi_y: 96,
                scale_factor: 100,
            },
        );
        Self {
            awareness: ProcessDpiAwareness::Unaware,
            awareness_locked: false,
            monitors,
        }
    }
}

impl ShCoreState {
    pub fn set_monitor(&mut self, info: MonitorDpiInfo) {
        self.monitors.insert(info.hmonitor, info);
    }

    pub fn awareness(&self) -> ProcessDpiAwareness {
        self.awareness
    }

    /// Sets process DPI awareness once per process (`shcore!SetProcessDpiAwareness`).
    /// Returns `S_OK` on the first call, or `E_ACCESSDENIED` if already set.
    #[allow(non_snake_case)]
    pub fn SetProcessDpiAwareness(&mut self, value: ProcessDpiAwareness) -> i32 {
        if self.awareness_locked {
            return E_ACCESSDENIED;
        }
        self.awareness = value;
        self.awareness_locked = true;
        S_OK
    }

    /// Queries the DPI of a monitor (`shcore!GetDpiForMonitor`).
    #[allow(non_snake_case)]
    pub fn GetDpiForMonitor(
        &self,
        hmonitor: u64,
        dpi_type: MonitorDpiType,
    ) -> Result<(u32, u32), i32> {
        let mon = self.monitors.get(&hmonitor).ok_or(E_INVALIDARG)?;
        match dpi_type {
            MonitorDpiType::MdtEffectiveDpi => match self.awareness {
                ProcessDpiAwareness::Unaware => Ok((96, 96)),
                ProcessDpiAwareness::SystemDpiAware => {
                    let primary = self
                        .monitors
                        .values()
                        .find(|m| m.is_primary)
                        .unwrap_or(mon);
                    Ok((primary.effective_dpi_x, primary.effective_dpi_y))
                }
                ProcessDpiAwareness::PerMonitorDpiAware => {
                    Ok((mon.effective_dpi_x, mon.effective_dpi_y))
                }
            },
            MonitorDpiType::MdtAngularDpi => Ok((mon.angular_dpi_x, mon.angular_dpi_y)),
            MonitorDpiType::MdtRawDpi => Ok((mon.raw_dpi_x, mon.raw_dpi_y)),
        }
    }

    /// Returns the `DEVICE_SCALE_FACTOR` percentage (100, 125, 150, 200, ...)
    /// for a monitor (`shcore!GetScaleFactorForMonitor`).
    #[allow(non_snake_case)]
    pub fn GetScaleFactorForMonitor(&self, hmonitor: u64) -> Result<u32, i32> {
        let mon = self.monitors.get(&hmonitor).ok_or(E_INVALIDARG)?;
        Ok(mon.scale_factor)
    }
}

/// Priority level for `SHTaskPoolQueueTask`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum TaskPoolPriority {
    Background = 0,
    Low = 1,
    Normal = 2,
    High = 3,
}

/// Queued item in `ShTaskPool`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskPoolItem {
    pub task_id: u64,
    pub priority: TaskPoolPriority,
    pub category: String,
    pub payload: String,
    pub dedup_key: Option<String>,
    pub sequence: u64,
}

/// Priority task pool implementing `shcore!SHTaskPoolQueueTask` (123 IDA xrefs in `explorer.exe`)
/// and `SHTaskPoolDrain`.
#[derive(Debug, Default)]
pub struct ShTaskPool {
    next_task_id: u64,
    next_seq: u64,
    completed_count: u64,
    queue: Vec<TaskPoolItem>,
}

impl ShTaskPool {
    pub fn new() -> Self {
        Self {
            next_task_id: 1,
            next_seq: 1,
            completed_count: 0,
            queue: Vec::new(),
        }
    }

    /// Enqueues a task into the shell task pool (`shcore!SHTaskPoolQueueTask`).
    ///
    /// When `dedup_key` matches an already queued task, updates its payload and
    /// upgrades its priority if higher instead of duplicating the work item.
    #[allow(non_snake_case)]
    pub fn SHTaskPoolQueueTask(
        &mut self,
        priority: TaskPoolPriority,
        category: &str,
        payload: &str,
        dedup_key: Option<&str>,
    ) -> u64 {
        if let Some(key) = dedup_key {
            if let Some(existing) = self
                .queue
                .iter_mut()
                .find(|t| t.dedup_key.as_deref() == Some(key))
            {
                if priority > existing.priority {
                    existing.priority = priority;
                }
                existing.payload = payload.to_string();
                return existing.task_id;
            }
        }
        let task_id = self.next_task_id;
        self.next_task_id += 1;
        let seq = self.next_seq;
        self.next_seq += 1;
        self.queue.push(TaskPoolItem {
            task_id,
            priority,
            category: category.to_string(),
            payload: payload.to_string(),
            dedup_key: dedup_key.map(str::to_string),
            sequence: seq,
        });
        task_id
    }

    /// Drains up to `max_items` (or all when `None`) in highest-priority-first,
    /// FIFO-within-priority order (`SHTaskPoolDrain`).
    #[allow(non_snake_case)]
    pub fn SHTaskPoolDrain(&mut self, max_items: Option<usize>) -> Vec<TaskPoolItem> {
        // Sort descending by priority, ascending by sequence for FIFO within each priority.
        self.queue.sort_by(|a, b| {
            b.priority
                .cmp(&a.priority)
                .then_with(|| a.sequence.cmp(&b.sequence))
        });
        let take = match max_items {
            Some(n) => n.min(self.queue.len()),
            None => self.queue.len(),
        };
        let drained: Vec<TaskPoolItem> = self.queue.drain(..take).collect();
        self.completed_count += drained.len() as u64;
        drained
    }

    pub fn pending_len(&self) -> usize {
        self.queue.len()
    }

    pub fn completed_count(&self) -> u64 {
        self.completed_count
    }
}
