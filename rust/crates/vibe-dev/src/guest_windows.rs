//! The guest's window list read straight from guest RAM, for vibeBox Native. Same detection and
//! layouts as src/dos/guestWindowSync.ts:
//!
//! - NT 4.0, 2000, XP and 7: each window is a desktop heap object whose header holds its own
//!   kernel address (pSelf). The desktop window is the one whose pSelf matches its physical page
//!   offset, whose fnid is the desktop's and whose rcWindow covers the screen. The guest page
//!   tables come from searching RAM for the entries that map that one address pair.
//! - Windows 95, 98 and ME: a 32-bit USER heap with heap offsets as links; the desktop is the
//!   window with no parent, owner or sibling and 16-bit rectangles covering the screen, and the
//!   page directory is the one that also maps itself at 0xFFBFE000.
//! - Windows 3.1: USER's data segment with the HWND as a near offset.
//!
//! Titles on 9x and 3.1 come from USER's text local heap and class names from its atom table,
//! both found by their block and entry shapes. Windows 3.0 and earlier are not read yet.

use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Era {
	Nt4,
	Nt50,
	Nt51,
	Nt61,
	Win9x,
	Win16,
}

impl Era {
	pub fn name(self) -> &'static str {
		match self {
			Era::Nt4 => "nt4",
			Era::Nt50 => "nt5.0",
			Era::Nt51 => "nt5.1",
			Era::Nt61 => "nt6.1",
			Era::Win9x => "win9x",
			Era::Win16 => "win16",
		}
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Paging {
	/// physical address of the 32-byte PDPT
	Pae(usize),
	/// physical address of the page directory
	X86(usize),
	/// linear is physical (Windows 3.x)
	Flat,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Root {
	pub era: Era,
	pub desktop_phys: usize,
	/// NT: the desktop's kernel address; 9x and 3.1: its heap offset (the HWND on 3.1)
	pub desktop_va: u32,
	pub paging: Paging,
	pub heap_base: u32,
	pub text_base: Option<u32>,
	pub atom_base: Option<u32>,
	pub width: i32,
	pub height: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WindowInfo {
	pub hwnd: u32,
	pub parent: u32,
	pub owner: u32,
	pub x: i32,
	pub y: i32,
	pub width: i32,
	pub height: i32,
	pub client_x: i32,
	pub client_y: i32,
	pub client_width: i32,
	pub client_height: i32,
	/// 0 is the front of the sibling list
	pub z_order: u32,
	pub depth: u32,
	pub visible: bool,
	pub minimized: bool,
	pub maximized: bool,
	pub popup: bool,
	pub child: bool,
	pub active: bool,
	pub style: u32,
	pub ex_style: u32,
	pub title: String,
	pub class_name: String,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Options {
	/// walk child windows too, depth first after their parent
	pub children: bool,
	pub visible_only: bool,
}

struct NtLayout {
	era: Era,
	self_: usize,
	pti: usize,
	rpdesk: usize,
	state: usize,
	ex_style: usize,
	style: usize,
	fnid: usize,
	next: usize,
	parent: usize,
	child: usize,
	owner: usize,
	rc_window: usize,
	rc_client: usize,
	pcls: usize,
	str_name: usize,
	cls_atom: usize,
	cls_ansi_name: Option<usize>,
	ti_pq_before_rpdesk: usize,
	q_cursor_level: Option<usize>,
}

const NT_LAYOUTS: [NtLayout; 4] = [
	NtLayout {
		era: Era::Nt51,
		self_: 0x10,
		pti: 0x08,
		rpdesk: 0x0c,
		state: 0x14,
		ex_style: 0x1c,
		style: 0x20,
		fnid: 0x2a,
		next: 0x2c,
		parent: 0x34,
		child: 0x38,
		owner: 0x3c,
		rc_window: 0x40,
		rc_client: 0x50,
		pcls: 0x64,
		str_name: 0x80,
		cls_atom: 0x04,
		cls_ansi_name: Some(0x54),
		ti_pq_before_rpdesk: 12,
		q_cursor_level: Some(0xe8),
	},
	// Windows 7 adds a region handle in front of strName
	NtLayout {
		era: Era::Nt61,
		self_: 0x10,
		pti: 0x08,
		rpdesk: 0x0c,
		state: 0x14,
		ex_style: 0x1c,
		style: 0x20,
		fnid: 0x2a,
		next: 0x2c,
		parent: 0x34,
		child: 0x38,
		owner: 0x3c,
		rc_window: 0x40,
		rc_client: 0x50,
		pcls: 0x64,
		str_name: 0x84,
		cls_atom: 0x04,
		cls_ansi_name: Some(0x54),
		ti_pq_before_rpdesk: 12,
		q_cursor_level: Some(0xf0),
	},
	// Windows 2000 has no spwndPrev
	NtLayout {
		era: Era::Nt50,
		self_: 0x10,
		pti: 0x08,
		rpdesk: 0x0c,
		state: 0x14,
		ex_style: 0x1c,
		style: 0x20,
		fnid: 0x2a,
		next: 0x2c,
		parent: 0x30,
		child: 0x34,
		owner: 0x38,
		rc_window: 0x3c,
		rc_client: 0x4c,
		pcls: 0x60,
		str_name: 0x7c,
		cls_atom: 0x04,
		cls_ansi_name: Some(0x50),
		ti_pq_before_rpdesk: 12,
		q_cursor_level: Some(0xd8),
	},
	// NT 4.0 keeps state and style after the class and title fields
	NtLayout {
		era: Era::Nt4,
		self_: 0x0c,
		pti: 0x10,
		rpdesk: 0x08,
		state: 0x9c,
		ex_style: 0xa4,
		style: 0xa8,
		fnid: 0x7a,
		next: 0x14,
		parent: 0x18,
		child: 0x1c,
		owner: 0x20,
		rc_window: 0x28,
		rc_client: 0x38,
		pcls: 0x4c,
		str_name: 0x6c,
		cls_atom: 0x04,
		cls_ansi_name: None,
		ti_pq_before_rpdesk: 0x38,
		q_cursor_level: Some(0xe0),
	},
];

struct SmallLayout {
	link: usize,
	next: u32,
	child: u32,
	parent: u32,
	owner: u32,
	rc_window: u32,
	rc_client: u32,
	flags: u32,
	style: u32,
	ex_style: u32,
	text: u32,
	class_atom: Option<u32>,
	class_ptr: Option<u32>,
	hwnd16: Option<u32>,
	self_: Option<u32>,
}

const WIN9X: SmallLayout = SmallLayout {
	link: 4,
	next: 0x00,
	child: 0x04,
	parent: 0x08,
	owner: 0x0c,
	rc_window: 0x10,
	rc_client: 0x18,
	flags: 0x2c,
	style: 0x30,
	ex_style: 0x34,
	text: 0x40,
	class_atom: Some(0x56),
	class_ptr: None,
	hwnd16: Some(0x46),
	self_: Some(0x48),
};

const WIN16: SmallLayout = SmallLayout {
	link: 2,
	next: 0x00,
	child: 0x02,
	parent: 0x04,
	owner: 0x06,
	rc_window: 0x08,
	rc_client: 0x10,
	flags: 0x24,
	style: 0x28,
	ex_style: 0x2c,
	text: 0x32,
	class_atom: None,
	class_ptr: Some(0x1c),
	hwnd16: None,
	self_: None,
};

const FNID_DESKTOP: u16 = 0x029d;
const FNID_MASK: u16 = 0x3fff;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_MINIMIZE: u32 = 0x2000_0000;
const WS_MAXIMIZE: u32 = 0x0100_0000;
const WS_POPUP: u32 = 0x8000_0000;
const WS_CHILD: u32 = 0x4000_0000;
/// state bit set while a window's frame is drawn active
const STATE_FRAMEON: u32 = 0x40;
const WIN16_CLASS_MAGIC: u16 = 0x4b4e;
const WIN9X_PAGEDIR_VA: u32 = 0xffbf_e000;
const MAX_WINDOWS: usize = 4096;
const MAX_TITLE_CHARS: usize = 256;
const MAX_CLASS_CHARS: usize = 128;

struct Known {
	era: Era,
	phys: usize,
	va: u32,
	paging: Paging,
	heap_base: u32,
	text_base: Option<u32>,
	atom_base: Option<u32>,
}

/// stock vibeDOS snapshots, checked before any scan (NT entries: desktop physical address
/// and paging; the kernel address is read from the object)
const KNOWN: [Known; 9] = [
	Known {
		era: Era::Nt51,
		phys: 0x04c086e8,
		va: 0,
		paging: Paging::Pae(0x03680040),
		heap_base: 0,
		text_base: None,
		atom_base: None,
	},
	Known {
		era: Era::Nt51,
		phys: 0x042c26e8,
		va: 0,
		paging: Paging::Pae(0x02cc0040),
		heap_base: 0,
		text_base: None,
		atom_base: None,
	},
	Known {
		era: Era::Nt50,
		phys: 0x03fdc6e0,
		va: 0,
		paging: Paging::X86(0x00030000),
		heap_base: 0,
		text_base: None,
		atom_base: None,
	},
	Known {
		era: Era::Nt4,
		phys: 0x01f09610,
		va: 0,
		paging: Paging::X86(0x00030000),
		heap_base: 0,
		text_base: None,
		atom_base: None,
	},
	Known {
		era: Era::Nt61,
		phys: 0x1fb1e618,
		va: 0,
		paging: Paging::X86(0x136a2000),
		heap_base: 0,
		text_base: None,
		atom_base: None,
	},
	Known {
		era: Era::Win16,
		phys: 0x00055a8c,
		va: 0x0e8c,
		paging: Paging::Flat,
		heap_base: 0x00054c00,
		text_base: Some(0x0004cae0),
		atom_base: Some(0x00054c00),
	},
	Known {
		era: Era::Win9x,
		phys: 0x0129e4cc,
		va: 0x000204cc,
		paging: Paging::X86(0x006b0000),
		heap_base: 0x81e40000,
		text_base: Some(0x802bd7a0),
		atom_base: Some(0x802ac9a0),
	},
	Known {
		era: Era::Win9x,
		phys: 0x0053750c,
		va: 0x0002050c,
		paging: Paging::X86(0x007e8000),
		heap_base: 0x81f86000,
		text_base: Some(0x803d5740),
		atom_base: Some(0x803ca4a0),
	},
	Known {
		era: Era::Win9x,
		phys: 0x01ef750c,
		va: 0x0002050c,
		paging: Paging::X86(0x005e2000),
		heap_base: 0x82149000,
		text_base: Some(0x806ac560),
		atom_base: Some(0x80587560),
	},
];

fn r16(ram: &[u8], o: usize) -> u16 {
	u16::from_le_bytes([ram[o], ram[o + 1]])
}

fn r32(ram: &[u8], o: usize) -> u32 {
	u32::from_le_bytes([ram[o], ram[o + 1], ram[o + 2], ram[o + 3]])
}

const PAGE_SIZE: usize = 4096;

#[inline]
fn page_is_zero(page: &[u8]) -> bool {
	let mut it = page.chunks_exact(8);
	for c in &mut it {
		if u64::from_ne_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]) != 0 {
			return false;
		}
	}
	it.remainder().iter().all(|&b| b == 0)
}

fn for_each_nonzero_page(ram: &[u8], mut f: impl FnMut(usize, &[u8])) {
	let mut base = 0usize;
	for page in ram.chunks(PAGE_SIZE) {
		if !page_is_zero(page) {
			f(base, page);
		}
		base += page.len();
	}
}

fn get32(ram: &[u8], o: usize) -> Option<u32> {
	if o.checked_add(4).is_some_and(|end| end <= ram.len()) {
		Some(r32(ram, o))
	} else {
		None
	}
}

fn nt_layout(era: Era) -> Option<&'static NtLayout> {
	NT_LAYOUTS.iter().find(|l| l.era == era)
}

fn small_layout(era: Era) -> Option<&'static SmallLayout> {
	match era {
		Era::Win9x => Some(&WIN9X),
		Era::Win16 => Some(&WIN16),
		_ => None,
	}
}

