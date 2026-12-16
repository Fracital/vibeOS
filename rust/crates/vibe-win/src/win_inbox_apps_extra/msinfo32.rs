//! `msinfo32.exe`: Windows System Information.
//!
//! Provides the System Summary, Hardware Resources, Components, and Software
//! Environment category tree, search across items, `.nfo` XML export,
//! interactive mouse/keyboard navigation, and RGBA32 rendering through
//! `crate::ported::text_render`.

use std::collections::BTreeSet;

use crate::ported::shell_dialogs::WindowsEdition;
use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};

/// Static edition metadata displayed in `msinfo32.exe` System Summary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MsInfoEditionSpec {
    pub edition: WindowsEdition,
    pub os_name: &'static str,
    pub version: &'static str,
    pub system_type: &'static str,
    pub processor: &'static str,
    pub installed_ram: &'static str,
    pub system_root: &'static str,
}

/// Return authentic English `msinfo32.exe` System Summary metadata for `edition`.
pub const fn msinfo_spec_for_edition(edition: WindowsEdition) -> MsInfoEditionSpec {
    match edition {
        WindowsEdition::Win95 => MsInfoEditionSpec {
            edition,
            os_name: "Microsoft Windows 95",
            version: "4.00.950 Build 950",
            system_type: "X86-based PC",
            processor: "vibeCPU x86, 133 Mhz, 1 Core(s)",
            installed_ram: "64.00 MB",
            system_root: r"C:\WINDOWS",
        },
        WindowsEdition::Win98 => MsInfoEditionSpec {
            edition,
            os_name: "Microsoft Windows 98",
            version: "4.10.2222 Build 2222 A",
            system_type: "X86-based PC",
            processor: "vibeCPU x86, 450 Mhz, 1 Core(s)",
            installed_ram: "128.00 MB",
            system_root: r"C:\WINDOWS",
        },
        WindowsEdition::WinMe => MsInfoEditionSpec {
            edition,
            os_name: "Microsoft Windows Millennium Edition",
            version: "4.90.3000 Build 3000",
            system_type: "X86-based PC",
            processor: "vibeCPU x86, 733 Mhz, 1 Core(s)",
            installed_ram: "256.00 MB",
            system_root: r"C:\WINDOWS",
        },
        WindowsEdition::WinNt4 => MsInfoEditionSpec {
            edition,
            os_name: "Microsoft Windows NT Workstation",
            version: "4.0.1381 Service Pack 6 Build 1381",
            system_type: "X86-based PC",
            processor: "vibeCPU x86, 400 Mhz, 1 Core(s)",
            installed_ram: "256.00 MB",
            system_root: r"C:\WINNT",
        },
        WindowsEdition::Win2000 => MsInfoEditionSpec {
            edition,
            os_name: "Microsoft Windows 2000 Professional",
            version: "5.0.2195 Service Pack 4 Build 2195",
            system_type: "X86-based PC",
            processor: "vibeCPU x86, 1000 Mhz, 1 Core(s)",
            installed_ram: "512.00 MB",
            system_root: r"C:\WINNT",
        },
        WindowsEdition::WinXp => MsInfoEditionSpec {
            edition,
            os_name: "Microsoft Windows XP Professional",
            version: "5.1.2600 Service Pack 3 Build 2600",
            system_type: "X86-based PC",
            processor: "vibeCPU x86, 2400 Mhz, 1 Core(s)",
            installed_ram: "512.00 MB",
            system_root: r"C:\WINDOWS",
        },
        WindowsEdition::Win7 => MsInfoEditionSpec {
            edition,
            os_name: "Microsoft Windows 7 Ultimate",
            version: "6.1.7601 Service Pack 1 Build 7601",
            system_type: "x64-based PC",
            processor: "vibeCPU x86_64, 3000 Mhz, 4 Core(s)",
            installed_ram: "4.00 GB",
            system_root: r"C:\Windows",
        },
        WindowsEdition::Win81 => MsInfoEditionSpec {
            edition,
            os_name: "Microsoft Windows 8.1 Pro",
            version: "6.3.9600 Build 9600",
            system_type: "x64-based PC",
            processor: "vibeCPU x86_64, 3200 Mhz, 4 Core(s)",
            installed_ram: "4.00 GB",
            system_root: r"C:\Windows",
        },
        WindowsEdition::Win10 => MsInfoEditionSpec {
            edition,
            os_name: "Microsoft Windows 10 Pro",
            version: "10.0.19045 Build 19045",
            system_type: "x64-based PC",
            processor: "vibeCPU x86_64, 3200 Mhz, 4 Core(s)",
            installed_ram: "8.00 GB",
            system_root: r"C:\Windows",
        },
        WindowsEdition::Win11 => MsInfoEditionSpec {
            edition,
            os_name: "Microsoft Windows 11 Pro",
            version: "10.0.26100 Build 26100",
            system_type: "x64-based PC",
            processor: "vibeCPU x86_64, 3600 Mhz, 4 Core(s)",
            installed_ram: "8.00 GB",
            system_root: r"C:\Windows",
        },
    }
}

