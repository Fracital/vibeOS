//! NT 5.1 DEM (DOS Emulation Manager) file-handle table and file I/O.
//!
//! Models `base/mvdm/dos/dem/{demfile.c,demhndl.c,demdisp.c}` and the DOS
//! JFT (per-PDB Job File Table) -> SFT (System File Table) -> Win32 HANDLE
//! translation layer. Guarantees valid mappings for standard handles 0..=4,
//! inherited child handles, and DOS character devices (`CON`, `NUL`, `AUX`,
//! `PRN`, `COM1..COM4`, `LPT1..LPT3`, `CLOCK$`).

use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

/// Default per-PSP/PDB Job File Table size in MS-DOS / NTDOS.
pub const DEFAULT_JFT_SIZE: usize = 20;

/// Sentinel stored in an unused JFT slot (`0xFF` in MS-DOS PSP JFT).
pub const JFT_UNUSED: u8 = 0xFF;

/// Standard DOS file handle indices (`cmdsvc.h` + MS-DOS convention).
pub const DOS_HANDLE_STDIN: u16 = 0;
pub const DOS_HANDLE_STDOUT: u16 = 1;
pub const DOS_HANDLE_STDERR: u16 = 2;
pub const DOS_HANDLE_STDAUX: u16 = 3;
pub const DOS_HANDLE_STDPRN: u16 = 4;

/// DOS open access mode bits (low 3 bits of `AL` / `BL`).
pub const OPEN_ACCESS_MASK: u8 = 0x07;
pub const OPEN_ACCESS_READ_ONLY: u8 = 0x00;
pub const OPEN_ACCESS_WRITE_ONLY: u8 = 0x01;
pub const OPEN_ACCESS_READ_WRITE: u8 = 0x02;

/// DOS inheritance bit in open mode (`AL` bit 7: 1 = do not inherit).
pub const OPEN_NO_INHERIT: u8 = 0x80;

/// Seek origins (`demhndl.c`: Win32 `FILE_BEGIN/CURRENT/END` match DOS 0/1/2).
pub const FILE_BEGIN: u8 = 0;
pub const FILE_CURRENT: u8 = 1;
pub const FILE_END: u8 = 2;

/// DOS / Win32 error codes returned by DEM (`exterr.h` / `winerror.h`).
pub const ERROR_SUCCESS: u16 = 0;
pub const ERROR_INVALID_FUNCTION: u16 = 1;
pub const ERROR_FILE_NOT_FOUND: u16 = 2;
pub const ERROR_PATH_NOT_FOUND: u16 = 3;
pub const ERROR_TOO_MANY_OPEN_FILES: u16 = 4;
pub const ERROR_ACCESS_DENIED: u16 = 5;
pub const ERROR_INVALID_HANDLE: u16 = 6;
pub const ERROR_FILE_EXISTS: u16 = 80;

/// Win32 pseudo-handle sentinel for invalid handles (`INVALID_HANDLE_VALUE`).
pub const INVALID_WIN32_HANDLE: u32 = 0xFFFF_FFFF;

/// Base value for synthesized Win32 handles stored in SFT (`AX:BP` in DEM).
const FIRST_WIN32_HANDLE: u32 = 0x0000_0100;

/// Standard DOS character devices recognized by NTDOS/DEM.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DosDeviceKind {
    Con,
    Nul,
    Aux,
    Prn,
    Com(u8),
    Lpt(u8),
    Clock,
}

/// Kind of object backed by an SFT entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DemHandleKind {
    CharDevice(DosDeviceKind),
    RegularFile,
    NamedPipe,
}

/// System File Table (SFT) entry shared across duplicated or inherited handles.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SftEntry {
    pub sft_index: u8,
    pub win32_handle: u32,
    pub ref_count: u16,
    pub kind: DemHandleKind,
    pub access_mode: u8,
    pub inheritable: bool,
    pub file_pos: u32,
    pub path: String,
    pub closed: bool,
}