/// Physical address of a guest linear address. Frames above 4 GiB count as unmapped.
pub fn translate(ram: &[u8], paging: Paging, va: u32) -> Option<usize> {
	let len = ram.len();
	let ok = |pa: usize| if pa < len { Some(pa) } else { None };
	match paging {
		Paging::Flat => ok(va as usize),
		Paging::X86(root) => {
			let pde = get32(ram, root + (va >> 22) as usize * 4)?;
			if pde & 1 == 0 {
				return None;
			}
			if pde & 0x80 != 0 {
				return ok((pde & 0xffc0_0000) as usize + (va & 0x3f_ffff) as usize);
			}
			let pte = get32(ram, (pde & 0xffff_f000) as usize + ((va >> 12) & 0x3ff) as usize * 4)?;
			if pte & 1 == 0 {
				return None;
			}
			ok((pte & 0xffff_f000) as usize + (va & 0xfff) as usize)
		}
		Paging::Pae(root) => {
			let e = root + (va >> 30) as usize * 8;
			let pdpte = get32(ram, e)?;
			if pdpte & 1 == 0 || get32(ram, e + 4)? & 0xf != 0 {
				return None;
			}
			let e = (pdpte & 0xffff_f000) as usize + ((va >> 21) & 0x1ff) as usize * 8;
			let pde = get32(ram, e)?;
			if pde & 1 == 0 || get32(ram, e + 4)? & 0xf != 0 {
				return None;
			}
			if pde & 0x80 != 0 {
				return ok((pde & 0xffe0_0000) as usize + (va & 0x1f_ffff) as usize);
			}
			let e = (pde & 0xffff_f000) as usize + ((va >> 12) & 0x1ff) as usize * 8;
			let pte = get32(ram, e)?;
			if pte & 1 == 0 || get32(ram, e + 4)? & 0xf != 0 {
				return None;
			}
			ok((pte & 0xffff_f000) as usize + (va & 0xfff) as usize)
		}
	}
}