/// Default profile identity displayed in System Information.
pub const MSINFO_OWNER_NAME: &str = "Darcy Reed";
pub const MSINFO_OWNER_EMAIL: &str = "darcy.reed@vibeos.local";
pub const MSINFO_USER_PROFILE: &str = r"C:\Users\user";

/// A single Item/Value row in a System Information category.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsInfoEntry {
    pub item: String,
    pub value: String,
}

/// A hierarchical category node in `msinfo32.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsInfoCategory {
    pub name: String,
    pub entries: Vec<MsInfoEntry>,
    pub children: Vec<MsInfoCategory>,
}

impl MsInfoCategory {
    pub fn new(name: &str, entries: Vec<(&str, &str)>, children: Vec<MsInfoCategory>) -> Self {
        Self {
            name: name.to_string(),
            entries: entries
                .into_iter()
                .map(|(k, v)| MsInfoEntry {
                    item: k.to_string(),
                    value: v.to_string(),
                })
                .collect(),
            children,
        }
    }

    pub fn find_category(&self, name: &str) -> Option<&MsInfoCategory> {
        if self.name.eq_ignore_ascii_case(name) {
            return Some(self);
        }
        for child in &self.children {
            if let Some(found) = child.find_category(name) {
                return Some(found);
            }
        }
        None
    }

    fn search_into(&self, query_lower: &str, path: &str, out: &mut Vec<(String, MsInfoEntry)>) {
        let cur_path = if path.is_empty() {
            self.name.clone()
        } else {
            format!("{}\\{}", path, self.name)
        };
        for entry in &self.entries {
            if entry.item.to_ascii_lowercase().contains(query_lower)
                || entry.value.to_ascii_lowercase().contains(query_lower)
            {
                out.push((cur_path.clone(), entry.clone()));
            }
        }
        for child in &self.children {
            child.search_into(query_lower, &cur_path, out);
        }
    }

    fn write_xml(&self, out: &mut String, indent: usize) {
        let pad = " ".repeat(indent);
        out.push_str(&format!(
            "{}<Category name=\"{}\">\n",
            pad,
            xml_escape(&self.name)
        ));
        for entry in &self.entries {
            out.push_str(&format!(
                "{}  <Data><Item><![CDATA[{}]]></Item><Value><![CDATA[{}]]></Value></Data>\n",
                pad, entry.item, entry.value
            ));
        }
        for child in &self.children {
            child.write_xml(out, indent + 2);
        }
        out.push_str(&format!("{}</Category>\n", pad));
    }
}

/// `msinfo32.exe` application state.
#[derive(Debug, Clone)]
pub struct MsInfo32App {
    pub edition: WindowsEdition,
    pub root: MsInfoCategory,
    pub selected_category: String,
    pub generated_timestamp: String,
    pub owner_name: String,
    pub owner_email: String,
    pub user_profile: String,
    pub expanded_nodes: BTreeSet<String>,
    pub selected_entry_index: usize,
    pub search_query: String,
    pub search_focused: bool,
    pub status_message: String,
}

impl Default for MsInfo32App {
    fn default() -> Self {
        Self::new()
    }
}

impl MsInfo32App {
    pub fn new() -> Self {
        Self::for_edition(WindowsEdition::Win10)
    }

