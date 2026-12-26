//! Windows 3.1 Program Manager `.GRP` (`PMCC`) binary parser, verifier, and serializer.
//! Grounded in `CORE/SHELL/PROGMAN/PROGMAN.H` and `CORE/SHELL/PROGMAN/PMGSEG.C`.

pub const GROUP_MAGIC: u32 = 0x4343_4D50; // 'PMCC'
pub const TAG_MAGIC: u32 = GROUP_MAGIC;
pub const GROUP_HEADER_SIZE: usize = 34; // GROUPDEF through cItems (excluding rgiItems[])
pub const ITEM_DEF_SIZE: usize = 24; // ITEMDEF in Win16
pub const TAG_HEADER_SIZE: usize = 6; // wID (2) + wItem (2) + cb (2)

pub const ID_MAGIC: u16 = 0x8000;
pub const ID_WRITERVERSION: u16 = 0x8001;
pub const ID_APPLICATIONDIR: u16 = 0x8101;
pub const ID_HOTKEY: u16 = 0x8102;
pub const ID_MINIMIZE: u16 = 0x8103;
pub const ID_LASTTAG: u16 = 0xFFFF;

#[repr(C)]
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct GrpHeader {
    pub valid: u32,
    pub checksum: u16,
    pub group_len: u16,
    pub n_cmd_show: u16,
    pub left: i16,
    pub top: i16,
    pub right: i16,
    pub bottom: i16,
    pub icon_x: i16,
    pub icon_y: i16,
    pub p_name: u16,
    pub cx_icon: u16,
    pub cy_icon: u16,
    pub w_icon_format: u16,
    pub w_reserved: u16,
    pub item_count: u16,
    pub checksum_ok: u16,
}

#[repr(C)]
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct GrpItemDef {
    pub x: i16,
    pub y: i16,
    pub i_icon: u16,
    pub cb_header: u16,
    pub cb_and_plane: u16,
    pub cb_xor_plane: u16,
    pub p_header: u16,
    pub p_and_plane: u16,
    pub p_xor_plane: u16,
    pub p_name: u16,
    pub p_command: u16,
    pub p_icon_path: u16,
}

#[repr(C)]
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct GrpTagRef {
    pub id: u16,
    pub item: u16,
    pub data_offset: u16,
    pub data_len: u16,
}

#[inline]
pub fn rd_u16(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}

#[inline]
pub fn rd_i16(b: &[u8], off: usize) -> i16 {
    i16::from_le_bytes([b[off], b[off + 1]])
}