fn v8(ram: &[u8], p: Paging, va: u32) -> Option<u8> {
	translate(ram, p, va).map(|pa| ram[pa])
}

fn v16(ram: &[u8], p: Paging, va: u32) -> Option<u16> {
	Some(v8(ram, p, va)? as u16 | (v8(ram, p, va.wrapping_add(1))? as u16) << 8)
}

fn v32(ram: &[u8], p: Paging, va: u32) -> Option<u32> {
	if va & 0xfff <= 0xffc {
		return translate(ram, p, va).and_then(|pa| get32(ram, pa));
	}
	Some(v16(ram, p, va)? as u32 | (v16(ram, p, va.wrapping_add(2))? as u32) << 16)
}

fn v_utf16(ram: &[u8], p: Paging, va: u32, bytes: u32) -> Option<String> {
	let mut units = Vec::new();
	for i in 0..((bytes / 2) as usize).min(MAX_TITLE_CHARS) {
		let c = v16(ram, p, va.wrapping_add(i as u32 * 2))?;
		if c == 0 {
			break;
		}
		units.push(c);
	}
	Some(String::from_utf16_lossy(&units))
}

fn v_ansi(ram: &[u8], p: Paging, va: u32) -> Option<String> {
	let mut s = String::new();
	for i in 0..MAX_CLASS_CHARS as u32 {
		let c = v8(ram, p, va.wrapping_add(i))?;
		if c == 0 {
			break;
		}
		s.push(c as char);
	}
	Some(s)
}

fn pte_matches(lo: u32, hi: u32, target: usize) -> bool {
	lo & 0xffff_f001 == (target as u32 | 1) && hi & 0x7fff_fff0 == 0
}

/// The guest page tables, recovered from one known linear to physical pair.
pub fn derive_paging(ram: &[u8], va: u32, pa: usize) -> Option<Paging> {
	let pages = ram.len() >> 12;
	let frame = pa & !0xfff;
	let q = |o: usize| r32(ram, o);
	// PAE
	let pt_idx = ((va >> 12) & 0x1ff) as usize * 8;
	let pd_idx = ((va >> 21) & 0x1ff) as usize * 8;
	let quadrant = (va >> 30) as usize;
	let mut pts = 0;
	for pg in 0..pages {
		if pts >= 8 {
			break;
		}
		let k = (pg << 12) + pt_idx;
		if k + 8 > ram.len() || !pte_matches(q(k), q(k + 4), frame) {
			continue;
		}
		pts += 1;
		let pt = pg << 12;
		let mut pds = 0;
		for pg2 in 0..pages {
			if pds >= 32 {
				break;
			}
			let k2 = (pg2 << 12) + pd_idx;
			if k2 + 8 > ram.len() || !pte_matches(q(k2), q(k2 + 4), pt) {
				continue;
			}
			pds += 1;
			let pd = pg2 << 12;
			let mut found_pae = None;
			for_each_nonzero_page(ram, |page_base, page| {
				if found_pae.is_some() {
					return;
				}
				let mut off = quadrant * 8;
				while off + 8 <= page.len() {
					let k3 = page_base + off;
					let base = k3 - quadrant * 8;
					if base + 32 <= ram.len()
						&& r32(page, off) & 0xffff_f001 == (pd as u32 | 1)
						&& r32(page, off + 4) == 0
					{
						let good = (0..4).all(|e| {
							let lo = q(base + e * 8);
							lo & 1 != 0 && lo & 0x1e6 == 0 && q(base + e * 8 + 4) & 0xffff_fff0 == 0
						});
						if good && translate(ram, Paging::Pae(base), va) == Some(pa) {
							found_pae = Some(Paging::Pae(base));
							return;
						}
					}
					off += 32;
				}
			});
			if let Some(p) = found_pae {
				return Some(p);
			}
		}
	}
	// two-level
	let pt_idx = ((va >> 12) & 0x3ff) as usize * 4;
	let pd_idx = (va >> 22) as usize * 4;
	pts = 0;
	for pg in 0..pages {
		if pts >= 8 {
			break;
		}
		let k = (pg << 12) + pt_idx;
		if k + 4 > ram.len() || q(k) & 0xffff_f001 != (frame as u32 | 1) {
			continue;
		}
		pts += 1;
		let pt = pg << 12;
		for pg2 in 0..pages {
			let k2 = (pg2 << 12) + pd_idx;
			if k2 + 4 > ram.len() || q(k2) & 0xffff_f001 != (pt as u32 | 1) {
				continue;
			}
			let pd = pg2 << 12;
			// NT maps the page directory at 0xC0300000
			if pd + 0xc04 > ram.len() || q(pd + 0xc00) & 0xffff_f001 != (pd as u32 | 1) {
				continue;
			}
			if translate(ram, Paging::X86(pd), va) == Some(pa) {
				return Some(Paging::X86(pd));
			}
		}
	}
	None
}

#[derive(Default)]
struct Stats {
	windows: u32,
	visible: u32,
	titled: u32,
	bad_titles: u32,
}

fn is_nt_desktop(ram: &[u8], l: &NtLayout, phys: usize, w: i32, h: i32) -> bool {
	if phys & 3 != 0 || phys + 0xc0 > ram.len() || (phys & 0xfff) + l.rc_client + 16 > 0x1000 {
		return false;
	}
	let s = r32(ram, phys + l.self_);
	if s < 0x8000_0000 || (s as usize ^ phys) & 0xfff != 0 {
		return false;
	}
	if r16(ram, phys + l.fnid) & FNID_MASK != FNID_DESKTOP || r32(ram, phys) == 0 {
		return false;
	}
	let rc = phys + l.rc_window;
	r32(ram, rc) == 0 && r32(ram, rc + 4) == 0 && r32(ram, rc + 8) as i32 == w && r32(ram, rc + 12) as i32 == h
}