    /// Construct an authentic English System Information instance for `edition`.
    pub fn for_edition(edition: WindowsEdition) -> Self {
        let root = build_msinfo_root(edition);
        let item_count = root.entries.len();

        let expanded_nodes = BTreeSet::from([
            "System Summary".to_string(),
            "Hardware Resources".to_string(),
            "Components".to_string(),
            "Software Environment".to_string(),
        ]);

        Self {
            edition,
            root,
            selected_category: "System Summary".to_string(),
            generated_timestamp: "2026-12-13T05:00:00Z".to_string(),
            owner_name: MSINFO_OWNER_NAME.to_string(),
            owner_email: MSINFO_OWNER_EMAIL.to_string(),
            user_profile: MSINFO_USER_PROFILE.to_string(),
            expanded_nodes,
            selected_entry_index: 0,
            search_query: String::new(),
            search_focused: false,
            status_message: format!("System Summary: {} items", item_count),
        }
    }

    pub fn edition(&self) -> WindowsEdition {
        self.edition
    }

    /// Update the active Windows edition and rebuild System Summary metadata.
    pub fn set_edition(&mut self, edition: WindowsEdition) {
        if self.edition == edition {
            return;
        }
        self.edition = edition;
        self.root = build_msinfo_root(edition);
        let count = self.selected_entries().len();
        if self.selected_entry_index >= count {
            self.selected_entry_index = 0;
        }
        self.status_message = format!("{}: {} items", self.selected_category, count);
    }

    /// Selects a category by name if it exists in the tree.
    pub fn select_category(&mut self, name: &str) -> bool {
        if self.root.find_category(name).is_some() {
            self.selected_category = name.to_string();
            true
        } else {
            false
        }
    }

    /// Returns entries for the currently selected category.
    pub fn selected_entries(&self) -> &[MsInfoEntry] {
        self.root
            .find_category(&self.selected_category)
            .map(|c| c.entries.as_slice())
            .unwrap_or(&[])
    }

    /// Searches all categories for matching item names or values.
    pub fn search(&self, query: &str) -> Vec<(String, MsInfoEntry)> {
        let mut results = Vec::new();
        if query.is_empty() {
            return results;
        }
        self.root
            .search_into(&query.to_ascii_lowercase(), "", &mut results);
        results
    }

    /// Exports the full System Information tree as an `.nfo` XML document.
    pub fn export_nfo_xml(&self) -> String {
        let mut out = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
        out.push_str("<MsInfo>\n");
        out.push_str(&format!(
            "  <Metadata><Version>8.0</Version><CreationUTC>{}</CreationUTC></Metadata>\n",
            xml_escape(&self.generated_timestamp)
        ));
        self.root.write_xml(&mut out, 2);
        out.push_str("</MsInfo>\n");
        out
    }

    /// Returns flattened visible tree nodes as `(name, depth, has_children, is_expanded)`.
    pub fn visible_tree_nodes(&self) -> Vec<(String, usize, bool, bool)> {
        let mut out = Vec::new();
        collect_visible_nodes(&self.root, 0, &self.expanded_nodes, &mut out);
        out
    }

    /// Toggles expansion for a tree category node that has children.
    pub fn toggle_node_expanded(&mut self, name: &str) -> bool {
        let Some(cat) = self.root.find_category(name) else {
            return false;
        };
        if cat.children.is_empty() {
            return false;
        }
        if self.expanded_nodes.contains(name) {
            self.expanded_nodes.remove(name);
        } else {
            self.expanded_nodes.insert(name.to_string());
        }
        true
    }

    /// Runs search using the current `search_query` and updates `status_message`.
    pub fn apply_search(&mut self) -> usize {
        if self.search_query.is_empty() {
            let count = self.selected_entries().len();
            self.status_message = format!("{}: {} items", self.selected_category, count);
            return count;
        }
        let hits = self.search(&self.search_query);
        if let Some((path, _)) = hits.first() {
            if let Some(leaf) = path.rsplit('\\').next() {
                self.selected_category = leaf.to_string();
                self.selected_entry_index = 0;
            }
        }
        self.status_message = format!(
            "Search '{}': {} match(es)",
            self.search_query,
            hits.len()
        );
        hits.len()
    }

