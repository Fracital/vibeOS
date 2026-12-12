//! Win16 subsystem: 16-bit Global/Local selector heap, 16:16 far pointer <-> linear
//! address translation, Windows 3.1 `.GRP` (`PMCC`) Program Manager binary parser,
//! and `WIN.INI`/`SYSTEM.INI` section store.

use std::collections::BTreeMap;

use super::RuntimeError;

pub const GMEM_FIXED: u16 = 0x0000;
pub const GMEM_MOVEABLE: u16 = 0x0002;
pub const GMEM_ZEROINIT: u16 = 0x0040;
pub const GHND: u16 = GMEM_MOVEABLE | GMEM_ZEROINIT;
pub const GPTR: u16 = GMEM_FIXED | GMEM_ZEROINIT;

pub const LMEM_FIXED: u16 = 0x0000;
pub const LMEM_MOVEABLE: u16 = 0x0002;
pub const LMEM_ZEROINIT: u16 = 0x0040;
pub const LHND: u16 = LMEM_MOVEABLE | LMEM_ZEROINIT;
pub const LPTR: u16 = LMEM_FIXED | LMEM_ZEROINIT;

pub const GRP_MAGIC: [u8; 4] = *b"PMCC";
const PMTAG_ID_APPLICATIONDIR: u16 = 0x8101;
const PMTAG_ID_HOTKEY: u16 = 0x8102;
const PMTAG_ID_MINIMIZE: u16 = 0x8103;
const PMTAG_ID_LAST: u16 = 0xFFFF;

/// 16:16 far pointer (`seg:off`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct FarPtr16 {
    pub seg: u16,
    pub off: u16,
}

impl FarPtr16 {
    pub const NULL: Self = Self { seg: 0, off: 0 };

    pub const fn new(seg: u16, off: u16) -> Self {
        Self { seg, off }
    }

    pub const fn from_u32(raw: u32) -> Self {
        Self {
            seg: (raw >> 16) as u16,
            off: (raw & 0xFFFF) as u16,
        }
    }

    pub const fn to_u32(self) -> u32 {
        ((self.seg as u32) << 16) | (self.off as u32)
    }

    pub const fn is_null(self) -> bool {
        self.seg == 0 && self.off == 0
    }
}

#[derive(Debug, Clone)]
pub struct SelectorEntry {
    pub selector: u16,
    pub base: u32,
    pub limit: u32,
    pub flags: u16,
    pub lock_count: u32,
    pub freed: bool,
}

#[derive(Debug, Clone)]
struct LocalBlock {
    offset: u16,
    size: u16,
    flags: u16,
    lock_count: u32,
    freed: bool,
}

#[derive(Debug, Clone)]
struct LocalHeap {
    next_offset: u16,
    end_offset: u16,
    blocks: BTreeMap<u16, LocalBlock>,
}

impl LocalHeap {
    fn new(start: u16, size: u16) -> Self {
        Self {
            next_offset: start,
            end_offset: start.saturating_add(size),
            blocks: BTreeMap::new(),
        }
    }
}

/// Parsed item from a Windows 3.1 Program Manager `.GRP` file.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct GroupItem {
    pub title: String,
    pub command: String,
    pub workdir: String,
    pub icon_path: String,
    pub icon_index: u16,
    pub x: i16,
    pub y: i16,
    pub hotkey: u16,
    pub minimize: bool,
}

/// Parsed Windows 3.1 Program Manager `.GRP` (`PMCC`) file.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct GroupFile {
    pub title: String,
    pub cmd_show: u16,
    pub rect: [i16; 4],
    pub items: Vec<GroupItem>,
}

fn read_u16_le(data: &[u8], off: usize) -> Result<u16, RuntimeError> {
    if off + 2 > data.len() {
        return Err(RuntimeError::CorruptData("unexpected EOF reading u16"));
    }
    Ok(u16::from_le_bytes([data[off], data[off + 1]]))
}

fn read_i16_le(data: &[u8], off: usize) -> Result<i16, RuntimeError> {
    Ok(read_u16_le(data, off)? as i16)
}

fn read_cstr(data: &[u8], off: usize) -> String {
    if off == 0 || off >= data.len() {
        return String::new();
    }
    let mut end = off;
    while end < data.len() && data[end] != 0 {
        end += 1;
    }
    String::from_utf8_lossy(&data[off..end]).into_owned()
}

