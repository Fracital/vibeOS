//! `msinfo32.exe`: Windows System Information.
//!
//! Provides the System Summary, Hardware Resources, Components, and Software
//! Environment category tree, search across items, and `.nfo` XML export.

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
    pub root: MsInfoCategory,
    pub selected_category: String,
    pub generated_timestamp: String,
}

impl Default for MsInfo32App {
    fn default() -> Self {
        Self::new()
    }
}

impl MsInfo32App {
    pub fn new() -> Self {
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
                        ("SystemRoot", "C:\\Windows"),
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

        let root = MsInfoCategory::new(
            "System Summary",
            vec![
                ("OS Name", "Microsoft Windows 10 Pro"),
                ("Version", "10.0.19045 Build 19045"),
                ("System Name", "VIBEOS-PC"),
                ("System Type", "x64-based PC"),
                ("Processor", "vibeCPU x86_64, 3200 Mhz, 4 Core(s)"),
                ("BIOS Version/Date", "vibeBIOS 1.0, 2026-01-01"),
                ("Installed Physical Memory (RAM)", "8.00 GB"),
            ],
            vec![hardware_resources, components, software_env],
        );

        Self {
            root,
            selected_category: "System Summary".to_string(),
            generated_timestamp: "2026-12-13T05:00:00Z".to_string(),
        }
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