fn walk_nt(ram: &[u8], root: &Root, l: &NtLayout, opts: Options, mut out: Option<&mut Vec<WindowInfo>>, st: &mut Stats) -> bool {
	let p = root.paging;
	let mut seen = HashSet::new();
	let mut foreground = false;
	// explicit stack: (first sibling, parent va, parent hwnd, depth); children follow their
	// parent depth first, as the TS version's recursion emits them
	fn visit(
		ram: &[u8],
		p: Paging,
		l: &NtLayout,
		opts: Options,
		first: u32,
		parent_va: u32,
		parent_hwnd: u32,
		depth: u32,
		seen: &mut HashSet<u32>,
		foreground: &mut bool,
		out: &mut Option<&mut Vec<WindowInfo>>,
		st: &mut Stats,
	) -> bool {
		let mut va = first;
		let mut z = 0;
		while va != 0 {
			if !seen.insert(va) || seen.len() > MAX_WINDOWS {
				return false;
			}
			let rd = |off: usize| v32(ram, p, va.wrapping_add(off as u32)).unwrap_or(0);
			if translate(ram, p, va).is_none() || rd(l.self_) != va || rd(l.parent) != parent_va {
				return false;
			}
			let hwnd = rd(0);
			let style = rd(l.style);
			let ex_style = rd(l.ex_style);
			let state = rd(l.state);
			let visible = style & WS_VISIBLE != 0;
			st.windows += 1;
			if visible {
				st.visible += 1;
			}
			let mut title = String::new();
			let len = rd(l.str_name);
			let max = rd(l.str_name + 4) & 0x7fff_ffff;
			let buf = rd(l.str_name + 8);
			if len > 0 && buf != 0 {
				if len & 1 == 0 && len <= max && len <= 0x10000 {
					match v_utf16(ram, p, buf, len) {
						Some(t) => {
							title = t;
							st.titled += 1;
						}
						None => st.bad_titles += 1,
					}
				} else {
					st.bad_titles += 1;
				}
			}
			let mut class_name = String::new();
			let pcls = rd(l.pcls);
			if pcls != 0 && translate(ram, p, pcls).is_some() {
				if let Some(o) = l.cls_ansi_name {
					if let Some(np) = v32(ram, p, pcls.wrapping_add(o as u32)).filter(|&v| v != 0) {
						class_name = v_ansi(ram, p, np).unwrap_or_default();
					}
				}
				if class_name.is_empty() {
					if let Some(a) = v32(ram, p, pcls.wrapping_add(l.cls_atom as u32)) {
						class_name = format!("#{}", a & 0xffff);
					}
				}
			}
			if let Some(b) = class_name.rfind('!') {
				class_name = class_name[b + 1..].to_string();
			}
			let active = state & STATE_FRAMEON != 0 && visible && !*foreground && depth == 0;
			if active {
				*foreground = true;
			}
			if let Some(list) = out.as_mut() {
				if !opts.visible_only || visible {
					let rc = |o: usize| rd(l.rc_window + o) as i32;
					let owner_va = rd(l.owner);
					let owner = if owner_va != 0 { v32(ram, p, owner_va).unwrap_or(0) } else { 0 };
					list.push(WindowInfo {
						hwnd,
						parent: parent_hwnd,
						owner,
						x: rc(0),
						y: rc(4),
						width: rc(8) - rc(0),
						height: rc(12) - rc(4),
						client_x: rc(16),
						client_y: rc(20),
						client_width: rc(24) - rc(16),
						client_height: rc(28) - rc(20),
						z_order: z,
						depth,
						visible,
						minimized: style & WS_MINIMIZE != 0,
						maximized: style & WS_MAXIMIZE != 0,
						popup: style & WS_POPUP != 0,
						child: style & WS_CHILD != 0,
						active,
						style,
						ex_style,
						title,
						class_name,
					});
				}
			}
			if opts.children {
				let c = rd(l.child);
				if c != 0 && !visit(ram, p, l, opts, c, va, hwnd, depth + 1, seen, foreground, out, st) {
					return false;
				}
			}
			va = rd(l.next);
			z += 1;
		}
		true
	}
	let first = r32(ram, root.desktop_phys + l.child);
	let desk_hwnd = r32(ram, root.desktop_phys);
	visit(
		ram,
		p,
		l,
		opts,
		first,
		root.desktop_va,
		desk_hwnd,
		0,
		&mut seen,
		&mut foreground,
		&mut out,
		st,
	)
}

fn small_link(ram: &[u8], root: &Root, l: &SmallLayout, off: u32, field: u32) -> Option<u32> {
	let va = root.heap_base.wrapping_add(off).wrapping_add(field);
	if l.link == 4 {
		v32(ram, root.paging, va)
	} else {
		v16(ram, root.paging, va).map(u32::from)
	}
}

fn local_heap_string(ram: &[u8], p: Paging, base: u32, off: u32) -> Option<String> {
	if !(8..=0xfff0).contains(&off) {
		return None;
	}
	let prev = v16(ram, p, base.wrapping_add(off - 4))? as u32;
	let next = v16(ram, p, base.wrapping_add(off - 2))? as u32;
	if prev & 1 == 0 || prev & !3 >= off - 4 || next <= off || next - off > 0x400 {
		return None;
	}
	let s = v_ansi(ram, p, base.wrapping_add(off))?;
	if s.len() as u32 >= next - off || s.bytes().any(|c| c < 0x20 || c == 0x7f) {
		return None;
	}
	Some(s)
}

fn atom_name(ram: &[u8], p: Paging, table: Option<u32>, atom: u16) -> String {
	let Some(t) = table.filter(|_| atom >= 0xc000) else {
		return if atom != 0 { format!("#{}", atom) } else { String::new() };
	};
	let at = t.wrapping_add(((atom & 0x3fff) as u32) << 2);
	let Some(n) = v8(ram, p, at.wrapping_add(4)) else {
		return format!("#{}", atom);
	};
	let mut s = String::new();
	for i in 0..n as u32 {
		match v8(ram, p, at.wrapping_add(5 + i)) {
			Some(c) if (0x20..=0x7e).contains(&c) => s.push(c as char),
			_ => return format!("#{}", atom),
		}
	}
	if s.is_empty() {
		format!("#{}", atom)
	} else {
		s
	}
}