/// Parses a Windows 3.1 Program Manager `.GRP` binary (magic `PMCC`) including
/// the optional `TAGDATA` extension section (`workdir`, `hotkey`, `minimize`).
pub fn parse_grp(data: &[u8]) -> Result<GroupFile, RuntimeError> {
    if data.len() < 34 {
        return Err(RuntimeError::CorruptData("GRP file shorter than 34-byte header"));
    }
    if data[0..4] != GRP_MAGIC {
        return Err(RuntimeError::CorruptData("invalid GRP magic (expected PMCC)"));
    }
    let cb_group = read_u16_le(data, 0x06)? as usize;
    let cmd_show = read_u16_le(data, 0x08)?;
    let rect = [
        read_i16_le(data, 0x0A)?,
        read_i16_le(data, 0x0C)?,
        read_i16_le(data, 0x0E)?,
        read_i16_le(data, 0x10)?,
    ];
    let p_name = read_u16_le(data, 0x16)? as usize;
    let c_items = read_u16_le(data, 0x20)? as usize;

    let title = read_cstr(data, p_name);
    let mut items = Vec::new();
    let mut slot_to_item: BTreeMap<u16, usize> = BTreeMap::new();

    for slot in 0..c_items {
        let entry_ptr_off = 0x22 + slot * 2;
        if entry_ptr_off + 2 > data.len() {
            break;
        }
        let item_off = read_u16_le(data, entry_ptr_off)? as usize;
        if item_off == 0 || item_off + 24 > data.len() {
            continue;
        }
        let x = read_i16_le(data, item_off)?;
        let y = read_i16_le(data, item_off + 2)?;
        let icon_index = read_u16_le(data, item_off + 4)?;
        let p_item_name = read_u16_le(data, item_off + 0x12)? as usize;
        let p_command = read_u16_le(data, item_off + 0x14)? as usize;
        let p_icon_path = read_u16_le(data, item_off + 0x16)? as usize;

        let idx = items.len();
        items.push(GroupItem {
            title: read_cstr(data, p_item_name),
            command: read_cstr(data, p_command),
            workdir: String::new(),
            icon_path: read_cstr(data, p_icon_path),
            icon_index,
            x,
            y,
            hotkey: 0,
            minimize: false,
        });
        slot_to_item.insert(slot as u16, idx);
    }

    // Parse optional Windows 3.1 TAGDATA records starting at cbGroup.
    if cb_group >= 34 && cb_group + 6 <= data.len() {
        let mut pos = cb_group;
        while pos + 6 <= data.len() {
            let tag_id = read_u16_le(data, pos)?;
            let tag_item = read_u16_le(data, pos + 2)?;
            let tag_cb = read_u16_le(data, pos + 4)? as usize;
            if tag_id == PMTAG_ID_LAST || tag_cb < 6 || pos + tag_cb > data.len() {
                break;
            }
            let payload = &data[pos + 6..pos + tag_cb];
            if let Some(&item_idx) = slot_to_item.get(&tag_item) {
                match tag_id {
                    PMTAG_ID_APPLICATIONDIR => {
                        let end = payload.iter().position(|&b| b == 0).unwrap_or(payload.len());
                        items[item_idx].workdir =
                            String::from_utf8_lossy(&payload[..end]).into_owned();
                    }
                    PMTAG_ID_HOTKEY if payload.len() >= 2 => {
                        items[item_idx].hotkey = u16::from_le_bytes([payload[0], payload[1]]);
                    }
                    PMTAG_ID_MINIMIZE => {
                        items[item_idx].minimize = true;
                    }
                    _ => {}
                }
            }
            pos += tag_cb;
        }
    }

    Ok(GroupFile {
        title,
        cmd_show,
        rect,
        items,
    })
}

/// Case-insensitive `WIN.INI` / `SYSTEM.INI` section store.
#[derive(Debug, Clone, Default)]
pub struct IniStore {
    /// file_lower -> (section_lower -> (key_lower -> (original_key, value)))
    files: BTreeMap<String, BTreeMap<String, BTreeMap<String, (String, String)>>>,
}

impl IniStore {
    pub fn new() -> Self {
        Self::default()
    }

    fn norm(s: &str) -> String {
        s.trim().to_ascii_lowercase()
    }

