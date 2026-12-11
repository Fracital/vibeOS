//! Typed decoders for resource data: icons, cursors and their groups, bitmaps, string
//! tables, version info, accelerators, menus, dialogs, message tables and manifests.
//!
//! Win32 resources (PE) store strings as UTF-16LE and align structures to 4 bytes; 16-bit
//! resources (NE) store 8-bit strings and pack structures. [`Layout`] picks the variant.
//! Formats follow the Win32 SDK documentation of DLGTEMPLATE, DLGTEMPLATEEX,
//! MENUITEMTEMPLATE, MENUEX_TEMPLATE_ITEM, VS_VERSIONINFO, ACCELTABLEENTRY,
//! MESSAGE_RESOURCE_DATA, GRPICONDIR and BITMAPINFOHEADER, and the Windows 3.1 SDK for
//! the 16-bit forms. Every decoder is bounds checked and returns what it could read.

use crate::read::{align4, cstr, i16_at, latin1, u16_at, u32_at, u8_at, utf16z};
use crate::WStr;

/// Predefined resource type ids (RT_*).
pub mod rt {
	pub const CURSOR: u32 = 1;
	pub const BITMAP: u32 = 2;
	pub const ICON: u32 = 3;
	pub const MENU: u32 = 4;
	pub const DIALOG: u32 = 5;
	pub const STRING: u32 = 6;
	pub const FONTDIR: u32 = 7;
	pub const FONT: u32 = 8;
	pub const ACCELERATOR: u32 = 9;
	pub const RCDATA: u32 = 10;
	pub const MESSAGETABLE: u32 = 11;
	pub const GROUP_CURSOR: u32 = 12;
	pub const GROUP_ICON: u32 = 14;
	pub const VERSION: u32 = 16;
	pub const DLGINCLUDE: u32 = 17;
	pub const PLUGPLAY: u32 = 19;
	pub const VXD: u32 = 20;
	pub const ANICURSOR: u32 = 21;
	pub const ANIICON: u32 = 22;
	pub const HTML: u32 = 23;
	pub const MANIFEST: u32 = 24;
}

/// RT_* name for a type id, as resource editors print it.
pub fn type_name(id: u32) -> Option<&'static str> {
	Some(match id {
		rt::CURSOR => "CURSOR",
		rt::BITMAP => "BITMAP",
		rt::ICON => "ICON",
		rt::MENU => "MENU",
		rt::DIALOG => "DIALOG",
		rt::STRING => "STRING",
		rt::FONTDIR => "FONTDIR",
		rt::FONT => "FONT",
		rt::ACCELERATOR => "ACCELERATOR",
		rt::RCDATA => "RCDATA",
		rt::MESSAGETABLE => "MESSAGETABLE",
		rt::GROUP_CURSOR => "GROUP_CURSOR",
		rt::GROUP_ICON => "GROUP_ICON",
		rt::VERSION => "VERSION",
		rt::DLGINCLUDE => "DLGINCLUDE",
		rt::PLUGPLAY => "PLUGPLAY",
		rt::VXD => "VXD",
		rt::ANICURSOR => "ANICURSOR",
		rt::ANIICON => "ANIICON",
		rt::HTML => "HTML",
		rt::MANIFEST => "MANIFEST",
		_ => return None,
	})
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Layout {
	/// PE resources: UTF-16LE strings, DWORD-aligned records.
	Win32,
	/// NE resources: 8-bit strings, packed records.
	Ne,
}

/// Nesting limit for menus and version blocks, against self-referencing corrupt data.
const MAX_DEPTH: usize = 16;
const MAX_ITEMS: usize = 65536;

/// A name-or-ordinal field of a dialog or menu template.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SzOrOrd {
	None,
	Ordinal(u16),
	Name(WStr),
}