impl SftEntry {
    pub const fn can_read(&self) -> bool {
        let mode = self.access_mode & OPEN_ACCESS_MASK;
        mode == OPEN_ACCESS_READ_ONLY || mode == OPEN_ACCESS_READ_WRITE
    }

    pub const fn can_write(&self) -> bool {
        let mode = self.access_mode & OPEN_ACCESS_MASK;
        mode == OPEN_ACCESS_WRITE_ONLY || mode == OPEN_ACCESS_READ_WRITE
    }
}

/// Result returned by `dem_file_open`, `dem_file_create`, and `dem_file_create_new`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DemOpenResult {
    pub dos_handle: u16,
    pub win32_handle: u32,
    pub file_size: u32,
    pub is_pipe: bool,
    pub is_device: bool,
}

/// Canonicalizes a DOS path: replaces `/` with `\` and uppercases ASCII letters.
pub fn canonicalize_dos_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for ch in path.chars() {
        if ch == '/' {
            out.push('\\');
        } else {
            out.push(ch.to_ascii_uppercase());
        }
    }
    out
}

/// Checks if a path matches DOS named pipe syntax `\\<server>\PIPE\...`
/// (exact logic from `IsNamedPipeName` in `base/mvdm/dos/dem/demfile.c`).
pub fn is_named_pipe_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.len() < 9 {
        return false;
    }
    if !(bytes[0] == b'\\' || bytes[0] == b'/') || !(bytes[1] == b'\\' || bytes[1] == b'/') {
        return false;
    }
    let rest = &bytes[2..];
    let sep_pos = match rest.iter().position(|&b| b == b'\\' || b == b'/') {
        Some(pos) if pos > 0 => pos,
        _ => return false,
    };
    let after_server = &rest[sep_pos + 1..];
    if after_server.len() < 5 {
        return false;
    }
    let is_pipe = after_server[0].eq_ignore_ascii_case(&b'P')
        && after_server[1].eq_ignore_ascii_case(&b'I')
        && after_server[2].eq_ignore_ascii_case(&b'P')
        && after_server[3].eq_ignore_ascii_case(&b'E');
    is_pipe && (after_server[4] == b'\\' || after_server[4] == b'/')
}

/// Recognizes standard DOS character device names anywhere in a path
/// (for example `CON`, `con:`, `C:\TEMP\NUL`, `NUL.TXT`, `AUX`, `PRN`, `COM1`, `LPT1`).
pub fn parse_dos_device_name(path: &str) -> Option<DosDeviceKind> {
    let canon = canonicalize_dos_path(path);
    let trimmed = canon.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Strip directory prefix if present.
    let leaf = match trimmed.rsplit_once('\\') {
        Some((_, tail)) => tail,
        None => trimmed,
    };
    // Strip drive prefix if leaf is e.g. "C:CON" without slash.
    let leaf = if leaf.len() >= 2 && leaf.as_bytes()[1] == b':' {
        &leaf[2..]
    } else {
        leaf
    };
    // Strip optional trailing colon and optional extension (DOS ignores extensions on devices).
    let base = leaf.trim_end_matches(':');
    let stem = match base.split_once('.') {
        Some((s, _)) => s,
        None => base,
    };
    match stem {
        "CON" => Some(DosDeviceKind::Con),
        "NUL" => Some(DosDeviceKind::Nul),
        "AUX" => Some(DosDeviceKind::Aux),
        "PRN" => Some(DosDeviceKind::Prn),
        "COM1" => Some(DosDeviceKind::Com(1)),
        "COM2" => Some(DosDeviceKind::Com(2)),
        "COM3" => Some(DosDeviceKind::Com(3)),
        "COM4" => Some(DosDeviceKind::Com(4)),
        "LPT1" => Some(DosDeviceKind::Lpt(1)),
        "LPT2" => Some(DosDeviceKind::Lpt(2)),
        "LPT3" => Some(DosDeviceKind::Lpt(3)),
        "CLOCK$" => Some(DosDeviceKind::Clock),
        _ => None,
    }
}