    /// Handles a mouse click at `(x, y)` inside a `width x height` viewport.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let w = width.max(1) as i32;
        let h = height.max(1) as i32;
        let tree_w = (w / 3).clamp(120, 220).min((w - 120).max(80));
        let content_top = 28;
        let find_bar_y = (h - 50).max(content_top + 60);

        // Bottom Find bar
        if (find_bar_y..find_bar_y + 28).contains(&y) {
            let find_btn_x = w - 146;
            let clear_btn_x = w - 74;
            if (find_btn_x..find_btn_x + 64).contains(&x) {
                self.apply_search();
                return true;
            }
            if (clear_btn_x..clear_btn_x + 64).contains(&x) {
                self.search_query.clear();
                self.search_focused = false;
                self.apply_search();
                return true;
            }
            if (82..find_btn_x - 8).contains(&x) {
                self.search_focused = true;
                return true;
            }
        }

        // Left category tree
        if (0..tree_w).contains(&x) && (content_top..find_bar_y).contains(&y) {
            self.search_focused = false;
            let row_h = 22;
            let idx = ((y - content_top - 4) / row_h) as usize;
            let nodes = self.visible_tree_nodes();
            if let Some((name, depth, has_children, _expanded)) = nodes.get(idx) {
                let glyph_x = 8 + (*depth as i32) * 14;
                if *has_children && (glyph_x..glyph_x + 16).contains(&x) {
                    return self.toggle_node_expanded(name);
                }
                self.selected_category = name.clone();
                self.selected_entry_index = 0;
                let count = self.selected_entries().len();
                self.status_message = format!("{}: {} items", self.selected_category, count);
                return true;
            }
        }

        // Right Item/Value detail pane
        if (tree_w + 2..w).contains(&x) && (content_top + 24..find_bar_y).contains(&y) {
            self.search_focused = false;
            let row_h = 22;
            let idx = ((y - (content_top + 24)) / row_h) as usize;
            let entries_len = self.selected_entries().len();
            if idx < entries_len {
                self.selected_entry_index = idx;
                return true;
            }
        }