// ---- icons, cursors, bitmaps ------------------------------------------------------

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct GroupIconEntry {
	/// Width in pixels as stored (0 means 256). For cursor groups the stored height is
	/// doubled (XOR plus AND mask) and `width`/`height` are the 16-bit values of the
	/// CURSORDIR record.
	pub width: u16,
	pub height: u16,
	pub color_count: u8,
	pub planes: u16,
	pub bit_count: u16,
	pub bytes_in_res: u32,
	/// Resource name (id) of the RT_ICON or RT_CURSOR leaf.
	pub id: u16,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GroupIcon {
	/// 1 for icons, 2 for cursors.
	pub kind: u16,
	pub entries: Vec<GroupIconEntry>,
}

/// GRPICONDIR / GRPCURSORDIR: 6-byte header, then 14-byte entries (same in NE and PE).
pub fn parse_group_icon(data: &[u8]) -> Option<GroupIcon> {
	let kind = u16_at(data, 2)?;
	let count = u16_at(data, 4)? as usize;
	let mut entries = Vec::with_capacity(count.min(256));
	for i in 0..count {
		let e = 6 + i * 14;
		let Some(id) = u16_at(data, e + 12) else { break };
		let entry = if kind == 2 {
			GroupIconEntry {
				width: u16_at(data, e)?,
				height: u16_at(data, e + 2)?,
				color_count: 0,
				planes: u16_at(data, e + 4)?,
				bit_count: u16_at(data, e + 6)?,
				bytes_in_res: u32_at(data, e + 8)?,
				id,
			}
		} else {
			let w = u8_at(data, e)? as u16;
			let h = u8_at(data, e + 1)? as u16;
			GroupIconEntry {
				width: if w == 0 { 256 } else { w },
				height: if h == 0 { 256 } else { h },
				color_count: u8_at(data, e + 2)?,
				planes: u16_at(data, e + 4)?,
				bit_count: u16_at(data, e + 6)?,
				bytes_in_res: u32_at(data, e + 8)?,
				id,
			}
		};
		entries.push(entry);
	}
	Some(GroupIcon { kind, entries })
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct BitmapInfo {
	/// 12 for BITMAPCOREHEADER, 40 and up for BITMAPINFOHEADER and its successors.
	pub header_size: u32,
	pub width: i32,
	/// As stored; negative for top-down DIBs, doubled for icon and cursor images.
	pub height: i32,
	pub planes: u16,
	pub bit_count: u16,
	pub compression: u32,
	pub size_image: u32,
	pub colors_used: u32,
	/// Entries in the color table that follows the header.
	pub palette_entries: u32,
	/// Offset of the pixel bits from the start of the header.
	pub bits_offset: u32,
}

/// BITMAPINFOHEADER (or BITMAPCOREHEADER) at the start of an RT_BITMAP, RT_ICON or
/// RT_CURSOR (after the hotspot) payload.
pub fn parse_bitmap_info(data: &[u8]) -> Option<BitmapInfo> {
	let header_size = u32_at(data, 0)?;
	if header_size == 12 {
		let bit_count = u16_at(data, 10)?;
		let palette_entries = if bit_count <= 8 { 1u32 << bit_count } else { 0 };
		return Some(BitmapInfo {
			header_size,
			width: u16_at(data, 4)? as i32,
			height: u16_at(data, 6)? as i32,
			planes: u16_at(data, 8)?,
			bit_count,
			compression: 0,
			size_image: 0,
			colors_used: 0,
			palette_entries,
			bits_offset: 12 + palette_entries * 3,
		});
	}
	if header_size < 40 {
		return None;
	}
	let bit_count = u16_at(data, 14)?;
	let compression = u32_at(data, 16)?;
	let colors_used = u32_at(data, 32)?;
	let palette_entries = if colors_used != 0 {
		colors_used.min(256)
	} else if bit_count <= 8 {
		1 << bit_count
	} else {
		0
	};
	// BI_BITFIELDS with a 40-byte header keeps three DWORD masks before the bits
	let masks = if header_size == 40 && (compression == 3 || compression == 6) { if compression == 6 { 16 } else { 12 } } else { 0 };
	Some(BitmapInfo {
		header_size,
		width: u32_at(data, 4)? as i32,
		height: u32_at(data, 8)? as i32,
		planes: u16_at(data, 12)?,
		bit_count,
		compression,
		size_image: u32_at(data, 20)?,
		colors_used,
		palette_entries,
		bits_offset: header_size.saturating_add(masks).saturating_add(palette_entries * 4),
	})
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct IconImage {
	/// The image is a PNG stream (Vista and later 256x256 icons).
	pub png: bool,
	pub width: u32,
	/// Pixel height of the color image (half the DIB height, which covers the AND mask).
	pub height: u32,
	pub bit_count: u16,
	/// Cursor hotspot, from the 4 bytes that precede the DIB in an RT_CURSOR leaf.
	pub hotspot: Option<(u16, u16)>,
	pub bitmap: Option<BitmapInfo>,
}

/// An RT_ICON or RT_CURSOR leaf.
pub fn parse_icon_image(data: &[u8], cursor: bool) -> Option<IconImage> {
	let (body, hotspot) = if cursor { (data.get(4..)?, Some((u16_at(data, 0)?, u16_at(data, 2)?))) } else { (data, None) };
	if body.len() >= 24 && body[..8] == [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a] {
		let width = crate::read::u32_be_at(body, 16)?;
		let height = crate::read::u32_be_at(body, 20)?;
		let bit_count = match (u8_at(body, 24), u8_at(body, 25)) {
			(Some(depth), Some(6)) => depth as u16 * 4,
			(Some(depth), Some(2)) => depth as u16 * 3,
			(Some(depth), _) => depth as u16,
			_ => 0,
		};
		return Some(IconImage { png: true, width, height, bit_count, hotspot, bitmap: None });
	}
	let bmp = parse_bitmap_info(body)?;
	Some(IconImage {
		png: false,
		width: bmp.width.unsigned_abs(),
		height: bmp.height.unsigned_abs() / 2,
		bit_count: bmp.bit_count,
		hotspot,
		bitmap: Some(bmp),
	})
}

// ---- string tables -----------------------------------------------------------------

/// One RT_STRING block: 16 counted strings, ids (block_id - 1) * 16 + i. Empty strings
/// are skipped, as LoadString treats them as missing.
pub fn parse_string_table(data: &[u8], block_id: u32, layout: Layout) -> Vec<(u32, WStr)> {
	let mut out = Vec::new();
	let base = block_id.wrapping_sub(1).wrapping_mul(16);
	let mut pos = 0usize;
	for i in 0..16u32 {
		let s = match layout {
			Layout::Win32 => {
				let Some(n) = u16_at(data, pos) else { break };
				pos += 2;
				let Some(units) = crate::read::utf16n(data, pos, n as usize) else { break };
				pos += n as usize * 2;
				WStr(units)
			}
			Layout::Ne => {
				let Some(n) = u8_at(data, pos) else { break };
				pos += 1;
				let end = pos + n as usize;
				let Some(b) = data.get(pos..end) else { break };
				pos = end;
				WStr::from_latin1(b)
			}
		};
		if !s.is_empty() {
			out.push((base.wrapping_add(i), s));
		}
	}
	out
}

// ---- version info ------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FixedFileInfo {
	pub signature: u32,
	pub struc_version: u32,
	pub file_version_ms: u32,
	pub file_version_ls: u32,
	pub product_version_ms: u32,
	pub product_version_ls: u32,
	pub file_flags_mask: u32,
	pub file_flags: u32,
	pub file_os: u32,
	pub file_type: u32,
	pub file_subtype: u32,
	pub file_date_ms: u32,
	pub file_date_ls: u32,
}

impl FixedFileInfo {
	pub fn file_version(&self) -> [u16; 4] {
		[(self.file_version_ms >> 16) as u16, self.file_version_ms as u16, (self.file_version_ls >> 16) as u16, self.file_version_ls as u16]
	}
	pub fn product_version(&self) -> [u16; 4] {
		[
			(self.product_version_ms >> 16) as u16,
			self.product_version_ms as u16,
			(self.product_version_ls >> 16) as u16,
			self.product_version_ls as u16,
		]
	}
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VersionStringTable {
	/// Language and code page as 8 hex digits ("040904B0").
	pub key: WStr,
	pub values: Vec<(WStr, WStr)>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VersionInfo {
	pub fixed: Option<FixedFileInfo>,
	pub string_tables: Vec<VersionStringTable>,
	/// VarFileInfo\Translation pairs (language, code page).
	pub translations: Vec<(u16, u16)>,
}

impl VersionInfo {
	/// First value for `key` across the string tables ("FileDescription", "ProductName").
	pub fn string(&self, key: &str) -> Option<String> {
		self.string_tables.iter().flat_map(|t| t.values.iter()).find(|(k, _)| k.to_string_lossy() == key).map(|(_, v)| v.to_string_lossy())
	}
}

struct VerNode {
	key: WStr,
	value_off: usize,
	value_len: usize,
	children: usize,
	end: usize,
}

fn ver_node(data: &[u8], off: usize, limit: usize, layout: Layout) -> Option<VerNode> {
	let len = u16_at(data, off)? as usize;
	if len < 4 {
		return None;
	}
	let end = off.checked_add(len)?.min(limit).min(data.len());
	let value_len_raw = u16_at(data, off + 2)? as usize;
	match layout {
		Layout::Win32 => {
			let text = u16_at(data, off + 4)? == 1;
			let (key, after) = utf16z(&data[..end], off + 6);
			let value_off = align4(after);
			// wValueLength counts WCHARs for text values and bytes for binary ones
			let value_len = if text { value_len_raw * 2 } else { value_len_raw };
			let children = align4(value_off + value_len);
			Some(VerNode { key: WStr(key), value_off, value_len, children, end })
		}
		Layout::Ne => {
			let key = cstr(&data[..end], off + 4, end.saturating_sub(off + 4))?;
			let value_off = align4(off + 4 + key.len() + 1);
			let children = align4(value_off + value_len_raw);
			Some(VerNode { key: WStr::from_latin1(key), value_off, value_len: value_len_raw, children, end })
		}
	}
}

fn ver_children(data: &[u8], node: &VerNode, layout: Layout) -> Vec<VerNode> {
	let mut out = Vec::new();
	let mut pos = node.children;
	while pos + 4 <= node.end && out.len() < MAX_ITEMS {
		let Some(c) = ver_node(data, pos, node.end, layout) else { break };
		let next = align4(c.end);
		out.push(c);
		if next <= pos {
			break;
		}
		pos = next;
	}
	out
}

fn ver_text(data: &[u8], node: &VerNode, layout: Layout) -> WStr {
	let end = (node.value_off + node.value_len).min(node.end).min(data.len());
	if node.value_off >= end {
		return WStr::default();
	}
	let raw = &data[node.value_off..end];
	match layout {
		Layout::Win32 => {
			let mut u: Vec<u16> = raw.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
			if let Some(z) = u.iter().position(|&c| c == 0) {
				u.truncate(z);
			}
			WStr(u)
		}
		Layout::Ne => {
			let n = raw.iter().position(|&b| b == 0).unwrap_or(raw.len());
			WStr::from_latin1(&raw[..n])
		}
	}
}

/// VS_VERSIONINFO (Win32) or the 16-bit VS_VERSION_INFO block.
pub fn parse_version(data: &[u8], layout: Layout) -> Option<VersionInfo> {
	let root = ver_node(data, 0, data.len(), layout)?;
	let mut info = VersionInfo::default();
	if root.value_len >= 52 && u32_at(data, root.value_off) == Some(0xfeef_04bd) {
		let f = |i: usize| u32_at(data, root.value_off + i * 4).unwrap_or(0);
		info.fixed = Some(FixedFileInfo {
			signature: f(0),
			struc_version: f(1),
			file_version_ms: f(2),
			file_version_ls: f(3),
			product_version_ms: f(4),
			product_version_ls: f(5),
			file_flags_mask: f(6),
			file_flags: f(7),
			file_os: f(8),
			file_type: f(9),
			file_subtype: f(10),
			file_date_ms: f(11),
			file_date_ls: f(12),
		});
	}
	for child in ver_children(data, &root, layout) {
		match child.key.to_string_lossy().as_str() {
			"StringFileInfo" => {
				for table in ver_children(data, &child, layout) {
					let mut t = VersionStringTable { key: table.key.clone(), values: Vec::new() };
					for s in ver_children(data, &table, layout) {
						let v = ver_text(data, &s, layout);
						t.values.push((s.key.clone(), v));
					}
					info.string_tables.push(t);
				}
			}
			"VarFileInfo" => {
				for var in ver_children(data, &child, layout) {
					if var.key.to_string_lossy() != "Translation" {
						continue;
					}
					let mut p = var.value_off;
					while p + 4 <= (var.value_off + var.value_len).min(var.end) {
						let (Some(lang), Some(cp)) = (u16_at(data, p), u16_at(data, p + 2)) else { break };
						info.translations.push((lang, cp));
						p += 4;
					}
				}
			}
			_ => {}
		}
	}
	Some(info)
}

// ---- accelerators ------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Accelerator {
	/// FVIRTKEY 0x01, FNOINVERT 0x02, FSHIFT 0x04, FCONTROL 0x08, FALT 0x10, end 0x80.
	pub flags: u16,
	pub key: u16,
	pub id: u16,
}

/// RT_ACCELERATOR: 8-byte ACCELTABLEENTRY records (Win32) or 5-byte records (NE), up to
/// the one with the 0x80 end flag.
pub fn parse_accelerators(data: &[u8], layout: Layout) -> Vec<Accelerator> {
	let mut out = Vec::new();
	let stride = if layout == Layout::Win32 { 8 } else { 5 };
	let mut pos = 0;
	while out.len() < MAX_ITEMS {
		let a = match layout {
			Layout::Win32 => {
				let (Some(flags), Some(key), Some(id)) = (u16_at(data, pos), u16_at(data, pos + 2), u16_at(data, pos + 4)) else { break };
				Accelerator { flags, key, id }
			}
			Layout::Ne => {
				let (Some(flags), Some(key), Some(id)) = (u8_at(data, pos), u16_at(data, pos + 1), u16_at(data, pos + 3)) else { break };
				Accelerator { flags: flags as u16, key, id }
			}
		};
		out.push(a);
		if a.flags & 0x80 != 0 {
			break;
		}
		pos += stride;
	}
	out
}

// ---- menus -------------------------------------------------------------------------

pub const MF_POPUP: u32 = 0x0010;
pub const MF_END: u32 = 0x0080;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MenuItem {
	/// MF_* option flags (standard menus) or the MENUEX bResInfo word.
	pub flags: u32,
	/// Command id (0 for popups in standard menus).
	pub id: u32,
	pub text: WStr,
	/// MENUEX only: MFT_* type and MFS_* state.
	pub item_type: u32,
	pub state: u32,
	/// MENUEX popups only.
	pub help_id: u32,
	pub children: Vec<MenuItem>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Menu {
	pub extended: bool,
	pub help_id: u32,
	pub items: Vec<MenuItem>,
}

struct MenuReader<'d> {
	data: &'d [u8],
	pos: usize,
	layout: Layout,
	count: usize,
}

impl MenuReader<'_> {
	fn text(&mut self) -> Option<WStr> {
		match self.layout {
			Layout::Win32 => {
				if self.pos + 2 > self.data.len() {
					return None;
				}
				let (u, next) = utf16z(self.data, self.pos);
				self.pos = next;
				Some(WStr(u))
			}
			Layout::Ne => {
				let s = cstr(self.data, self.pos, self.data.len())?;
				self.pos += s.len() + 1;
				Some(WStr::from_latin1(s))
			}
		}
	}

	fn standard(&mut self, depth: usize) -> Vec<MenuItem> {
		let mut items = Vec::new();
		while depth < MAX_DEPTH && self.count < MAX_ITEMS {
			let Some(flags) = u16_at(self.data, self.pos) else { break };
			let flags = flags as u32;
			self.pos += 2;
			let mut item = MenuItem { flags, ..Default::default() };
			if flags & MF_POPUP == 0 {
				let Some(id) = u16_at(self.data, self.pos) else { break };
				item.id = id as u32;
				self.pos += 2;
			}
			let Some(text) = self.text() else { break };
			item.text = text;
			self.count += 1;
			if flags & MF_POPUP != 0 {
				item.children = self.standard(depth + 1);
			}
			items.push(item);
			if flags & MF_END != 0 {
				break;
			}
		}
		items
	}

	fn extended(&mut self, depth: usize) -> Vec<MenuItem> {
		let mut items = Vec::new();
		while depth < MAX_DEPTH && self.count < MAX_ITEMS {
			let (Some(item_type), Some(state), Some(id), Some(res)) =
				(u32_at(self.data, self.pos), u32_at(self.data, self.pos + 4), u32_at(self.data, self.pos + 8), u16_at(self.data, self.pos + 12))
			else {
				break;
			};
			self.pos += 14;
			let Some(text) = self.text() else { break };
			self.pos = align4(self.pos);
			self.count += 1;
			let mut item = MenuItem { flags: res as u32, id, text, item_type, state, help_id: 0, children: Vec::new() };
			if res & 0x01 != 0 {
				item.help_id = u32_at(self.data, self.pos).unwrap_or(0);
				self.pos += 4;
				item.children = self.extended(depth + 1);
			}
			items.push(item);
			if res & 0x80 != 0 {
				break;
			}
		}
		items
	}
}

/// RT_MENU: MENUHEADER plus MENUITEMTEMPLATEs, or MENUEX_TEMPLATE_HEADER plus
/// MENUEX_TEMPLATE_ITEMs (Win32 only).
pub fn parse_menu(data: &[u8], layout: Layout) -> Option<Menu> {
	let version = u16_at(data, 0)?;
	let offset = u16_at(data, 2)? as usize;
	if layout == Layout::Win32 && version == 1 {
		let help_id = u32_at(data, 4).unwrap_or(0);
		let mut r = MenuReader { data, pos: 4 + offset, layout, count: 0 };
		let items = r.extended(0);
		return Some(Menu { extended: true, help_id, items });
	}
	let mut r = MenuReader { data, pos: 4 + offset, layout, count: 0 };
	let items = r.standard(0);
	Some(Menu { extended: false, help_id: 0, items })
}

// ---- dialogs -----------------------------------------------------------------------

pub const DS_SETFONT: u32 = 0x40;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DialogFont {
	pub point_size: u16,
	/// DLGTEMPLATEEX only (0 otherwise).
	pub weight: u16,
	pub italic: u8,
	pub charset: u8,
	pub face: WStr,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DialogItem {
	pub help_id: u32,
	pub ex_style: u32,
	pub style: u32,
	pub x: i16,
	pub y: i16,
	pub cx: i16,
	pub cy: i16,
	pub id: u32,
	/// Window class: an atom (0x80 BUTTON, 0x81 EDIT, 0x82 STATIC, 0x83 LISTBOX,
	/// 0x84 SCROLLBAR, 0x85 COMBOBOX) or a class name.
	pub class: SzOrOrd,
	pub title: SzOrOrd,
	/// Creation data passed to the control in WM_CREATE.
	pub extra: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dialog {
	pub extended: bool,
	pub help_id: u32,
	pub ex_style: u32,
	pub style: u32,
	pub x: i16,
	pub y: i16,
	pub cx: i16,
	pub cy: i16,
	pub menu: SzOrOrd,
	pub class: SzOrOrd,
	pub title: WStr,
	pub font: Option<DialogFont>,
	/// Item count the header declares (the item list stops early on truncated data).
	pub declared_items: u16,
	pub items: Vec<DialogItem>,
}

struct Cur<'d> {
	data: &'d [u8],
	pos: usize,
}

impl Cur<'_> {
	fn u8(&mut self) -> Option<u8> {
		let v = u8_at(self.data, self.pos)?;
		self.pos += 1;
		Some(v)
	}
	fn u16(&mut self) -> Option<u16> {
		let v = u16_at(self.data, self.pos)?;
		self.pos += 2;
		Some(v)
	}
	fn i16(&mut self) -> Option<i16> {
		let v = i16_at(self.data, self.pos)?;
		self.pos += 2;
		Some(v)
	}
	fn u32(&mut self) -> Option<u32> {
		let v = u32_at(self.data, self.pos)?;
		self.pos += 4;
		Some(v)
	}
	fn wsz(&mut self) -> Option<WStr> {
		if self.pos + 2 > self.data.len() {
			return None;
		}
		let (u, next) = utf16z(self.data, self.pos);
		self.pos = next;
		Some(WStr(u))
	}
	fn asz(&mut self) -> Option<WStr> {
		let s = cstr(self.data, self.pos, self.data.len())?;
		self.pos += s.len() + 1;
		Some(WStr::from_latin1(s))
	}
	/// Win32 sz_Or_Ord: 0x0000 none, 0xFFFF then an ordinal, else a UTF-16 string.
	fn wsz_or_ord(&mut self) -> Option<SzOrOrd> {
		match u16_at(self.data, self.pos)? {
			0 => {
				self.pos += 2;
				Some(SzOrOrd::None)
			}
			0xffff => {
				self.pos += 2;
				Some(SzOrOrd::Ordinal(self.u16()?))
			}
			_ => Some(SzOrOrd::Name(self.wsz()?)),
		}
	}
	/// 16-bit name-or-ordinal: 0x00 none, 0xFF then an ordinal, else an 8-bit string.
	fn asz_or_ord(&mut self) -> Option<SzOrOrd> {
		match u8_at(self.data, self.pos)? {
			0 => {
				self.pos += 1;
				Some(SzOrOrd::None)
			}
			0xff => {
				self.pos += 1;
				Some(SzOrOrd::Ordinal(self.u16()?))
			}
			_ => Some(SzOrOrd::Name(self.asz()?)),
		}
	}
	fn align4(&mut self) {
		self.pos = align4(self.pos);
	}
	fn bytes(&mut self, n: usize) -> Option<Vec<u8>> {
		let b = self.data.get(self.pos..self.pos.checked_add(n)?)?.to_vec();
		self.pos += n;
		Some(b)
	}
}

/// RT_DIALOG: DLGTEMPLATE or DLGTEMPLATEEX (Win32), or the 16-bit DLGTEMPLATE.
pub fn parse_dialog(data: &[u8], layout: Layout) -> Option<Dialog> {
	match layout {
		Layout::Win32 => parse_dialog_win32(data),
		Layout::Ne => parse_dialog_ne(data),
	}
}

fn parse_dialog_win32(data: &[u8]) -> Option<Dialog> {
	let mut c = Cur { data, pos: 0 };
	let extended = u16_at(data, 0)? == 1 && u16_at(data, 2)? == 0xffff;
	let (help_id, ex_style, style) = if extended {
		c.pos = 4;
		let h = c.u32()?;
		let ex = c.u32()?;
		(h, ex, c.u32()?)
	} else {
		let s = c.u32()?;
		(0, c.u32()?, s)
	};
	let declared_items = c.u16()?;
	let (x, y, cx, cy) = (c.i16()?, c.i16()?, c.i16()?, c.i16()?);
	let menu = c.wsz_or_ord()?;
	let class = c.wsz_or_ord()?;
	let title = c.wsz()?;
	let mut font = None;
	if style & DS_SETFONT != 0 {
		let point_size = c.u16()?;
		let (weight, italic, charset) = if extended { (c.u16()?, c.u8()?, c.u8()?) } else { (0, 0, 0) };
		let face = c.wsz()?;
		font = Some(DialogFont { point_size, weight, italic, charset, face });
	}
	let mut items = Vec::new();
	for _ in 0..declared_items {
		c.align4();
		let item = (|| {
			let (help_id, ex_style, style) = if extended {
				let h = c.u32()?;
				let ex = c.u32()?;
				(h, ex, c.u32()?)
			} else {
				let s = c.u32()?;
				(0, c.u32()?, s)
			};
			let (x, y, cx, cy) = (c.i16()?, c.i16()?, c.i16()?, c.i16()?);
			let id = if extended { c.u32()? } else { c.u16()? as u32 };
			let class = c.wsz_or_ord()?;
			let title = c.wsz_or_ord()?;
			let n = c.u16()? as usize;
			// DLGTEMPLATEEX creation data starts on a WORD boundary after the count; the
			// count includes itself in the classic template
			let extra = if n == 0 {
				Vec::new()
			} else if extended {
				c.bytes(n)?
			} else {
				c.bytes(n.saturating_sub(2))?
			};
			Some(DialogItem { help_id, ex_style, style, x, y, cx, cy, id, class, title, extra })
		})();
		match item {
			Some(i) => items.push(i),
			None => break,
		}
	}
	Some(Dialog { extended, help_id, ex_style, style, x, y, cx, cy, menu, class, title, font, declared_items, items })
}

fn parse_dialog_ne(data: &[u8]) -> Option<Dialog> {
	let mut c = Cur { data, pos: 0 };
	let style = c.u32()?;
	let declared_items = c.u8()? as u16;
	let (x, y, cx, cy) = (c.i16()?, c.i16()?, c.i16()?, c.i16()?);
	let menu = c.asz_or_ord()?;
	let class = match c.asz()? {
		w if w.is_empty() => SzOrOrd::None,
		w => SzOrOrd::Name(w),
	};
	let title = c.asz()?;
	let mut font = None;
	if style & DS_SETFONT != 0 {
		let point_size = c.u16()?;
		let face = c.asz()?;
		font = Some(DialogFont { point_size, weight: 0, italic: 0, charset: 0, face });
	}
	let mut items = Vec::new();
	for _ in 0..declared_items {
		let item = (|| {
			let (x, y, cx, cy) = (c.i16()?, c.i16()?, c.i16()?, c.i16()?);
			let id = c.u16()? as u32;
			let style = c.u32()?;
			let cls = u8_at(c.data, c.pos)?;
			let class = if cls & 0x80 != 0 {
				c.pos += 1;
				SzOrOrd::Ordinal(cls as u16)
			} else {
				SzOrOrd::Name(c.asz()?)
			};
			let title = c.asz_or_ord()?;
			let n = c.u8()? as usize;
			let extra = c.bytes(n)?;
			Some(DialogItem { help_id: 0, ex_style: 0, style, x, y, cx, cy, id, class, title, extra })
		})();
		match item {
			Some(i) => items.push(i),
			None => break,
		}
	}
	Some(Dialog { extended: false, help_id: 0, ex_style: 0, style, x, y, cx, cy, menu, class, title, font, declared_items, items })
}

// ---- message tables ----------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Message {
	pub id: u32,
	/// MESSAGE_RESOURCE_UNICODE (flags bit 0); ANSI text is decoded one char per byte.
	pub unicode: bool,
	pub text: WStr,
}

/// RT_MESSAGETABLE: MESSAGE_RESOURCE_DATA with its id blocks and entries.
pub fn parse_message_table(data: &[u8]) -> Vec<Message> {
	let mut out = Vec::new();
	// blocks may all point at the same entries, so bound the decoded text, not just the input
	let mut units_left: usize = 16 << 20;
	let Some(blocks) = u32_at(data, 0) else { return out };
	for b in 0..blocks.min(65536) as usize {
		let e = 4 + b * 12;
		let (Some(low), Some(high), Some(off)) = (u32_at(data, e), u32_at(data, e + 4), u32_at(data, e + 8)) else { break };
		let mut pos = off as usize;
		let mut id = low;
		while id <= high && out.len() < (1 << 20) {
			let (Some(len), Some(flags)) = (u16_at(data, pos), u16_at(data, pos + 2)) else { break };
			if len < 4 {
				break;
			}
			let end = (pos + len as usize).min(data.len());
			let body = &data[pos + 4..end];
			let unicode = flags & 1 != 0;
			let mut text = if unicode {
				let mut u: Vec<u16> = body.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
				if let Some(z) = u.iter().position(|&c| c == 0) {
					u.truncate(z);
				}
				WStr(u)
			} else {
				let n = body.iter().position(|&b| b == 0).unwrap_or(body.len());
				WStr::from_latin1(&body[..n])
			};
			text.0.shrink_to_fit();
			if text.0.len() >= units_left {
				return out;
			}
			units_left -= text.0.len().max(1);
			out.push(Message { id, unicode, text });
			pos += len as usize;
			if id == u32::MAX {
				break;
			}
			id += 1;
		}
	}
	out
}

// ---- manifests and text ------------------------------------------------------------

/// RT_MANIFEST and RT_HTML payloads: UTF-8 (BOM stripped) or UTF-16LE with a BOM.
pub fn decode_text(data: &[u8]) -> String {
	if data.len() >= 2 && data[0] == 0xff && data[1] == 0xfe {
		let u: Vec<u16> = data[2..].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
		return String::from_utf16_lossy(&u);
	}
	let d = data.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(data);
	match std::str::from_utf8(d) {
		Ok(s) => s.to_string(),
		Err(_) => latin1(d),
	}
}

// ---- dispatch ----------------------------------------------------------------------

/// A decoded resource leaf.
#[derive(Debug, Clone, PartialEq)]
pub enum Decoded {
	GroupIcon(GroupIcon),
	Icon(IconImage),
	Bitmap(BitmapInfo),
	Strings(Vec<(u32, WStr)>),
	Version(VersionInfo),
	Accelerators(Vec<Accelerator>),
	Menu(Menu),
	Dialog(Dialog),
	Messages(Vec<Message>),
	Text(String),
}

/// Decodes a leaf by its integer type. `name_id` is the resource's integer name (the
/// block number for RT_STRING). `None` for types without a decoder or unreadable data.
pub fn decode(type_id: u32, name_id: Option<u32>, data: &[u8], layout: Layout) -> Option<Decoded> {
	Some(match type_id {
		rt::GROUP_ICON | rt::GROUP_CURSOR => Decoded::GroupIcon(parse_group_icon(data)?),
		rt::ICON => Decoded::Icon(parse_icon_image(data, false)?),
		rt::CURSOR => Decoded::Icon(parse_icon_image(data, true)?),
		rt::BITMAP => Decoded::Bitmap(parse_bitmap_info(data)?),
		rt::STRING => Decoded::Strings(parse_string_table(data, name_id?, layout)),
		rt::VERSION => Decoded::Version(parse_version(data, layout)?),
		rt::ACCELERATOR => Decoded::Accelerators(parse_accelerators(data, layout)),
		rt::MENU => Decoded::Menu(parse_menu(data, layout)?),
		rt::DIALOG => Decoded::Dialog(parse_dialog(data, layout)?),
		rt::MESSAGETABLE => Decoded::Messages(parse_message_table(data)),
		rt::MANIFEST | rt::HTML => Decoded::Text(decode_text(data)),
		_ => return None,
	})
}