/// NT 5.1 DEM file-handle manager with JFT, SFT, standard devices, and in-memory VFS.
#[derive(Debug, Clone)]
pub struct DemHandleManager {
    /// Per-PDB Job File Tables (`pdb -> Vec<sft_index>`).
    jfts: BTreeMap<u16, Vec<u8>>,
    /// Global System File Table (`max 254` active slots because `0xFF` is unused).
    sfts: Vec<Option<SftEntry>>,
    /// In-memory VFS backing store (`canonical path -> file bytes`).
    files: BTreeMap<String, Vec<u8>>,
    /// Console input queue for `CON` reads.
    console_input: Vec<u8>,
    /// Console output buffer for `CON` writes.
    console_output: Vec<u8>,
    /// Printer / AUX output capture buffers.
    prn_output: Vec<u8>,
    aux_output: Vec<u8>,
    next_win32_handle: u32,
}

impl Default for DemHandleManager {
    fn default() -> Self {
        Self::new(0x0100)
    }
}

impl DemHandleManager {
    /// Creates a new DEM handle manager and initializes `root_pdb` with
    /// standard DOS handles 0..=4 (`STDIN`, `STDOUT`, `STDERR`, `STDAUX`, `STDPRN`).
    pub fn new(root_pdb: u16) -> Self {
        let mut mgr = Self {
            jfts: BTreeMap::new(),
            sfts: Vec::new(),
            files: BTreeMap::new(),
            console_input: Vec::new(),
            console_output: Vec::new(),
            prn_output: Vec::new(),
            aux_output: Vec::new(),
            next_win32_handle: FIRST_WIN32_HANDLE,
        };
        mgr.init_root_pdb(root_pdb);
        mgr
    }

    fn alloc_win32_handle(&mut self) -> u32 {
        let h = self.next_win32_handle;
        self.next_win32_handle = self.next_win32_handle.wrapping_add(4);
        if self.next_win32_handle == 0 || self.next_win32_handle == INVALID_WIN32_HANDLE {
            self.next_win32_handle = FIRST_WIN32_HANDLE;
        }
        h
    }

    fn alloc_sft(
        &mut self,
        kind: DemHandleKind,
        access_mode: u8,
        inheritable: bool,
        path: String,
    ) -> Result<(u8, u32), u16> {
        let win32_handle = self.alloc_win32_handle();
        for (idx, slot) in self.sfts.iter_mut().enumerate() {
            if slot.is_none() && idx < JFT_UNUSED as usize {
                let sft_index = idx as u8;
                *slot = Some(SftEntry {
                    sft_index,
                    win32_handle,
                    ref_count: 1,
                    kind,
                    access_mode,
                    inheritable,
                    file_pos: 0,
                    path,
                    closed: false,
                });
                return Ok((sft_index, win32_handle));
            }
        }
        if self.sfts.len() >= JFT_UNUSED as usize {
            return Err(ERROR_TOO_MANY_OPEN_FILES);
        }
        let sft_index = self.sfts.len() as u8;
        self.sfts.push(Some(SftEntry {
            sft_index,
            win32_handle,
            ref_count: 1,
            kind,
            access_mode,
            inheritable,
            file_pos: 0,
            path,
            closed: false,
        }));
        Ok((sft_index, win32_handle))
    }

    /// Initializes a root PDB with standard handles 0..=4 pre-populated.
    pub fn init_root_pdb(&mut self, pdb: u16) {
        let mut jft = vec![JFT_UNUSED; DEFAULT_JFT_SIZE];

        let std_defs: [(usize, DosDeviceKind, u8, &str); 5] = [
            (
                DOS_HANDLE_STDIN as usize,
                DosDeviceKind::Con,
                OPEN_ACCESS_READ_ONLY,
                "CON",
            ),
            (
                DOS_HANDLE_STDOUT as usize,
                DosDeviceKind::Con,
                OPEN_ACCESS_WRITE_ONLY,
                "CON",
            ),
            (
                DOS_HANDLE_STDERR as usize,
                DosDeviceKind::Con,
                OPEN_ACCESS_WRITE_ONLY,
                "CON",
            ),
            (
                DOS_HANDLE_STDAUX as usize,
                DosDeviceKind::Aux,
                OPEN_ACCESS_READ_WRITE,
                "AUX",
            ),
            (
                DOS_HANDLE_STDPRN as usize,
                DosDeviceKind::Prn,
                OPEN_ACCESS_WRITE_ONLY,
                "PRN",
            ),
        ];

        for (slot, dev, mode, name) in std_defs {
            if let Ok((sft_idx, _)) = self.alloc_sft(
                DemHandleKind::CharDevice(dev),
                mode,
                true,
                String::from(name),
            ) {
                jft[slot] = sft_idx;
            }
        }

        self.jfts.insert(pdb, jft);
    }