fn walk_small(ram: &[u8], root: &Root, l: &SmallLayout, opts: Options, mut out: Option<&mut Vec<WindowInfo>>, st: &mut Stats) -> bool {
	let p = root.paging;
	let at = |off: u32, f: u32| root.heap_base.wrapping_add(off).wrapping_add(f);
	let hwnd_of = |off: u32| match l.hwnd16 {
		Some(f) => match v16(ram, p, at(off, f)) {
			Some(h) if h != 0 => h as u32,
			_ => off,
		},
		None => off,
	};
	let mut seen = HashSet::new();
	let mut foreground = false;
	// (offset to visit, parent offset, parent hwnd, depth, z)
	let mut stack: Vec<(u32, u32, u32, u32, u32)> = Vec::new();
	let desk = root.desktop_va;
	let Some(first) = small_link(ram, root, l, desk, l.child) else {
		return false;
	};
	stack.push((first, desk, hwnd_of(desk), 0, 0));
	while let Some((off, parent, parent_hwnd, depth, z)) = stack.pop() {
		if off == 0 {
			continue;
		}
		if !seen.insert(off) || seen.len() > MAX_WINDOWS {
			return false;
		}
		if small_link(ram, root, l, off, l.parent) != Some(parent) {
			return false;
		}
		let style = v32(ram, p, at(off, l.style)).unwrap_or(0);
		let ex_style = v32(ram, p, at(off, l.ex_style)).unwrap_or(0);
		let flags = v32(ram, p, at(off, l.flags)).unwrap_or(0);
		let visible = style & WS_VISIBLE != 0;
		let hwnd = hwnd_of(off);
		st.windows += 1;
		if visible {
			st.visible += 1;
		}
		if let Some(list) = out.as_mut() {
			if !opts.visible_only || visible {
				let text_off = v16(ram, p, at(off, l.text)).unwrap_or(0) as u32;
				let title = match root.text_base {
					Some(b) if text_off != 0 => local_heap_string(ram, p, b, text_off).unwrap_or_default(),
					_ => String::new(),
				};
				let class_name = if let Some(f) = l.class_atom {
					atom_name(ram, p, root.atom_base, v16(ram, p, at(off, f)).unwrap_or(0))
				} else if let Some(f) = l.class_ptr {
					let cls = v16(ram, p, at(off, f)).unwrap_or(0) as u32;
					if cls != 0 && v16(ram, p, at(cls, 2)) == Some(WIN16_CLASS_MAGIC) {
						atom_name(ram, p, root.atom_base, v16(ram, p, at(cls, 4)).unwrap_or(0))
					} else {
						String::new()
					}
				} else {
					String::new()
				};
				let rc = |f: u32| v16(ram, p, at(off, f)).unwrap_or(0) as i16 as i32;
				let owner = small_link(ram, root, l, off, l.owner).unwrap_or(0);
				let active = flags & STATE_FRAMEON != 0 && visible && !foreground && depth == 0;
				if active {
					foreground = true;
				}
				let wr = l.rc_window;
				let cr = l.rc_client;
				list.push(WindowInfo {
					hwnd,
					parent: parent_hwnd,
					owner: if owner != 0 { hwnd_of(owner) } else { 0 },
					x: rc(wr),
					y: rc(wr + 2),
					width: rc(wr + 4) - rc(wr),
					height: rc(wr + 6) - rc(wr + 2),
					client_x: rc(cr),
					client_y: rc(cr + 2),
					client_width: rc(cr + 4) - rc(cr),
					client_height: rc(cr + 6) - rc(cr + 2),
					z_order: z,
					depth,
					visible,
					minimized: style & WS_MINIMIZE != 0,
					maximized: style & WS_MAXIMIZE != 0,
					popup: style & WS_POPUP != 0,
					child: style & WS_CHILD != 0,
					active,
					style,
					ex_style,
					title,
					class_name,
				});
			}
		}
		let Some(next) = small_link(ram, root, l, off, l.next) else {
			return false;
		};
		// push the sibling first so the children are visited before it
		stack.push((next, parent, parent_hwnd, depth, z + 1));
		if opts.children {
			let Some(c) = small_link(ram, root, l, off, l.child) else {
				return false;
			};
			stack.push((c, off, hwnd, depth + 1, 0));
		}
	}
	true
}

fn stats(ram: &[u8], root: &Root) -> Option<Stats> {
	let mut st = Stats::default();
	let ok = match (small_layout(root.era), nt_layout(root.era)) {
		(Some(l), _) => walk_small(ram, root, l, Options::default(), None, &mut st),
		(None, Some(l)) => walk_nt(ram, root, l, Options::default(), None, &mut st),
		_ => false,
	};
	ok.then_some(st)
}

fn is_small_desktop(ram: &[u8], l: &SmallLayout, phys: usize, w: i32, h: i32) -> bool {
	if phys + 0x60 > ram.len() || (l.link == 4 && (phys & 0xfff) + 0x60 > 0x1000) {
		return false;
	}
	let rd = |o: u32| {
		if l.link == 4 {
			r32(ram, phys + o as usize)
		} else {
			r16(ram, phys + o as usize) as u32
		}
	};
	if rd(l.next) != 0 || rd(l.parent) != 0 || rd(l.owner) != 0 || rd(l.child) == 0 {
		return false;
	}
	if r32(ram, phys + l.style as usize) & WS_VISIBLE == 0 {
		return false;
	}
	[l.rc_window, l.rc_client].iter().all(|&rc| {
		let o = phys + rc as usize;
		r16(ram, o) == 0 && r16(ram, o + 2) == 0 && r16(ram, o + 4) as i32 == w && r16(ram, o + 6) as i32 == h
	})
}

/// first linear page (kernel half first) that maps each physical frame, for one directory
fn reverse_frames(ram: &[u8], p: Paging) -> HashMap<usize, u32> {
	let mut out = HashMap::new();
	let Paging::X86(root) = p else { return out };
	for n in 0..1024usize {
		let j = (n + 512) & 0x3ff;
		let pde = r32(ram, root + j * 4);
		if pde & 1 == 0 || pde & 0x80 != 0 {
			continue;
		}
		let pt = (pde & 0xffff_f000) as usize;
		if pt + 0x1000 > ram.len() {
			continue;
		}
		for i in 0..1024usize {
			let pte = r32(ram, pt + i * 4);
			let f = (pte & 0xffff_f000) as usize;
			if pte & 1 != 0 && f < ram.len() {
				out.entry(f).or_insert(((j << 22) | (i << 12)) as u32);
			}
		}
	}
	out
}