#[inline]
pub fn rd_u32(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

#[inline]
pub fn wr_u16(b: &mut [u8], off: usize, v: u16) {
    let bytes = v.to_le_bytes();
    b[off] = bytes[0];
    b[off + 1] = bytes[1];
}

#[inline]
pub fn wr_i16(b: &mut [u8], off: usize, v: i16) {
    wr_u16(b, off, v as u16);
}

#[inline]
pub fn wr_u32(b: &mut [u8], off: usize, v: u32) {
    let bytes = v.to_le_bytes();
    b[off] = bytes[0];
    b[off + 1] = bytes[1];
    b[off + 2] = bytes[2];
    b[off + 3] = bytes[3];
}

/// Exact Win3.1 `AddUpGroupFile`: 16-bit wrapping sum of all WORDs in the file.
/// A valid `.GRP` file has `grp_checksum(data) == 0`.
pub fn grp_checksum(data: &[u8]) -> u16 {
    let mut sum: u16 = 0;
    let mut off = 0usize;
    while off + 1 < data.len() {
        sum = sum.wrapping_add(rd_u16(data, off));
        off += 2;
    }
    sum
}

/// Parses a Windows 3.1 `GROUPDEF` header.
/// Supports full 34-byte real Win3.1 headers (and tolerates 24-byte legacy stubs with `c_items` unset).
pub fn parse_grp_header(data: &[u8]) -> GrpHeader {
    if data.len() < GROUP_HEADER_SIZE || rd_u32(data, 0) != GROUP_MAGIC {
        return GrpHeader::default();
    }
    let checksum = rd_u16(data, 4);
    let group_len = rd_u16(data, 6);
    let checksum_ok = if grp_checksum(data) == 0 { 1 } else { 0 };
    GrpHeader {
        valid: 1,
        checksum,
        group_len,
        n_cmd_show: rd_u16(data, 8),
        left: rd_i16(data, 10),
        top: rd_i16(data, 12),
        right: rd_i16(data, 14),
        bottom: rd_i16(data, 16),
        icon_x: rd_i16(data, 18),
        icon_y: rd_i16(data, 20),
        p_name: rd_u16(data, 22),
        cx_icon: rd_u16(data, 24),
        cy_icon: rd_u16(data, 26),
        w_icon_format: rd_u16(data, 28),
        w_reserved: rd_u16(data, 30),
        item_count: rd_u16(data, 32),
        checksum_ok,
    }
}

/// Reads an ASCIIZ string starting at `off` in `data`.
pub fn grp_cstr(data: &[u8], off: usize) -> &[u8] {
    if off >= data.len() {
        return &[];
    }
    let mut end = off;
    while end < data.len() && data[end] != 0 {
        end += 1;
    }
    &data[off..end]
}

/// Parses the `i`-th `ITEMDEF` referenced by `rgiItems[i]` in a `.GRP` buffer.
pub fn parse_grp_item(data: &[u8], index: usize) -> Option<GrpItemDef> {
    if data.len() < GROUP_HEADER_SIZE || rd_u32(data, 0) != GROUP_MAGIC {
        return None;
    }
    let c_items = rd_u16(data, 32) as usize;
    if index >= c_items {
        return None;
    }
    let slot_off = GROUP_HEADER_SIZE + index * 2;
    if slot_off + 2 > data.len() {
        return None;
    }
    let item_off = rd_u16(data, slot_off) as usize;
    if item_off == 0 || item_off + ITEM_DEF_SIZE > data.len() {
        return None;
    }
    Some(GrpItemDef {
        x: rd_i16(data, item_off),
        y: rd_i16(data, item_off + 2),
        i_icon: rd_u16(data, item_off + 4),
        cb_header: rd_u16(data, item_off + 6),
        cb_and_plane: rd_u16(data, item_off + 8),
        cb_xor_plane: rd_u16(data, item_off + 10),
        p_header: rd_u16(data, item_off + 12),
        p_and_plane: rd_u16(data, item_off + 14),
        p_xor_plane: rd_u16(data, item_off + 16),
        p_name: rd_u16(data, item_off + 18),
        p_command: rd_u16(data, item_off + 20),
        p_icon_path: rd_u16(data, item_off + 22),
    })
}

/// Finds a tag in the `.GRP` tag trailer (matching Win3.1 `FindTag`).
/// Pass `id = 0` to match any tag belonging to `item`.
pub fn find_grp_tag(data: &[u8], item: u16, id: u16) -> Option<GrpTagRef> {
    if data.len() < GROUP_HEADER_SIZE || rd_u32(data, 0) != GROUP_MAGIC {
        return None;
    }
    let mut off = rd_u16(data, 6) as usize; // cbGroup
    if off + TAG_HEADER_SIZE + 4 > data.len() {
        return None;
    }
    if rd_u16(data, off) != ID_MAGIC
        || rd_u16(data, off + 2) != 0xFFFF
        || rd_u16(data, off + 4) != (TAG_HEADER_SIZE + 4) as u16
        || rd_u32(data, off + TAG_HEADER_SIZE) != TAG_MAGIC
    {
        return None;
    }
    while off + TAG_HEADER_SIZE <= data.len() {
        let w_id = rd_u16(data, off);
        let w_item = rd_u16(data, off + 2);
        let cb = rd_u16(data, off + 4) as usize;
        if cb < TAG_HEADER_SIZE || off + cb > data.len() {
            return None;
        }
        if w_item == item && (id == 0 || id == w_id) {
            return Some(GrpTagRef {
                id: w_id,
                item: w_item,
                data_offset: (off + TAG_HEADER_SIZE) as u16,
                data_len: (cb - TAG_HEADER_SIZE) as u16,
            });
        }
        if w_id == ID_LASTTAG {
            return None;
        }
        off += cb;
    }
    None
}

/// Simple builder descriptor for zero-allocation `.GRP` serialization.
pub struct GrpSerializeItem<'a> {
    pub x: i16,
    pub y: i16,
    pub i_icon: u16,
    pub name: &'a [u8],
    pub command: &'a [u8],
    pub icon_path: &'a [u8],
    pub app_dir: &'a [u8],
    pub hotkey: u16,
    pub minimize: bool,
}