    /// Spawns a child PDB inheriting all inheritable open handles from `parent_pdb`.
    pub fn spawn_child_pdb(&mut self, parent_pdb: u16, child_pdb: u16) -> Result<(), u16> {
        let parent_jft = self
            .jfts
            .get(&parent_pdb)
            .ok_or(ERROR_INVALID_HANDLE)?
            .clone();

        let mut child_jft = vec![JFT_UNUSED; DEFAULT_JFT_SIZE];
        let copy_len = parent_jft.len().min(child_jft.len());
        for i in 0..copy_len {
            let sft_idx = parent_jft[i];
            if sft_idx != JFT_UNUSED {
                if let Some(Some(sft)) = self.sfts.get_mut(sft_idx as usize) {
                    if !sft.closed && sft.inheritable {
                        sft.ref_count = sft.ref_count.saturating_add(1);
                        child_jft[i] = sft_idx;
                    }
                }
            }
        }
        self.jfts.insert(child_pdb, child_jft);
        Ok(())
    }

    /// Extends a PDB's JFT capacity (`SVC_DEMEXTHANDLE` / INT 21h AH=67h).
    pub fn extend_jft(&mut self, pdb: u16, new_count: usize) -> Result<(), u16> {
        let jft = self.jfts.get_mut(&pdb).ok_or(ERROR_INVALID_HANDLE)?;
        let clamped = new_count.clamp(DEFAULT_JFT_SIZE, 255);
        if clamped > jft.len() {
            jft.resize(clamped, JFT_UNUSED);
        }
        Ok(())
    }

    /// Terminates a PDB (`SVC_PDBTERMINATE`), closing all handles it holds.
    pub fn terminate_pdb(&mut self, pdb: u16) -> usize {
        let Some(jft) = self.jfts.remove(&pdb) else {
            return 0;
        };
        let mut closed_count = 0;
        for sft_idx in jft {
            if sft_idx != JFT_UNUSED {
                self.release_sft(sft_idx);
                closed_count += 1;
            }
        }
        closed_count
    }

    /// Seeds a regular file in the in-memory VFS.
    pub fn seed_file(&mut self, path: &str, data: &[u8]) {
        let canon = canonicalize_dos_path(path);
        self.files.insert(canon, data.to_vec());
    }

    /// Reads raw contents of a regular file from the in-memory VFS.
    pub fn read_vfs_file(&self, path: &str) -> Option<&[u8]> {
        let canon = canonicalize_dos_path(path);
        self.files.get(&canon).map(Vec::as_slice)
    }

    /// Queues bytes for `CON` reads.
    pub fn push_console_input(&mut self, data: &[u8]) {
        self.console_input.extend_from_slice(data);
    }

    /// Returns bytes written to `CON`.
    pub fn console_output(&self) -> &[u8] {
        &self.console_output
    }

    /// Returns bytes written to `PRN` / `LPT*`.
    pub fn prn_output(&self) -> &[u8] {
        &self.prn_output
    }

    /// Returns bytes written to `AUX` / `COM*`.
    pub fn aux_output(&self) -> &[u8] {
        &self.aux_output
    }