    pub fn parse_ini(&mut self, file: &str, text: &str) {
        let mut current_section = String::new();
        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') && line.len() >= 2 {
                current_section = line[1..line.len() - 1].trim().to_string();
                continue;
            }
            if let Some((k, v)) = line.split_once('=')
                && !current_section.is_empty()
            {
                self.write_profile_string(file, &current_section, k.trim(), Some(v.trim()));
            }
        }
    }

    pub fn write_profile_string(
        &mut self,
        file: &str,
        section: &str,
        key: &str,
        value: Option<&str>,
    ) {
        let f_key = Self::norm(file);
        let s_key = Self::norm(section);
        let k_key = Self::norm(key);
        match value {
            Some(val) => {
                self.files
                    .entry(f_key)
                    .or_default()
                    .entry(s_key)
                    .or_default()
                    .insert(k_key, (key.trim().to_string(), val.to_string()));
            }
            None => {
                if let Some(sections) = self.files.get_mut(&f_key)
                    && let Some(entries) = sections.get_mut(&s_key)
                {
                    entries.remove(&k_key);
                }
            }
        }
    }

    pub fn get_profile_string(
        &self,
        file: &str,
        section: &str,
        key: &str,
        default: &str,
    ) -> String {
        let f_key = Self::norm(file);
        let s_key = Self::norm(section);
        let k_key = Self::norm(key);
        self.files
            .get(&f_key)
            .and_then(|secs| secs.get(&s_key))
            .and_then(|entries| entries.get(&k_key))
            .map(|(_, v)| v.clone())
            .unwrap_or_else(|| default.to_string())
    }

    pub fn get_profile_int(&self, file: &str, section: &str, key: &str, default: i32) -> i32 {
        let val = self.get_profile_string(file, section, key, "");
        val.trim().parse::<i32>().unwrap_or(default)
    }

    pub fn get_section_keys(&self, file: &str, section: &str) -> Vec<(String, String)> {
        let f_key = Self::norm(file);
        let s_key = Self::norm(section);
        self.files
            .get(&f_key)
            .and_then(|secs| secs.get(&s_key))
            .map(|entries| entries.values().cloned().collect())
            .unwrap_or_default()
    }

    pub fn get_section_names(&self, file: &str) -> Vec<String> {
        let f_key = Self::norm(file);
        self.files
            .get(&f_key)
            .map(|secs| secs.keys().cloned().collect())
            .unwrap_or_default()
    }
}

#[derive(Debug, Clone)]
pub struct Win16Subsystem {
    linear_mem: Vec<u8>,
    next_linear_alloc: u32,
    next_ldt_index: u16,
    selectors: BTreeMap<u16, SelectorEntry>,
    local_heaps: BTreeMap<u16, LocalHeap>,
    pub ini: IniStore,
}

impl Default for Win16Subsystem {
    fn default() -> Self {
        Self::new(1024 * 1024)
    }
}

impl Win16Subsystem {
    pub fn new(linear_mem_size: usize) -> Self {
        let mut ini = IniStore::new();
        ini.parse_ini(
            "WIN.INI",
            "[windows]\nload=\nrun=\nBeep=yes\nSpooler=yes\n[Desktop]\nWallpaper=(None)\nTileWallpaper=0\n",
        );
        ini.parse_ini(
            "SYSTEM.INI",
            "[boot]\nshell=progman.exe\nsystem.drv=system.drv\n[386Enh]\n32BitDiskAccess=ON\n",
        );
        Self {
            linear_mem: vec![0u8; linear_mem_size.max(0x4_0000)],
            next_linear_alloc: 0x0002_0000,
            next_ldt_index: 2,
            selectors: BTreeMap::new(),
            local_heaps: BTreeMap::new(),
            ini,
        }
    }

    fn alloc_selector(&mut self) -> Option<u16> {
        if self.next_ldt_index >= 2048 {
            return None;
        }
        // LDT selector: index << 3 | TI(4) | RPL(3)
        let sel = (self.next_ldt_index << 3) | 0x07;
        self.next_ldt_index += 1;
        Some(sel)
    }