/// Serializes a complete Windows 3.1 `PMCC` `.GRP` buffer with valid `GROUPDEF`, `ITEMDEF`s,
/// ASCIIZ strings, `TAG` trailer (`ID_MAGIC`, `ID_WRITERVERSION`, per-item tags, `ID_LASTTAG`),
/// and exact zero-sum `wCheckSum`. Returns the total byte length written, or `0` on overflow.
pub fn serialize_grp(
    out: &mut [u8],
    group_name: &[u8],
    hdr: &GrpHeader,
    items: &[GrpSerializeItem<'_>],
) -> usize {
    let table_end = GROUP_HEADER_SIZE + items.len() * 2;
    if table_end >= out.len() {
        return 0;
    }
    for b in out.iter_mut() {
        *b = 0;
    }

    let mut cur = table_end;

    // Group name ASCIIZ
    let p_name = cur;
    if cur + group_name.len() + 1 > out.len() {
        return 0;
    }
    out[cur..cur + group_name.len()].copy_from_slice(group_name);
    cur += group_name.len() + 1;

    // Emit each ITEMDEF and its strings
    for (i, item) in items.iter().enumerate() {
        if cur + ITEM_DEF_SIZE > out.len() {
            return 0;
        }
        let item_off = cur;
        wr_u16(out, GROUP_HEADER_SIZE + i * 2, item_off as u16);
        cur += ITEM_DEF_SIZE;

        let p_in = cur;
        if cur + item.name.len() + 1 > out.len() {
            return 0;
        }
        out[cur..cur + item.name.len()].copy_from_slice(item.name);
        cur += item.name.len() + 1;

        let p_cmd = cur;
        if cur + item.command.len() + 1 > out.len() {
            return 0;
        }
        out[cur..cur + item.command.len()].copy_from_slice(item.command);
        cur += item.command.len() + 1;

        let p_ico = cur;
        if cur + item.icon_path.len() + 1 > out.len() {
            return 0;
        }
        out[cur..cur + item.icon_path.len()].copy_from_slice(item.icon_path);
        cur += item.icon_path.len() + 1;

        wr_i16(out, item_off, item.x);
        wr_i16(out, item_off + 2, item.y);
        wr_u16(out, item_off + 4, item.i_icon);
        wr_u16(out, item_off + 18, p_in as u16);
        wr_u16(out, item_off + 20, p_cmd as u16);
        wr_u16(out, item_off + 22, p_ico as u16);
    }

    // Pad cbGroup to even boundary for clean 16-bit checksum
    if cur & 1 == 1 {
        if cur >= out.len() {
            return 0;
        }
        out[cur] = 0;
        cur += 1;
    }
    let cb_group = cur;

    // Helper to append a TAG record
    let write_tag = |buf: &mut [u8], pos: &mut usize, id: u16, item: u16, payload: &[u8]| -> bool {
        let cb = TAG_HEADER_SIZE + payload.len();
        if *pos + cb > buf.len() {
            return false;
        }
        wr_u16(buf, *pos, id);
        wr_u16(buf, *pos + 2, item);
        wr_u16(buf, *pos + 4, cb as u16);
        buf[*pos + TAG_HEADER_SIZE..*pos + cb].copy_from_slice(payload);
        *pos += cb;
        true
    };

    if !write_tag(out, &mut cur, ID_MAGIC, 0xFFFF, &TAG_MAGIC.to_le_bytes()) {
        return 0;
    }
    if !write_tag(out, &mut cur, ID_WRITERVERSION, 0xFFFF, b"3.10\0") {
        return 0;
    }
    for (i, item) in items.iter().enumerate() {
        let idx = i as u16;
        if !item.app_dir.is_empty() {
            let cb = TAG_HEADER_SIZE + item.app_dir.len() + 1;
            if cur + cb > out.len() {
                return 0;
            }
            wr_u16(out, cur, ID_APPLICATIONDIR);
            wr_u16(out, cur + 2, idx);
            wr_u16(out, cur + 4, cb as u16);
            out[cur + TAG_HEADER_SIZE..cur + TAG_HEADER_SIZE + item.app_dir.len()]
                .copy_from_slice(item.app_dir);
            out[cur + cb - 1] = 0;
            cur += cb;
        }
        if item.hotkey != 0 {
            if !write_tag(out, &mut cur, ID_HOTKEY, idx, &item.hotkey.to_le_bytes()) {
                return 0;
            }
        }
        if item.minimize {
            if !write_tag(out, &mut cur, ID_MINIMIZE, idx, &[]) {
                return 0;
            }
        }
    }
    if !write_tag(out, &mut cur, ID_LASTTAG, 0xFFFF, &[]) {
        return 0;
    }

    // Pad final size to even boundary so AddUpGroupFile covers every byte
    if cur & 1 == 1 {
        if cur >= out.len() {
            return 0;
        }
        out[cur] = 0;
        cur += 1;
    }

    // Fill GROUPDEF header
    wr_u32(out, 0, GROUP_MAGIC);
    wr_u16(out, 4, 0); // wCheckSum placeholder
    wr_u16(out, 6, cb_group as u16);
    wr_u16(out, 8, hdr.n_cmd_show);
    wr_i16(out, 10, hdr.left);
    wr_i16(out, 12, hdr.top);
    wr_i16(out, 14, hdr.right);
    wr_i16(out, 16, hdr.bottom);
    wr_i16(out, 18, hdr.icon_x);
    wr_i16(out, 20, hdr.icon_y);
    wr_u16(out, 22, p_name as u16);
    wr_u16(out, 24, if hdr.cx_icon == 0 { 32 } else { hdr.cx_icon });
    wr_u16(out, 26, if hdr.cy_icon == 0 { 32 } else { hdr.cy_icon });
    wr_u16(out, 28, hdr.w_icon_format);
    wr_u16(out, 30, 0);
    wr_u16(out, 32, items.len() as u16);

    // Compute exact zero-sum checksum
    let sum = grp_checksum(&out[..cur]);
    wr_u16(out, 4, (0u16).wrapping_sub(sum));
    cur
}