    /// Resolves a DOS handle in `pdb` to its SFT entry.
    pub fn lookup_dos_handle(&self, pdb: u16, dos_handle: u16) -> Result<&SftEntry, u16> {
        let jft = self.jfts.get(&pdb).ok_or(ERROR_INVALID_HANDLE)?;
        let &sft_idx = jft.get(dos_handle as usize).ok_or(ERROR_INVALID_HANDLE)?;
        if sft_idx == JFT_UNUSED {
            return Err(ERROR_INVALID_HANDLE);
        }
        let sft = self
            .sfts
            .get(sft_idx as usize)
            .and_then(|s| s.as_ref())
            .ok_or(ERROR_INVALID_HANDLE)?;
        if sft.closed {
            return Err(ERROR_INVALID_HANDLE);
        }
        Ok(sft)
    }

    /// Resolves a Win32 handle (`AX:BP`) to its SFT entry.
    pub fn lookup_win32_handle(&self, win32_handle: u32) -> Result<&SftEntry, u16> {
        if win32_handle == 0 || win32_handle == INVALID_WIN32_HANDLE {
            return Err(ERROR_INVALID_HANDLE);
        }
        self.sfts
            .iter()
            .flatten()
            .find(|s| !s.closed && s.win32_handle == win32_handle)
            .ok_or(ERROR_INVALID_HANDLE)
    }

    fn alloc_jft_slot(&mut self, pdb: u16) -> Result<u16, u16> {
        let jft = self.jfts.get(&pdb).ok_or(ERROR_INVALID_HANDLE)?;
        for (idx, &slot) in jft.iter().enumerate() {
            if slot == JFT_UNUSED {
                return Ok(idx as u16);
            }
        }
        Err(ERROR_TOO_MANY_OPEN_FILES)
    }

    fn release_sft(&mut self, sft_idx: u8) {
        if let Some(slot) = self.sfts.get_mut(sft_idx as usize) {
            let should_free = if let Some(sft) = slot.as_mut() {
                if sft.ref_count > 1 {
                    sft.ref_count -= 1;
                    false
                } else {
                    sft.ref_count = 0;
                    sft.closed = true;
                    true
                }
            } else {
                false
            };
            if should_free {
                *slot = None;
            }
        }
    }

    /// `demFileOpen` (`SVC_DEMOPEN` / INT 21h AH=3Dh).
    pub fn dem_file_open(
        &mut self,
        pdb: u16,
        path: &str,
        open_mode: u8,
    ) -> Result<DemOpenResult, u16> {
        let inheritable = (open_mode & OPEN_NO_INHERIT) == 0;
        let dos_handle = self.alloc_jft_slot(pdb)?;

        if let Some(dev) = parse_dos_device_name(path) {
            let canon = canonicalize_dos_path(path);
            let (sft_idx, win32_handle) = self.alloc_sft(
                DemHandleKind::CharDevice(dev),
                open_mode,
                inheritable,
                canon,
            )?;
            if let Some(jft) = self.jfts.get_mut(&pdb) {
                jft[dos_handle as usize] = sft_idx;
            }
            return Ok(DemOpenResult {
                dos_handle,
                win32_handle,
                file_size: 0,
                is_pipe: false,
                is_device: true,
            });
        }

        if is_named_pipe_name(path) {
            let canon = canonicalize_dos_path(path);
            let (sft_idx, win32_handle) =
                self.alloc_sft(DemHandleKind::NamedPipe, open_mode, inheritable, canon)?;
            if let Some(jft) = self.jfts.get_mut(&pdb) {
                jft[dos_handle as usize] = sft_idx;
            }
            return Ok(DemOpenResult {
                dos_handle,
                win32_handle,
                file_size: 0,
                is_pipe: true,
                is_device: false,
            });
        }

        let canon = canonicalize_dos_path(path);
        let file_size = self
            .files
            .get(&canon)
            .ok_or(ERROR_FILE_NOT_FOUND)?
            .len() as u32;
        let (sft_idx, win32_handle) =
            self.alloc_sft(DemHandleKind::RegularFile, open_mode, inheritable, canon)?;
        if let Some(jft) = self.jfts.get_mut(&pdb) {
            jft[dos_handle as usize] = sft_idx;
        }
        Ok(DemOpenResult {
            dos_handle,
            win32_handle,
            file_size,
            is_pipe: false,
            is_device: false,
        })
    }