    pub fn global_alloc(&mut self, flags: u16, size: u32) -> Option<u16> {
        let alloc_size = size.max(16);
        let aligned = (alloc_size + 15) & !15;
        let base = self.next_linear_alloc;
        let end = base.checked_add(aligned)?;
        if (end as usize) > self.linear_mem.len() {
            return None;
        }
        let sel = self.alloc_selector()?;
        if (flags & GMEM_ZEROINIT) != 0 {
            self.linear_mem[base as usize..end as usize].fill(0);
        }
        self.next_linear_alloc = end;
        self.selectors.insert(
            sel,
            SelectorEntry {
                selector: sel,
                base,
                limit: alloc_size.saturating_sub(1),
                flags,
                lock_count: 0,
                freed: false,
            },
        );
        Some(sel)
    }

    pub fn global_lock(&mut self, handle: u16) -> Option<FarPtr16> {
        let entry = self.selectors.get_mut(&handle)?;
        if entry.freed {
            return None;
        }
        entry.lock_count = entry.lock_count.saturating_add(1);
        Some(FarPtr16::new(handle, 0))
    }

    /// Decrements the lock count. Returns `true` if still locked, `false` if unlocked to 0.
    pub fn global_unlock(&mut self, handle: u16) -> bool {
        let Some(entry) = self.selectors.get_mut(&handle) else {
            return false;
        };
        if entry.freed {
            return false;
        }
        entry.lock_count = entry.lock_count.saturating_sub(1);
        entry.lock_count > 0
    }

    pub fn global_free(&mut self, handle: u16) -> Result<(), RuntimeError> {
        let entry = self
            .selectors
            .get_mut(&handle)
            .ok_or(RuntimeError::NotFound)?;
        if entry.freed {
            return Err(RuntimeError::InvalidState);
        }
        entry.freed = true;
        entry.lock_count = 0;
        self.local_heaps.remove(&handle);
        Ok(())
    }

    pub fn global_size(&self, handle: u16) -> u32 {
        self.selectors
            .get(&handle)
            .filter(|e| !e.freed)
            .map(|e| e.limit + 1)
            .unwrap_or(0)
    }

    pub fn local_init(&mut self, ds_selector: u16, start: u16, size: u16) -> Result<(), RuntimeError> {
        let entry = self
            .selectors
            .get(&ds_selector)
            .filter(|e| !e.freed)
            .ok_or(RuntimeError::NotFound)?;
        let end = (start as u32) + (size as u32);
        if end > entry.limit + 1 {
            return Err(RuntimeError::InvalidParam);
        }
        self.local_heaps
            .insert(ds_selector, LocalHeap::new(start, size));
        Ok(())
    }

    pub fn local_alloc(&mut self, ds_selector: u16, flags: u16, size: u16) -> Option<u16> {
        let entry = self.selectors.get(&ds_selector).filter(|e| !e.freed)?;
        let base = entry.base;
        let limit = entry.limit;
        let heap = self.local_heaps.entry(ds_selector).or_insert_with(|| {
            let max_local = (limit + 1).min(0xFFFF) as u16;
            LocalHeap::new(0x0010, max_local.saturating_sub(0x0010))
        });

        let alloc_size = size.max(2);
        let aligned = (alloc_size + 1) & !1;
        let offset = heap.next_offset;
        let end = offset.checked_add(aligned)?;
        if end > heap.end_offset {
            return None;
        }
        heap.next_offset = end;
        heap.blocks.insert(
            offset,
            LocalBlock {
                offset,
                size: alloc_size,
                flags,
                lock_count: 0,
                freed: false,
            },
        );
        if (flags & LMEM_ZEROINIT) != 0 {
            let lin_start = (base + offset as u32) as usize;
            let lin_end = lin_start + alloc_size as usize;
            if lin_end <= self.linear_mem.len() {
                self.linear_mem[lin_start..lin_end].fill(0);
            }
        }
        Some(offset)
    }

    pub fn local_lock(&mut self, ds_selector: u16, handle: u16) -> Option<u16> {
        let heap = self.local_heaps.get_mut(&ds_selector)?;
        let block = heap.blocks.get_mut(&handle)?;
        if block.freed {
            return None;
        }
        block.lock_count = block.lock_count.saturating_add(1);
        Some(block.offset)
    }

    pub fn local_free(&mut self, ds_selector: u16, handle: u16) -> Result<(), RuntimeError> {
        let heap = self
            .local_heaps
            .get_mut(&ds_selector)
            .ok_or(RuntimeError::NotFound)?;
        let block = heap.blocks.get_mut(&handle).ok_or(RuntimeError::NotFound)?;
        if block.freed {
            return Err(RuntimeError::InvalidState);
        }
        block.freed = true;
        block.lock_count = 0;
        Ok(())
    }