        false
    }

    /// Handles a printable character typed into the Find bar when focused.
    pub fn handle_char(&mut self, ch: char) -> bool {
        if !self.search_focused || ch.is_control() || !ch.is_ascii() {
            return false;
        }
        self.search_query.push(ch);
        true
    }

    /// Handles a Win32 virtual key press (`VK_*`).
    pub fn handle_keydown(&mut self, vk: u32) -> bool {
        match vk {
            // VK_TAB: toggle focus between tree and Find box
            0x09 => {
                self.search_focused = !self.search_focused;
                true
            }
            // VK_BACK: delete character in search box
            0x08 => {
                if self.search_focused && !self.search_query.is_empty() {
                    self.search_query.pop();
                    true
                } else {
                    false
                }
            }
            // VK_RETURN: execute search
            0x0D => {
                self.apply_search();
                true
            }
            // VK_UP: move selection up in visible tree
            0x26 => {
                let nodes = self.visible_tree_nodes();
                if let Some(pos) = nodes.iter().position(|n| n.0 == self.selected_category) {
                    if pos > 0 {
                        self.selected_category = nodes[pos - 1].0.clone();
                        self.selected_entry_index = 0;
                        let count = self.selected_entries().len();
                        self.status_message = format!("{}: {} items", self.selected_category, count);
                        return true;
                    }
                }
                false
            }
            // VK_DOWN: move selection down in visible tree
            0x28 => {
                let nodes = self.visible_tree_nodes();
                if let Some(pos) = nodes.iter().position(|n| n.0 == self.selected_category) {
                    if pos + 1 < nodes.len() {
                        self.selected_category = nodes[pos + 1].0.clone();
                        self.selected_entry_index = 0;
                        let count = self.selected_entries().len();
                        self.status_message = format!("{}: {} items", self.selected_category, count);
                        return true;
                    }
                }
                false
            }
            // VK_LEFT: collapse current node
            0x25 => {
                if self.expanded_nodes.remove(&self.selected_category) {
                    true
                } else {
                    false
                }
            }
            // VK_RIGHT: expand current node
            0x27 => {
                let has_children = self
                    .root
                    .find_category(&self.selected_category)
                    .map(|c| !c.children.is_empty())
                    .unwrap_or(false);
                if has_children && self.expanded_nodes.insert(self.selected_category.clone()) {
                    true
                } else {
                    false
                }
            }
            // VK_F5: refresh
            0x74 => {
                self.apply_search();
                true
            }
            _ => false,
        }
    }

    /// Renders System Information (`msinfo32.exe`) into an RGBA32 framebuffer
    /// of exact dimensions `width.max(1) x height.max(1)` using `crate::ported::text_render`.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(1) as usize;
        let h = height.max(1) as usize;
        let mut buf = vec![0u8; w * h * 4];
        let wi = w as i32;
        let hi = h as i32;

        let bg = [0xF0, 0xF0, 0xF0, 0xFF];
        let surface = [0xFF, 0xFF, 0xFF, 0xFF];
        let border = [0xB4, 0xB4, 0xB4, 0xFF];
        let fg = [0x1A, 0x1A, 0x1A, 0xFF];
        let muted = [0x55, 0x55, 0x55, 0xFF];
        let sel_bg = [0xD6, 0xEA, 0xFA, 0xFF];

        fill_rect(&mut buf, w, 0, 0, wi, hi, bg);

        // Top menu / header bar
        fill_rect(&mut buf, w, 0, 0, wi, 26, [0xE6, 0xE6, 0xE6, 0xFF]);
        let title = format!("System Information - {} ({})", self.owner_name, self.owner_email);
        draw_text_rgba32(&mut buf, w, 10, 6, &title, fg, TextStyle::bold(11.0), wi - 10);

        let tree_w = (wi / 3).clamp(120, 220).min((wi - 120).max(80));
        let content_top = 28;
        let find_bar_y = (hi - 50).max(content_top + 60);
        let pane_h = (find_bar_y - content_top - 4).max(40);

        // Left category tree pane
        fill_rect(&mut buf, w, 4, content_top, tree_w - 6, pane_h, surface);
        stroke_rect(&mut buf, w, 4, content_top, tree_w - 6, pane_h, border);

        let nodes = self.visible_tree_nodes();
        for (i, (name, depth, has_children, expanded)) in nodes.iter().enumerate() {
            let ry = content_top + 4 + (i as i32) * 22;
            if ry + 20 > content_top + pane_h {
                break;
            }
            if *name == self.selected_category {
                fill_rect(&mut buf, w, 5, ry, tree_w - 8, 20, sel_bg);
            }
            let indent_x = 8 + (*depth as i32) * 14;
            if *has_children {
                let glyph = if *expanded { "[-]" } else { "[+]" };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    indent_x,
                    ry + 4,
                    glyph,
                    muted,
                    TextStyle::mono(10.0),
                    indent_x + 22,
                );
            }
            let label_x = if *has_children { indent_x + 22 } else { indent_x + 6 };
            draw_text_rgba32(
                &mut buf,
                w,
                label_x,
                ry + 4,
                name,
                fg,
                if *name == self.selected_category {
                    TextStyle::bold(10.5)
                } else {
                    TextStyle::regular(10.5)
                },
                tree_w - 6,
            );
        }

        // Right Item / Value pane
        let right_x = tree_w + 2;
        let right_w = wi - right_x - 4;
        fill_rect(&mut buf, w, right_x, content_top, right_w, pane_h, surface);
        stroke_rect(&mut buf, w, right_x, content_top, right_w, pane_h, border);

        // Column headers
        fill_rect(&mut buf, w, right_x + 1, content_top + 1, right_w - 2, 22, [0xEC, 0xEC, 0xEC, 0xFF]);
        let col_val = right_x + (right_w * 42 / 100).max(110);
        draw_text_rgba32(
            &mut buf,
            w,
            right_x + 8,
            content_top + 5,
            "Item",
            fg,
            TextStyle::bold(10.5),
            col_val - 6,
        );
        draw_text_rgba32(
            &mut buf,
            w,
            col_val + 4,
            content_top + 5,
            "Value",
            fg,
            TextStyle::bold(10.5),
            right_x + right_w - 6,
        );
        fill_rect(&mut buf, w, col_val, content_top + 1, 1, pane_h - 2, [0xDC, 0xDC, 0xDC, 0xFF]);

        let entries = self.selected_entries();
        for (i, entry) in entries.iter().enumerate() {
            let ry = content_top + 24 + (i as i32) * 22;
            if ry + 20 > content_top + pane_h {
                break;
            }
            if i == self.selected_entry_index {
                fill_rect(&mut buf, w, right_x + 1, ry, right_w - 2, 20, sel_bg);
            } else if i % 2 == 1 {
                fill_rect(&mut buf, w, right_x + 1, ry, right_w - 2, 20, [0xF9, 0xF9, 0xF9, 0xFF]);
            }
            draw_text_rgba32(
                &mut buf,
                w,
                right_x + 8,
                ry + 4,
                &entry.item,
                fg,
                TextStyle::regular(10.5),
                col_val - 6,
            );
            draw_text_rgba32(
                &mut buf,
                w,
                col_val + 6,
                ry + 4,
                &entry.value,
                muted,
                TextStyle::regular(10.5),
                right_x + right_w - 6,
            );
        }

        // Bottom Find bar
        draw_text_rgba32(&mut buf, w, 10, find_bar_y + 7, "Find what:", fg, TextStyle::regular(10.5), 80);
        let find_btn_x = wi - 146;
        let box_x = 82;
        let box_w = (find_btn_x - box_x - 8).max(80);
        fill_rect(&mut buf, w, box_x, find_bar_y + 3, box_w, 22, surface);
        stroke_rect(
            &mut buf,
            w,
            box_x,
            find_bar_y + 3,
            box_w,
            22,
            if self.search_focused {
                [0x00, 0x67, 0xC0, 0xFF]
            } else {
                border
            },
        );
        let query_display = if self.search_query.is_empty() && !self.search_focused {
            "Type item or value..."
        } else {
            &self.search_query
        };
        draw_text_rgba32(
            &mut buf,
            w,
            box_x + 6,
            find_bar_y + 8,
            query_display,
            if self.search_query.is_empty() { muted } else { fg },
            TextStyle::regular(10.5),
            box_x + box_w - 6,
        );
        draw_button(&mut buf, w, find_btn_x, find_bar_y + 2, 64, 24, "Find", fg);
        draw_button(&mut buf, w, wi - 74, find_bar_y + 2, 64, 24, "Clear", fg);

        // Status bar
        fill_rect(&mut buf, w, 0, hi - 18, wi, 18, [0xE4, 0xE4, 0xE4, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            10,
            hi - 15,
            &self.status_message,
            muted,
            TextStyle::regular(10.0),
            wi - 10,
        );

        buf
    }
}