    /// `demFileCreate` (`SVC_DEMCREATE` / INT 21h AH=3Ch): creates or truncates a file.
    pub fn dem_file_create(&mut self, pdb: u16, path: &str) -> Result<DemOpenResult, u16> {
        let dos_handle = self.alloc_jft_slot(pdb)?;
        if let Some(dev) = parse_dos_device_name(path) {
            let canon = canonicalize_dos_path(path);
            let (sft_idx, win32_handle) = self.alloc_sft(
                DemHandleKind::CharDevice(dev),
                OPEN_ACCESS_READ_WRITE,
                true,
                canon,
            )?;
            if let Some(jft) = self.jfts.get_mut(&pdb) {
                jft[dos_handle as usize] = sft_idx;
            }
            return Ok(DemOpenResult {
                dos_handle,
                win32_handle,
                file_size: 0,
                is_pipe: false,
                is_device: true,
            });
        }

        let canon = canonicalize_dos_path(path);
        self.files.insert(canon.clone(), Vec::new());
        let (sft_idx, win32_handle) = self.alloc_sft(
            DemHandleKind::RegularFile,
            OPEN_ACCESS_READ_WRITE,
            true,
            canon,
        )?;
        if let Some(jft) = self.jfts.get_mut(&pdb) {
            jft[dos_handle as usize] = sft_idx;
        }
        Ok(DemOpenResult {
            dos_handle,
            win32_handle,
            file_size: 0,
            is_pipe: false,
            is_device: false,
        })
    }

    /// `demFileCreateNew` (`SVC_DEMCREATENEW` / INT 21h AH=5Bh): fails with
    /// `ERROR_FILE_EXISTS` if the file already exists.
    pub fn dem_file_create_new(&mut self, pdb: u16, path: &str) -> Result<DemOpenResult, u16> {
        let canon = canonicalize_dos_path(path);
        if self.files.contains_key(&canon) {
            return Err(ERROR_FILE_EXISTS);
        }
        self.dem_file_create(pdb, path)
    }

    /// `demFileRead` (`SVC_DEMREAD` / INT 21h AH=3Fh).
    pub fn dem_file_read(
        &mut self,
        pdb: u16,
        dos_handle: u16,
        count: usize,
    ) -> Result<Vec<u8>, u16> {
        let sft_idx = {
            let jft = self.jfts.get(&pdb).ok_or(ERROR_INVALID_HANDLE)?;
            let &idx = jft.get(dos_handle as usize).ok_or(ERROR_INVALID_HANDLE)?;
            if idx == JFT_UNUSED {
                return Err(ERROR_INVALID_HANDLE);
            }
            idx
        };

        let (kind, can_read, pos, path) = {
            let sft = self
                .sfts
                .get(sft_idx as usize)
                .and_then(|s| s.as_ref())
                .ok_or(ERROR_INVALID_HANDLE)?;
            if sft.closed {
                return Err(ERROR_INVALID_HANDLE);
            }
            (sft.kind, sft.can_read(), sft.file_pos, sft.path.clone())
        };

        if !can_read {
            return Err(ERROR_ACCESS_DENIED);
        }

        match kind {
            DemHandleKind::CharDevice(DosDeviceKind::Nul) => Ok(Vec::new()),
            DemHandleKind::CharDevice(DosDeviceKind::Con) => {
                let n = count.min(self.console_input.len());
                let out: Vec<u8> = self.console_input.drain(..n).collect();
                Ok(out)
            }
            DemHandleKind::CharDevice(_) => Ok(Vec::new()),
            DemHandleKind::NamedPipe => Ok(Vec::new()),
            DemHandleKind::RegularFile => {
                let data = self.files.get(&path).ok_or(ERROR_INVALID_HANDLE)?;
                let start = (pos as usize).min(data.len());
                let end = start.saturating_add(count).min(data.len());
                let out = data[start..end].to_vec();
                if let Some(Some(sft)) = self.sfts.get_mut(sft_idx as usize) {
                    sft.file_pos = end as u32;
                }
                Ok(out)
            }
        }
    }