/// every shared-arena linear address that maps phys under a directory that maps itself at
/// 0xFFBFE000, as the Windows 9x memory manager keeps it
fn win9x_mappings(ram: &[u8], phys: usize) -> Vec<(u32, Paging)> {
	let want = (phys & !0xfff) as u32 | 1;
	let mut pts: HashMap<usize, usize> = HashMap::new();
	for_each_nonzero_page(ram, |page_base, page| {
		if pts.len() >= 1024 {
			return;
		}
		for (i, c) in page.chunks_exact(4).enumerate() {
			let v = u32::from_le_bytes([c[0], c[1], c[2], c[3]]);
			if v & 0xffff_f001 == want && pts.len() < 1024 {
				pts.insert(page_base, i);
			}
		}
	});
	let mut out = Vec::new();
	if pts.is_empty() {
		return out;
	}
	for_each_nonzero_page(ram, |page_base, page| {
		if out.len() >= 16 {
			return;
		}
		for (i, c) in page.chunks_exact(4).enumerate() {
			let v = u32::from_le_bytes([c[0], c[1], c[2], c[3]]);
			if v & 1 == 0 || v & 0x80 != 0 {
				continue;
			}
			let Some(&pt_i) = pts.get(&((v & 0xffff_f000) as usize)) else {
				continue;
			};
			let va = ((i << 22) | (pt_i << 12) | (phys & 0xfff)) as u32;
			let p = Paging::X86(page_base);
			if !(0x8000_0000..0xc000_0000).contains(&va) || translate(ram, p, va) != Some(phys) {
				continue;
			}
			if translate(ram, p, WIN9X_PAGEDIR_VA) == Some(page_base) {
				out.push((va, p));
				if out.len() >= 16 {
					return;
				}
			}
		}
	});
	out
}

fn find_text_heap(ram: &[u8], p: Paging, offsets: &[u32]) -> Option<u32> {
	let mut uniq: Vec<u32> = offsets.iter().copied().filter(|o| (8..0xfff0).contains(o)).collect();
	uniq.dedup();
	let mut set = HashSet::new();
	uniq.retain(|o| set.insert(*o));
	let t = *uniq.first()? as usize;
	let need = uniq.len().min(4);
	let rev = if matches!(p, Paging::Flat) {
		None
	} else {
		Some(reverse_frames(ram, p))
	};
	let end = ram.len().saturating_sub(0x200);
	let mut tried = 0;
	let mut found = None;
	for_each_nonzero_page(ram, |page_base, page| {
		if found.is_some() || tried >= 16 || page_base >= end {
			return;
		}
		let start_off = if page_base == 0 { 8 } else { 0 };
		let mut off = start_off;
		while off < page.len() && tried < 16 {
			let x = page_base + off;
			off += 2;
			if x >= end {
				break;
			}
			let c = ram[x];
			if !(0x20..=0x7e).contains(&c) {
				continue;
			}
			let prev = r16(ram, x - 4) as usize;
			if prev & 1 == 0 || prev & !3 >= t - 4 {
				continue;
			}
			let next = r16(ram, x - 2) as usize;
			if next <= t || next - t > 0x400 {
				continue;
			}
			let prev_at = (x - 4).wrapping_sub(t - 4 - (prev & !3));
			if prev_at >= ram.len() || (prev_at ^ x) & !0xfff != 0 || r16(ram, prev_at + 2) as usize != t - 4 {
				continue;
			}
			let len = ram[x..(x + next - t).min(ram.len())].iter().position(|&b| b == 0);
			if len.is_none() {
				continue;
			}
			tried += 1;
			let base = match &rev {
				None => (x - t) as u32,
				Some(r) => match r.get(&(x & !0xfff)) {
					Some(pg) => pg.wrapping_add((x & 0xfff) as u32).wrapping_sub(t as u32),
					None => continue,
				},
			};
			if uniq.iter().filter(|&&o| local_heap_string(ram, p, base, o).is_some()).count() >= need {
				found = Some(base);
				return;
			}
		}
	});
	found
}

fn is_atom_entry(ram: &[u8], p: usize) -> bool {
	let n = ram[p + 4] as usize;
	if !(2..=80).contains(&n) || p + 5 + n > ram.len() {
		return false;
	}
	let usage = r16(ram, p + 2);
	usage != 0 && usage <= 0x1000 && ram[p + 5..p + 5 + n].iter().all(|c| (0x20..=0x7e).contains(c))
}

fn find_atom_table(ram: &[u8], p: Paging, atoms: &[u16]) -> Option<u32> {
	let mut set = HashSet::new();
	let uniq: Vec<u16> = atoms.iter().copied().filter(|&a| a >= 0xc000 && set.insert(a)).collect();
	let h0 = ((*uniq.first()? & 0x3fff) as u32) << 2;
	// random text often passes the entry shape, so all but one atom must resolve
	let allowed_bad = if uniq.len() <= 4 { 0 } else { 1 };
	let rev = if matches!(p, Paging::Flat) {
		None
	} else {
		Some(reverse_frames(ram, p))
	};
	let mut found = None;
	for_each_nonzero_page(ram, |page_base, page| {
		if found.is_some() {
			return;
		}
		let mut off = 0usize;
		while off < page.len() {
			let at = page_base + off;
			off += 2;
			if at + 0x60 >= ram.len() {
				return;
			}
			if !is_atom_entry(ram, at) {
				continue;
			}
			let base = match &rev {
				None => match (at as u32).checked_sub(h0) {
					Some(b) => b,
					None => continue,
				},
				Some(r) => match r.get(&(at & !0xfff)) {
					Some(pg) => pg.wrapping_add((at & 0xfff) as u32).wrapping_sub(h0),
					None => continue,
				},
			};
			let bad = uniq
				.iter()
				.filter(|&&a| match translate(ram, p, base.wrapping_add(((a & 0x3fff) as u32) << 2)) {
					Some(e) if e + 0x60 < ram.len() => !is_atom_entry(ram, e),
					_ => true,
				})
				.count();
			if bad <= allowed_bad {
				found = Some(base);
				return;
			}
		}
	});
	found
}

fn attach_text_heap(ram: &[u8], root: &mut Root) {
	let Some(l) = small_layout(root.era) else {
		return;
	};
	let mut offsets = Vec::new();
	let mut atoms = Vec::new();
	let mut seen = HashSet::new();
	let mut stack = vec![small_link(ram, root, l, root.desktop_va, l.child).unwrap_or(0)];
	while let Some(cur) = stack.pop() {
		if cur == 0 || !seen.insert(cur) || seen.len() > MAX_WINDOWS {
			continue;
		}
		let t = v16(ram, root.paging, root.heap_base.wrapping_add(cur + l.text)).unwrap_or(0);
		if t != 0 {
			offsets.push(t as u32);
		}
		if let Some(f) = l.class_atom {
			let a = v16(ram, root.paging, root.heap_base.wrapping_add(cur + f)).unwrap_or(0);
			if a != 0 {
				atoms.push(a);
			}
		}
		stack.push(small_link(ram, root, l, cur, l.next).unwrap_or(0));
		stack.push(small_link(ram, root, l, cur, l.child).unwrap_or(0));
	}
	root.text_base = find_text_heap(ram, root.paging, &offsets);
	if root.era == Era::Win9x {
		root.atom_base = find_atom_table(ram, root.paging, &atoms);
	}
}