fn build_msinfo_root(edition: WindowsEdition) -> MsInfoCategory {
    let spec = msinfo_spec_for_edition(edition);
    let hardware_resources = MsInfoCategory::new(
        "Hardware Resources",
        vec![],
        vec![
            MsInfoCategory::new(
                "IRQs",
                vec![
                    ("IRQ 0", "System timer"),
                    ("IRQ 1", "Standard PS/2 Keyboard"),
                    ("IRQ 14", "Primary IDE Channel"),
                ],
                vec![],
            ),
            MsInfoCategory::new(
                "Memory",
                vec![
                    ("0x000A0000-0x000BFFFF", "PCI Express Root Complex"),
                    ("0xE0000000-0xEFFFFFFF", "Standard VGA Graphics Adapter"),
                ],
                vec![],
            ),
        ],
    );

    let components = MsInfoCategory::new(
        "Components",
        vec![],
        vec![
            MsInfoCategory::new(
                "Display",
                vec![
                    ("Name", "vibeOS Virtual Display Adapter"),
                    ("Adapter RAM", "256.00 MB (268,435,456 bytes)"),
                    ("Resolution", "1920 x 1080 x 60 hertz"),
                ],
                vec![],
            ),
            MsInfoCategory::new(
                "Network",
                vec![
                    ("Adapter Type", "Ethernet 802.3"),
                    ("IP Address", "10.0.2.15"),
                ],
                vec![],
            ),
            MsInfoCategory::new(
                "Storage",
                vec![
                    ("Drive", "C:"),
                    ("File System", "NTFS"),
                    ("Size", "128.00 GB"),
                ],
                vec![],
            ),
        ],
    );

    let software_env = MsInfoCategory::new(
        "Software Environment",
        vec![],
        vec![
            MsInfoCategory::new(
                "System Drivers",
                vec![
                    ("acpi", "Microsoft ACPI Driver (Running)"),
                    ("ntfs", "NT File System Driver (Running)"),
                ],
                vec![],
            ),
            MsInfoCategory::new(
                "Environment Variables",
                vec![
                    ("OS", "Windows_NT"),
                    ("SystemRoot", spec.system_root),
                    ("USERNAME", MSINFO_OWNER_NAME),
                    ("USERPROFILE", MSINFO_USER_PROFILE),
                    ("EMAIL", MSINFO_OWNER_EMAIL),
                    ("NUMBER_OF_PROCESSORS", "4"),
                ],
                vec![],
            ),
            MsInfoCategory::new(
                "Services",
                vec![
                    ("EventLog", "Running (Auto)"),
                    ("PlugPlay", "Running (Manual)"),
                ],
                vec![],
            ),
        ],
    );

    MsInfoCategory::new(
        "System Summary",
        vec![
            ("OS Name", spec.os_name),
            ("Version", spec.version),
            ("OS Manufacturer", "Microsoft Corporation"),
            ("System Name", "VIBEOS-PC"),
            ("System Manufacturer", "vibeOS"),
            ("System Model", "vibeBox x86"),
            ("System Type", spec.system_type),
            ("Processor", spec.processor),
            ("BIOS Version/Date", "vibeBIOS 1.0, 2026-01-01"),
            ("Installed Physical Memory (RAM)", spec.installed_ram),
            ("User Name", r"VIBEOS-PC\Darcy Reed"),
            ("Registered Owner", MSINFO_OWNER_NAME),
            ("Registered Email", MSINFO_OWNER_EMAIL),
            ("User Profile", MSINFO_USER_PROFILE),
        ],
        vec![hardware_resources, components, software_env],
    )
}