    /// `demFileWrite` (`SVC_DEMWRITE` / INT 21h AH=40h).
    ///
    /// Mirrors `demhndl.c`: writing 0 bytes to a regular file truncates or
    /// extends the file to the current file pointer (`SetEndOfFile`).
    pub fn dem_file_write(
        &mut self,
        pdb: u16,
        dos_handle: u16,
        data: &[u8],
    ) -> Result<usize, u16> {
        let sft_idx = {
            let jft = self.jfts.get(&pdb).ok_or(ERROR_INVALID_HANDLE)?;
            let &idx = jft.get(dos_handle as usize).ok_or(ERROR_INVALID_HANDLE)?;
            if idx == JFT_UNUSED {
                return Err(ERROR_INVALID_HANDLE);
            }
            idx
        };

        let (kind, can_write, pos, path) = {
            let sft = self
                .sfts
                .get(sft_idx as usize)
                .and_then(|s| s.as_ref())
                .ok_or(ERROR_INVALID_HANDLE)?;
            if sft.closed {
                return Err(ERROR_INVALID_HANDLE);
            }
            (sft.kind, sft.can_write(), sft.file_pos, sft.path.clone())
        };

        if !can_write {
            return Err(ERROR_ACCESS_DENIED);
        }

        match kind {
            DemHandleKind::CharDevice(DosDeviceKind::Nul) => Ok(data.len()),
            DemHandleKind::CharDevice(DosDeviceKind::Con) => {
                self.console_output.extend_from_slice(data);
                Ok(data.len())
            }
            DemHandleKind::CharDevice(DosDeviceKind::Prn | DosDeviceKind::Lpt(_)) => {
                self.prn_output.extend_from_slice(data);
                Ok(data.len())
            }
            DemHandleKind::CharDevice(DosDeviceKind::Aux | DosDeviceKind::Com(_)) => {
                self.aux_output.extend_from_slice(data);
                Ok(data.len())
            }
            DemHandleKind::CharDevice(DosDeviceKind::Clock) => Ok(data.len()),
            DemHandleKind::NamedPipe => Ok(data.len()),
            DemHandleKind::RegularFile => {
                let file_buf = self.files.get_mut(&path).ok_or(ERROR_INVALID_HANDLE)?;
                let pos_usize = pos as usize;
                if data.is_empty() {
                    // DOS CX=0 truncates or zero-extends to current file pointer.
                    file_buf.resize(pos_usize, 0);
                    return Ok(0);
                }
                let end = pos_usize.saturating_add(data.len());
                if end > file_buf.len() {
                    file_buf.resize(end, 0);
                }
                file_buf[pos_usize..end].copy_from_slice(data);
                if let Some(Some(sft)) = self.sfts.get_mut(sft_idx as usize) {
                    sft.file_pos = end as u32;
                }
                Ok(data.len())
            }
        }
    }

    /// `demFileSeek` (`SVC_DEMCHGFILEPTR` / INT 21h AH=42h).
    pub fn dem_file_seek(
        &mut self,
        pdb: u16,
        dos_handle: u16,
        offset: i32,
        method: u8,
    ) -> Result<u32, u16> {
        let sft_idx = {
            let jft = self.jfts.get(&pdb).ok_or(ERROR_INVALID_HANDLE)?;
            let &idx = jft.get(dos_handle as usize).ok_or(ERROR_INVALID_HANDLE)?;
            if idx == JFT_UNUSED {
                return Err(ERROR_INVALID_HANDLE);
            }
            idx
        };

        let (kind, current_pos, path) = {
            let sft = self
                .sfts
                .get(sft_idx as usize)
                .and_then(|s| s.as_ref())
                .ok_or(ERROR_INVALID_HANDLE)?;
            if sft.closed {
                return Err(ERROR_INVALID_HANDLE);
            }
            (sft.kind, sft.file_pos, sft.path.clone())
        };

        // Character devices always report position 0 on seek in DOS/DEM.
        if matches!(kind, DemHandleKind::CharDevice(_)) {
            return match method {
                FILE_BEGIN | FILE_CURRENT | FILE_END => Ok(0),
                _ => Err(ERROR_INVALID_FUNCTION),
            };
        }

        let file_len = self.files.get(&path).map(|v| v.len() as i64).unwrap_or(0);
        let base: i64 = match method {
            FILE_BEGIN => 0,
            FILE_CURRENT => i64::from(current_pos),
            FILE_END => file_len,
            _ => return Err(ERROR_INVALID_FUNCTION),
        };
        let target = base + i64::from(offset);
        if target < 0 || target > i64::from(u32::MAX) {
            return Err(ERROR_INVALID_FUNCTION);
        }
        let new_pos = target as u32;
        if let Some(Some(sft)) = self.sfts.get_mut(sft_idx as usize) {
            sft.file_pos = new_pos;
        }
        Ok(new_pos)
    }