fn scan_small(ram: &[u8], w: i32, h: i32) -> Option<Root> {
	let end = ram.len().saturating_sub(0x60);
	let wh = ((h as u32) << 16) | w as u32;
	let mut found = None;
	for_each_nonzero_page(ram, |page_base, page| {
		if found.is_some() || page_base >= end {
			return;
		}
		let start_off = if page_base == 0 { 0x20 } else { 0 };
		let mut off = start_off;
		while off < page.len() {
			let o = page_base + off;
			off += 2;
			if o >= end {
				return;
			}
			if r16(ram, o + 4) as i32 != w || r16(ram, o + 6) as i32 != h || r32(ram, o) != 0 || r32(ram, o + 8) != 0 || r32(ram, o + 12) != wh
			{
				continue;
			}
			let p9 = o.wrapping_sub(WIN9X.rc_window as usize);
			if p9 < ram.len() && p9 & 3 == 0 && is_small_desktop(ram, &WIN9X, p9, w, h) {
				let s = r32(ram, p9 + WIN9X.self_.unwrap() as usize);
				if s != 0 && s < 0x0100_0000 && (s as usize ^ p9) & 0xfff == 0 {
					for (va, paging) in win9x_mappings(ram, p9) {
						let root = Root {
							era: Era::Win9x,
							desktop_phys: p9,
							desktop_va: s,
							paging,
							heap_base: va.wrapping_sub(s),
							text_base: None,
							atom_base: None,
							width: w,
							height: h,
						};
						if stats(ram, &root).is_some_and(|s| s.windows > 0) {
							found = Some(root);
							return;
						}
					}
				}
			}
			let p16 = o.wrapping_sub(WIN16.rc_window as usize);
			if p16 < ram.len() && is_small_desktop(ram, &WIN16, p16, w, h) {
				let child = r16(ram, p16 + WIN16.child as usize) as usize;
				let mut hwnd = 2;
				while hwnd < 0x10000 && hwnd <= p16 {
					let base = p16 - hwnd;
					let c = base + child;
					if c + 0x40 <= ram.len() && r16(ram, c + WIN16.parent as usize) as usize == hwnd {
						let root = Root {
							era: Era::Win16,
							desktop_phys: p16,
							desktop_va: hwnd as u32,
							paging: Paging::Flat,
							heap_base: base as u32,
							text_base: None,
							atom_base: Some(base as u32),
							width: w,
							height: h,
						};
						let mut st = Stats::default();
						if walk_small(
							ram,
							&root,
							&WIN16,
							Options {
								children: true,
								visible_only: false,
							},
							None,
							&mut st,
						) && st.windows > 1
						{
							found = Some(root);
							return;
						}
					}
					hwnd += 2;
				}
			}
		}
	});
	found
}

/// Finds the guest window list root, from the stock snapshot table first, then by a scan of RAM
/// (about 100 ms on a 256 MiB NT guest; 30 to 600 ms on 9x and 3.1).
pub fn detect(ram: &[u8], width: i32, height: i32, skip_known: bool) -> Option<Root> {
	let (w, h) = (width, height);
	if !(160..=8192).contains(&w) || !(100..=8192).contains(&h) {
		return None;
	}
	if !skip_known {
		for k in &KNOWN {
			let mut root = Root {
				era: k.era,
				desktop_phys: k.phys,
				desktop_va: k.va,
				paging: k.paging,
				heap_base: k.heap_base,
				text_base: k.text_base,
				atom_base: k.atom_base,
				width: w,
				height: h,
			};
			if let Some(l) = nt_layout(k.era) {
				if !is_nt_desktop(ram, l, k.phys, w, h) {
					continue;
				}
				root.desktop_va = r32(ram, k.phys + l.self_);
			}
			if validate(ram, &root) && stats(ram, &root).is_some() {
				return Some(root);
			}
		}
	}
	let mut best: Option<(i64, Root)> = None;
	let mut last: Option<Paging> = None;
	let mut found = 0;
	for_each_nonzero_page(ram, |page_base, page| {
		if found >= 64 {
			return;
		}
		for (idx, chunk) in page.chunks_exact(4).enumerate() {
			if found >= 64 {
				return;
			}
			let v = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
			if v as i32 != w {
				continue;
			}
			let o = page_base + idx * 4;
			if o < 8 || o + 8 > ram.len() || r32(ram, o + 4) as i32 != h || r32(ram, o - 8) != 0 || r32(ram, o - 4) != 0 {
				continue;
			}
			let rc = o - 8;
			for l in &NT_LAYOUTS {
				let Some(phys) = rc.checked_sub(l.rc_window) else {
					continue;
				};
				if !is_nt_desktop(ram, l, phys, w, h) {
					continue;
				}
				found += 1;
				let va = r32(ram, phys + l.self_);
				let paging = match last {
					Some(p) if translate(ram, p, va) == Some(phys) => Some(p),
					_ => derive_paging(ram, va, phys),
				};
				let Some(paging) = paging else { continue };
				last = Some(paging);
				let root = Root {
					era: l.era,
					desktop_phys: phys,
					desktop_va: va,
					paging,
					heap_base: 0,
					text_base: None,
					atom_base: None,
					width: w,
					height: h,
				};
				if let Some(s) = stats(ram, &root) {
					let score = s.visible as i64 * 1000 + s.titled as i64 * 10 + s.windows as i64 - s.bad_titles as i64 * 100;
					if best.as_ref().is_none_or(|(b, _)| score > *b) {
						best = Some((score, root));
					}
				}
			}
		}
	});
	if let Some((_, r)) = best {
		return Some(r);
	}
	let mut root = scan_small(ram, w, h)?;
	attach_text_heap(ram, &mut root);
	Some(root)
}

/// The cached root still points at a desktop of this screen size.
pub fn validate(ram: &[u8], root: &Root) -> bool {
	if let Some(l) = small_layout(root.era) {
		return is_small_desktop(ram, l, root.desktop_phys, root.width, root.height)
			&& translate(ram, root.paging, root.heap_base.wrapping_add(root.desktop_va)) == Some(root.desktop_phys);
	}
	match nt_layout(root.era) {
		Some(l) => {
			is_nt_desktop(ram, l, root.desktop_phys, root.width, root.height)
				&& translate(ram, root.paging, root.desktop_va) == Some(root.desktop_phys)
		}
		None => false,
	}
}