    pub fn local_size(&self, ds_selector: u16, handle: u16) -> u16 {
        self.local_heaps
            .get(&ds_selector)
            .and_then(|h| h.blocks.get(&handle))
            .filter(|b| !b.freed)
            .map(|b| b.size)
            .unwrap_or(0)
    }

    pub fn local_flags(&self, ds_selector: u16, handle: u16) -> u16 {
        self.local_heaps
            .get(&ds_selector)
            .and_then(|h| h.blocks.get(&handle))
            .filter(|b| !b.freed)
            .map(|b| b.flags)
            .unwrap_or(0)
    }

    pub fn far_to_linear(&self, ptr: FarPtr16) -> Option<u32> {
        let entry = self.selectors.get(&ptr.seg)?;
        if entry.freed || (ptr.off as u32) > entry.limit {
            return None;
        }
        entry.base.checked_add(ptr.off as u32)
    }

    pub fn linear_to_far(&self, linear: u32) -> Option<FarPtr16> {
        for entry in self.selectors.values() {
            if entry.freed {
                continue;
            }
            if linear >= entry.base && linear <= entry.base.saturating_add(entry.limit) {
                let off = linear - entry.base;
                if off <= 0xFFFF {
                    return Some(FarPtr16::new(entry.selector, off as u16));
                }
            }
        }
        None
    }

    pub fn write_far_bytes(&mut self, ptr: FarPtr16, bytes: &[u8]) -> Result<(), RuntimeError> {
        let lin = self.far_to_linear(ptr).ok_or(RuntimeError::InvalidParam)? as usize;
        let entry = &self.selectors[&ptr.seg];
        if (ptr.off as usize) + bytes.len() > (entry.limit as usize) + 1 {
            return Err(RuntimeError::InvalidParam);
        }
        self.linear_mem[lin..lin + bytes.len()].copy_from_slice(bytes);
        Ok(())
    }