    /// `demFileClose` (`SVC_DEMCLOSE` / INT 21h AH=3Eh).
    ///
    /// If `pre_close_seek` is `Some(pos)`, seeks to `pos` before closing
    /// (matching `demClose` in `demhndl.c` when `CX:DX != 0xFFFF_FFFF`).
    pub fn dem_file_close(
        &mut self,
        pdb: u16,
        dos_handle: u16,
        pre_close_seek: Option<u32>,
    ) -> Result<(), u16> {
        let sft_idx = {
            let jft = self.jfts.get(&pdb).ok_or(ERROR_INVALID_HANDLE)?;
            let &idx = jft.get(dos_handle as usize).ok_or(ERROR_INVALID_HANDLE)?;
            if idx == JFT_UNUSED {
                return Err(ERROR_INVALID_HANDLE);
            }
            idx
        };

        if let Some(pos) = pre_close_seek {
            if let Some(Some(sft)) = self.sfts.get_mut(sft_idx as usize) {
                if matches!(sft.kind, DemHandleKind::RegularFile) {
                    sft.file_pos = pos;
                }
            }
        }

        if let Some(jft) = self.jfts.get_mut(&pdb) {
            jft[dos_handle as usize] = JFT_UNUSED;
        }
        self.release_sft(sft_idx);
        Ok(())
    }

    /// `demDup` (INT 21h AH=45h): duplicates `src_handle` to the lowest free JFT slot.
    pub fn dem_dup(&mut self, pdb: u16, src_handle: u16) -> Result<u16, u16> {
        let sft_idx = self.lookup_dos_handle(pdb, src_handle)?.sft_index;
        let new_handle = self.alloc_jft_slot(pdb)?;
        if let Some(Some(sft)) = self.sfts.get_mut(sft_idx as usize) {
            sft.ref_count = sft.ref_count.saturating_add(1);
        }
        if let Some(jft) = self.jfts.get_mut(&pdb) {
            jft[new_handle as usize] = sft_idx;
        }
        Ok(new_handle)
    }

    /// `demDup2` / Force Dup (INT 21h AH=46h): redirects `dst_handle` to `src_handle`'s SFT.
    /// If `dst_handle` was open, it is closed first.
    pub fn dem_dup2(&mut self, pdb: u16, src_handle: u16, dst_handle: u16) -> Result<(), u16> {
        let src_sft = self.lookup_dos_handle(pdb, src_handle)?.sft_index;
        let dst_len = self.jfts.get(&pdb).ok_or(ERROR_INVALID_HANDLE)?.len();
        if dst_handle as usize >= dst_len {
            return Err(ERROR_INVALID_HANDLE);
        }
        if src_handle == dst_handle {
            return Ok(());
        }
        let existing_dst_sft = self.jfts.get(&pdb).map(|j| j[dst_handle as usize]);
        if let Some(old_sft) = existing_dst_sft {
            if old_sft != JFT_UNUSED {
                self.release_sft(old_sft);
            }
        }
        if let Some(Some(sft)) = self.sfts.get_mut(src_sft as usize) {
            sft.ref_count = sft.ref_count.saturating_add(1);
        }
        if let Some(jft) = self.jfts.get_mut(&pdb) {
            jft[dst_handle as usize] = src_sft;
        }
        Ok(())
    }
}