/// The windows front to back; None when the list is caught mid-update (keep the last one).
pub fn enumerate(ram: &[u8], root: &Root, opts: Options) -> Option<Vec<WindowInfo>> {
	let mut out = Vec::new();
	let mut st = Stats::default();
	let ok = match (small_layout(root.era), nt_layout(root.era)) {
		(Some(l), _) => walk_small(ram, root, l, opts, Some(&mut out), &mut st),
		(None, Some(l)) => walk_nt(ram, root, l, opts, Some(&mut out), &mut st),
		_ => false,
	};
	ok.then_some(out)
}

/// Returns the kernel virtual addresses of every input queue (`THREADINFO.pq`) that owns a
/// top-level window on the desktop, or `None` for non-NT eras.
pub fn find_queue_vas(ram: &[u8], root: &Root) -> Option<Vec<u32>> {
	let l = nt_layout(root.era)?;
	let p = root.paging;
	let mut queues = HashSet::new();
	let mut threads = HashSet::new();
	let mut va = get32(ram, root.desktop_phys.saturating_add(l.child))?;
	let mut guard = 0;
	while va != 0 && guard < MAX_WINDOWS {
		guard += 1;
		let Some(phys) = translate(ram, p, va) else {
			break;
		};
		let (Some(pti), Some(rpdesk), Some(next_va)) = (
			get32(ram, phys.saturating_add(l.pti)),
			get32(ram, phys.saturating_add(l.rpdesk)),
			get32(ram, phys.saturating_add(l.next)),
		) else {
			break;
		};
		if pti != 0 && threads.insert(pti) {
			// THREADINFO: ..., ppi, pq, spklActive, pcti, rpdesk: find rpdesk and step back
			let mut off = 0x20;
			while off < 0x100 {
				let Some(v) = v32(ram, p, pti.wrapping_add(off)) else {
					break;
				};
				if v == rpdesk {
					if let Some(pq) = v32(ram, p, pti.wrapping_add(off - l.ti_pq_before_rpdesk as u32)) {
						if pq >= 0x8000_0000 {
							queues.insert(pq);
						}
					}
					break;
				}
				off += 4;
			}
		}
		va = next_va;
	}
	Some(queues.into_iter().collect())
}

/// Returns the physical addresses of every input queue `iCursorLevel` field that owns a
/// top-level window on the desktop, or `None` where the era has no verified queue offset
/// (9x, 3.x).
pub fn find_cursor_level_addrs(ram: &[u8], root: &Root) -> Option<Vec<usize>> {
	let l = nt_layout(root.era)?;
	let qoff = l.q_cursor_level?;
	let p = root.paging;
	let queues = find_queue_vas(ram, root)?;
	let mut addrs = Vec::with_capacity(queues.len());
	for pq in queues {
		let Some(at) = translate(ram, p, pq.wrapping_add(qoff as u32)) else {
			continue;
		};
		if at & 0xfff > 0xffc || at + 4 > ram.len() {
			continue;
		}
		let level = r32(ram, at) as i32;
		if !(-64..=64).contains(&level) {
			continue;
		}
		addrs.push(at);
	}
	Some(addrs)
}

/// Sets the cursor show count of every input queue that owns a top-level window to -1, so
/// win32k stops drawing the guest cursor. Returns the queues written, or None where the era
/// has no verified queue offset (9x, 3.x).
pub fn hide_cursor(ram: &mut [u8], root: &Root) -> Option<usize> {
	let addrs = find_cursor_level_addrs(ram, root)?;
	let mut written = 0;
	for at in addrs {
		let level = r32(ram, at) as i32;
		if level >= 0 {
			ram[at..at + 4].copy_from_slice(&(-1i32).to_le_bytes());
		}
		written += 1;
	}
	Some(written)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn page_is_zero_skips_zero_pages_and_detects_nonzero_bytes() {
		let zero_page = [0u8; PAGE_SIZE];
		assert!(page_is_zero(&zero_page));
		let mut tail_page = [0u8; PAGE_SIZE + 3];
		assert!(page_is_zero(&tail_page));
		tail_page[PAGE_SIZE + 2] = 1;
		assert!(!page_is_zero(&tail_page));
		let mut mid_page = [0u8; PAGE_SIZE];
		mid_page[2049] = 0x42;
		assert!(!page_is_zero(&mid_page));
	}

	#[test]
	fn detect_skips_zero_pages_and_finds_synthetic_nt_desktop() {
		// 2 MiB sparse RAM with one page directory, one page table, and a synthetic NT5.1 desktop.
		let mut ram = vec![0u8; 2 * 1024 * 1024];
		let pd_pa = 0x1000usize;
		let pt_pa = 0x2000usize;
		let desk_pa = 0x10_0400usize;
		let desk_va = 0xbc00_0400u32;
		let child_pa = 0x10_0800usize;
		let child_va = 0xbc00_0800u32;
		let w = 800i32;
		let h = 600i32;

		let put32 = |buf: &mut [u8], o: usize, v: u32| buf[o..o + 4].copy_from_slice(&v.to_le_bytes());
		let put16 = |buf: &mut [u8], o: usize, v: u16| buf[o..o + 2].copy_from_slice(&v.to_le_bytes());

		// Map desk_va and child_va in 2-level x86 paging, plus NT self-map at 0xC0300000.
		put32(&mut ram, pd_pa + ((desk_va >> 22) as usize) * 4, (pt_pa as u32) | 1);
		put32(&mut ram, pd_pa + 0xc00, (pd_pa as u32) | 1);
		put32(&mut ram, pt_pa + (((desk_va >> 12) & 0x3ff) as usize) * 4, (desk_pa as u32 & !0xfff) | 1);

		let l = &NT_LAYOUTS[0]; // NT 5.1
		put32(&mut ram, desk_pa, 0x0001_0010);
		put32(&mut ram, desk_pa + l.self_, desk_va);
		put16(&mut ram, desk_pa + l.fnid, FNID_DESKTOP);
		put32(&mut ram, desk_pa + l.child, child_va);
		put32(&mut ram, desk_pa + l.rc_window + 8, w as u32);
		put32(&mut ram, desk_pa + l.rc_window + 12, h as u32);

		put32(&mut ram, child_pa, 0x0002_0020);
		put32(&mut ram, child_pa + l.self_, child_va);
		put32(&mut ram, child_pa + l.parent, desk_va);
		put32(&mut ram, child_pa + l.style, WS_VISIBLE);

		let root = detect(&ram, w, h, true).expect("detect should find synthetic NT desktop");
		assert_eq!(root.era, Era::Nt51);
		assert_eq!(root.desktop_phys, desk_pa);
		assert_eq!(root.desktop_va, desk_va);
		assert_eq!(root.paging, Paging::X86(pd_pa));
		let wins = enumerate(&ram, &root, Options::default()).expect("enumerate should succeed");
		assert_eq!(wins.len(), 1);
		assert_eq!(wins[0].hwnd, 0x0002_0020);
	}
}