    pub fn read_far_bytes(&self, ptr: FarPtr16, len: usize) -> Result<Vec<u8>, RuntimeError> {
        let lin = self.far_to_linear(ptr).ok_or(RuntimeError::InvalidParam)? as usize;
        let entry = &self.selectors[&ptr.seg];
        if (ptr.off as usize) + len > (entry.limit as usize) + 1 {
            return Err(RuntimeError::InvalidParam);
        }
        Ok(self.linear_mem[lin..lin + len].to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_sample_grp() -> Vec<u8> {
        // Construct a valid Windows 3.1 PMCC .GRP with 1 item + workdir/hotkey/minimize tags.
        let mut buf = vec![0u8; 34 + 2]; // 34-byte header + 1 item pointer
        buf[0..4].copy_from_slice(&GRP_MAGIC);
        // nCmdShow = 1, rcNormal = [10, 20, 300, 200], cItems = 1
        buf[0x08..0x0A].copy_from_slice(&1u16.to_le_bytes());
        buf[0x0A..0x0C].copy_from_slice(&10i16.to_le_bytes());
        buf[0x0C..0x0E].copy_from_slice(&20i16.to_le_bytes());
        buf[0x0E..0x10].copy_from_slice(&300i16.to_le_bytes());
        buf[0x10..0x12].copy_from_slice(&200i16.to_le_bytes());
        buf[0x20..0x22].copy_from_slice(&1u16.to_le_bytes());

        // Group title string
        let p_name = buf.len() as u16;
        buf.extend_from_slice(b"Accessories\0");
        buf[0x16..0x18].copy_from_slice(&p_name.to_le_bytes());

        // ITEMDATA (24 bytes)
        let item_off = buf.len() as u16;
        buf[0x22..0x24].copy_from_slice(&item_off.to_le_bytes());
        buf.resize(buf.len() + 24, 0);

        let p_item_name = buf.len() as u16;
        buf.extend_from_slice(b"Notepad\0");
        let p_cmd = buf.len() as u16;
        buf.extend_from_slice(b"NOTEPAD.EXE\0");
        let p_icon = buf.len() as u16;
        buf.extend_from_slice(b"PROGMAN.EXE\0");

        let io = item_off as usize;
        buf[io..io + 2].copy_from_slice(&32i16.to_le_bytes());
        buf[io + 2..io + 4].copy_from_slice(&48i16.to_le_bytes());
        buf[io + 4..io + 6].copy_from_slice(&2u16.to_le_bytes());
        buf[io + 0x12..io + 0x14].copy_from_slice(&p_item_name.to_le_bytes());
        buf[io + 0x14..io + 0x16].copy_from_slice(&p_cmd.to_le_bytes());
        buf[io + 0x16..io + 0x18].copy_from_slice(&p_icon.to_le_bytes());

        let cb_group = buf.len() as u16;
        buf[0x06..0x08].copy_from_slice(&cb_group.to_le_bytes());

        // TAGDATA: magic tag, workdir tag, hotkey tag, minimize tag, end tag
        let workdir = b"C:\\WINDOWS\0";
        let wd_cb = (6 + workdir.len()) as u16;
        buf.extend_from_slice(&PMTAG_ID_APPLICATIONDIR.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(&wd_cb.to_le_bytes());
        buf.extend_from_slice(workdir);

        buf.extend_from_slice(&PMTAG_ID_HOTKEY.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(&8u16.to_le_bytes());
        buf.extend_from_slice(&0x034Eu16.to_le_bytes());

        buf.extend_from_slice(&PMTAG_ID_MINIMIZE.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(&6u16.to_le_bytes());

        buf.extend_from_slice(&PMTAG_ID_LAST.to_le_bytes());
        buf.extend_from_slice(&0xFFFFu16.to_le_bytes());
        buf.extend_from_slice(&6u16.to_le_bytes());

        buf
    }

    #[test]
    fn global_local_heap_and_far_linear_translation() {
        let mut w16 = Win16Subsystem::default();
        let h = w16.global_alloc(GHND, 1024).unwrap();
        assert_eq!(w16.global_size(h), 1024);

        let far = w16.global_lock(h).unwrap();
        assert_eq!(far, FarPtr16::new(h, 0));
        let lin = w16.far_to_linear(FarPtr16::new(h, 16)).unwrap();
        assert_eq!(w16.linear_to_far(lin), Some(FarPtr16::new(h, 16)));

        w16.write_far_bytes(FarPtr16::new(h, 16), b"Win16!").unwrap();
        assert_eq!(
            w16.read_far_bytes(FarPtr16::new(h, 16), 6).unwrap(),
            b"Win16!"
        );

        let loc = w16.local_alloc(h, LPTR, 64).unwrap();
        assert_eq!(w16.local_size(h, loc), 64);
        assert_eq!(w16.local_flags(h, loc), LPTR);
        assert_eq!(w16.local_lock(h, loc), Some(loc));
        w16.local_free(h, loc).unwrap();
        assert_eq!(w16.local_size(h, loc), 0);

        assert!(!w16.global_unlock(h));
        w16.global_free(h).unwrap();
        assert_eq!(w16.far_to_linear(far), None);
    }

    #[test]
    fn grp_binary_parser_extracts_items_and_tags() {
        let data = build_sample_grp();
        let grp = parse_grp(&data).unwrap();
        assert_eq!(grp.title, "Accessories");
        assert_eq!(grp.rect, [10, 20, 300, 200]);
        assert_eq!(grp.items.len(), 1);
        let item = &grp.items[0];
        assert_eq!(item.title, "Notepad");
        assert_eq!(item.command, "NOTEPAD.EXE");
        assert_eq!(item.workdir, "C:\\WINDOWS");
        assert_eq!(item.icon_path, "PROGMAN.EXE");
        assert_eq!(item.icon_index, 2);
        assert_eq!((item.x, item.y), (32, 48));
        assert_eq!(item.hotkey, 0x034E);
        assert!(item.minimize);
    }

    #[test]
    fn ini_store_reads_writes_case_insensitively() {
        let mut w16 = Win16Subsystem::default();
        assert_eq!(
            w16.ini.get_profile_string("system.ini", "BOOT", "Shell", ""),
            "progman.exe"
        );
        w16.ini
            .write_profile_string("WIN.INI", "Desktop", "GridGranularity", Some("8"));
        assert_eq!(
            w16.ini
                .get_profile_int("win.ini", "desktop", "gridgranularity", 0),
            8
        );
        w16.ini
            .write_profile_string("win.ini", "Desktop", "GridGranularity", None);
        assert_eq!(
            w16.ini
                .get_profile_int("win.ini", "desktop", "gridgranularity", -1),
            -1
        );
    }
}