fn collect_visible_nodes(
    node: &MsInfoCategory,
    depth: usize,
    expanded: &BTreeSet<String>,
    out: &mut Vec<(String, usize, bool, bool)>,
) {
    let has_children = !node.children.is_empty();
    let is_expanded = expanded.contains(&node.name);
    out.push((node.name.clone(), depth, has_children, is_expanded));
    if has_children && is_expanded {
        for child in &node.children {
            collect_visible_nodes(child, depth + 1, expanded, out);
        }
    }
}

fn fill_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    if w <= 0 || h <= 0 || stride_px == 0 {
        return;
    }
    let height_px = buf.len() / (stride_px * 4);
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + w).min(stride_px as i32).max(0) as usize;
    let y1 = (y + h).min(height_px as i32).max(0) as usize;
    for py in y0..y1 {
        let row = py * stride_px * 4;
        for px in x0..x1 {
            let off = row + px * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn stroke_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    fill_rect(buf, stride_px, x, y, w, 1, rgba);
    fill_rect(buf, stride_px, x, y + h - 1, w, 1, rgba);
    fill_rect(buf, stride_px, x, y, 1, h, rgba);
    fill_rect(buf, stride_px, x + w - 1, y, 1, h, rgba);
}

fn draw_button(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    fg: [u8; 4],
) {
    fill_rect(buf, stride_px, x, y, w, h, [0xE1, 0xE1, 0xE1, 0xFF]);
    stroke_rect(buf, stride_px, x, y, w, h, [0xAD, 0xAD, 0xAD, 0xFF]);
    let tw = measure_text_px(label, TextStyle::regular(10.5));
    let tx = x + ((w - tw) / 2).max(4);
    draw_text_rgba32(buf, stride_px, tx, y + 5, label, fg, TextStyle::regular(10.5), x + w - 4);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn msinfo32_interactive_tree_search_identity_and_host_text_renderer() {
        use crate::ported::text_render::install_host_text_renderer;
        use std::cell::Cell;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut app = MsInfo32App::new();
        assert_eq!(app.owner_name, "Darcy Reed");
        assert_eq!(app.owner_email, "darcy.reed@vibeos.local");
        assert_eq!(app.user_profile, r"C:\Users\user");
        assert!(!app.search("Darcy Reed").is_empty());
        assert!(!app.search("darcy.reed@vibeos.local").is_empty());
        assert!(!app.search(r"C:\Users\user").is_empty());

        let w = 640u32;
        let h = 420u32;
        let fb_initial = app.render_rgba32(w, h);

        // Keyboard down navigates tree to Hardware Resources, then down to IRQs
        assert!(app.handle_keydown(0x28));
        assert_eq!(app.selected_category, "Hardware Resources");
        assert!(app.handle_keydown(0x28));
        assert_eq!(app.selected_category, "IRQs");
        let fb_irqs = app.render_rgba32(w, h);
        assert_ne!(fb_initial, fb_irqs);

        // Mouse click on Hardware Resources expander collapses its children
        let nodes_before = app.visible_tree_nodes().len();
        assert!(app.handle_mouse_click(26, 28 + 4 + 22 + 8, w, h));
        assert!(app.visible_tree_nodes().len() < nodes_before);
        let fb_collapsed = app.render_rgba32(w, h);
        assert_ne!(fb_irqs, fb_collapsed);

        // Focus search bar via VK_TAB, type "Display", press Enter -> jumps to Display
        assert!(app.handle_keydown(0x09));
        assert!(app.search_focused);
        for ch in "Display".chars() {
            assert!(app.handle_char(ch));
        }
        assert!(app.handle_keydown(0x0D));
        assert_eq!(app.selected_category, "Display");
        let fb_searched = app.render_rgba32(w, h);
        assert_ne!(fb_collapsed, fb_searched);

        // Host TrueType text renderer draw and measure callbacks fire
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(w, h);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }

    #[test]
    fn msinfo32_all_editions_english_system_summary_and_exact_rgba32_dims() {
        let mut rendered_editions = Vec::new();
        for edition in WindowsEdition::ALL {
            let app = MsInfo32App::for_edition(edition);
            assert_eq!(app.edition(), edition);
            let spec = msinfo_spec_for_edition(edition);
            let entries = app.selected_entries();

            let find_val = |item: &str| -> &str {
                entries
                    .iter()
                    .find(|e| e.item == item)
                    .map(|e| e.value.as_str())
                    .unwrap_or_else(|| panic!("missing '{}' for {:?}", item, edition))
            };

            assert_eq!(find_val("OS Name"), spec.os_name);
            assert_eq!(find_val("Version"), spec.version);
            assert_eq!(find_val("OS Manufacturer"), "Microsoft Corporation");
            assert_eq!(find_val("System Name"), "VIBEOS-PC");
            assert_eq!(find_val("System Manufacturer"), "vibeOS");
            assert_eq!(find_val("System Model"), "vibeBox x86");
            assert_eq!(find_val("Processor"), spec.processor);
            assert_eq!(find_val("BIOS Version/Date"), "vibeBIOS 1.0, 2026-01-01");
            assert_eq!(find_val("Installed Physical Memory (RAM)"), spec.installed_ram);

            // Ensure zero Spanish dxdiag strings leak into System Information.
            let xml = app.export_nfo_xml();
            assert!(!xml.contains("Esta herramienta"));
            assert!(!xml.contains("Idioma"));
            assert!(!xml.contains("Sistema operativo"));

            // Exact framebuffer dimensions at both compact and standard window sizes.
            let compact = app.render_rgba32(460, 310);
            assert_eq!(compact.len(), 460 * 310 * 4);
            let standard = app.render_rgba32(640, 420);
            assert_eq!(standard.len(), 640 * 420 * 4);
            rendered_editions.push((edition, standard));
        }

        // Distinct editions render distinct System Summary frames.
        let xp = &rendered_editions
            .iter()
            .find(|(e, _)| *e == WindowsEdition::WinXp)
            .unwrap()
            .1;
        let win11 = &rendered_editions
            .iter()
            .find(|(e, _)| *e == WindowsEdition::Win11)
            .unwrap()
            .1;
        assert_ne!(xp, win11);
    }
}

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}
