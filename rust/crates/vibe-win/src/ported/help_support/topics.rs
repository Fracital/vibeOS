//! Authentic Windows Help and Support topic catalog, index entries, and live search.
//!
//! PORT-REF: helpctr.exe:content/systempages/panels/topics.htm:g_oTaxonomy
//! PORT-REF: helpctr.exe:shell/binarybehaviors/behav_tree.cpp:CPCHBehavior_TREE
//! PORT-REF: hh.exe:hhctrl/toc.cpp:CHtmlHelpToc

/// A top-level category in the classic HTML Help topic tree and modern Browse view.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HelpCategory {
    pub id: &'static str,
    pub title: &'static str,
    pub short_desc: &'static str,
    pub modern_title: &'static str,
}

/// A full Help article with body paragraphs and clickable cross-links.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HelpTopic {
    pub id: &'static str,
    pub category_id: &'static str,
    pub title: &'static str,
    pub summary: &'static str,
    pub keywords: &'static [&'static str],
    pub paragraphs: &'static [&'static str],
    pub see_also: &'static [&'static str],
}

/// An alphabetical index entry linking a keyword phrase to a topic.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IndexEntry {
    pub keyword: &'static str,
    pub topic_id: &'static str,
}

/// A task link shown in the right column of Windows XP Help and Support Center.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct XpHomeTask {
    pub label: &'static str,
    pub topic_id: &'static str,
}

/// Ranked live search result returned by `search_topics`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchHit {
    pub topic_id: &'static str,
    pub title: &'static str,
    pub category_title: &'static str,
    pub snippet: &'static str,
    pub score: u32,
}

/// Six core topic categories shared across classic HTML Help, XP, and Modern Help.
pub const HELP_CATEGORIES: &[HelpCategory] = &[
    HelpCategory {
        id: "getting_started",
        title: "Getting Started",
        short_desc: "Learn the desktop, Start menu, taskbar, and keyboard shortcuts.",
        modern_title: "Get started with Windows",
    },
    HelpCategory {
        id: "windows_explorer",
        title: "Using Windows Explorer",
        short_desc: "Browse folders, copy or rename files, and search your drives.",
        modern_title: "Files and folders",
    },
    HelpCategory {
        id: "control_panel",
        title: "Control Panel",
        short_desc: "Adjust display, sound, user accounts, and system settings.",
        modern_title: "Control Panel and settings",
    },
    HelpCategory {
        id: "command_prompt",
        title: "Command Prompt",
        short_desc: "Run console utilities, batch scripts, and diagnostic commands.",
        modern_title: "Command Prompt and tools",
    },
    HelpCategory {
        id: "networking",
        title: "Networking",
        short_desc: "Configure adapters, TCP/IP, shared folders, and Internet access.",
        modern_title: "Network and Internet",
    },
    HelpCategory {
        id: "troubleshooting",
        title: "Troubleshooting",
        short_desc: "Diagnose startup issues, restore system state, and recover apps.",
        modern_title: "Troubleshooting and recovery",
    },
];

/// Windows XP Help and Support Center right-column "Ask for assistance" items.
pub const XP_ASSISTANCE_TASKS: &[XpHomeTask] = &[
    XpHomeTask {
        label: "Invite a friend to connect to your computer with Remote Assistance",
        topic_id: "remote_assistance",
    },
    XpHomeTask {
        label: "Get support, or find information in Windows XP newsgroups",
        topic_id: "network_diagnostics",
    },
    XpHomeTask {
        label: "Go to a Windows Web site forum",
        topic_id: "internet_connection",
    },
];

/// Windows XP Help and Support Center right-column "Pick a task" items.
pub const XP_PICK_A_TASK_ITEMS: &[XpHomeTask] = &[
    XpHomeTask {
        label: "Keep your computer up-to-date with Windows Update",
        topic_id: "windows_update",
    },
    XpHomeTask {
        label: "Find compatible hardware and software for Windows XP",
        topic_id: "device_and_drivers",
    },
    XpHomeTask {
        label: "Undo changes to your computer with System Restore",
        topic_id: "system_restore",
    },
    XpHomeTask {
        label: "Use Tools to view your computer information and diagnose problems",
        topic_id: "cmd_basics",
    },
];

/// Complete catalog of Windows Help and Support articles.
pub const HELP_TOPICS: &[HelpTopic] = &[
    HelpTopic {
        id: "welcome_windows",
        category_id: "getting_started",
        title: "Welcome to Windows Help",
        summary: "Overview of the desktop, Start menu, taskbar, and window controls.",
        keywords: &["welcome", "desktop", "start", "taskbar", "windows", "tour"],
        paragraphs: &[
            "Windows organizes your programs, documents, and settings on the desktop. Click the Start button on the taskbar to launch applications, open recent documents, or change system preferences.",
            "Every application opens in a resizable window with Minimize, Maximize, and Close buttons on the top right corner of the title bar. Drag the title bar to move a window, or drag any border to resize it.",
            "Press F1 in most Windows programs to open Help and Support for the active task.",
        ],
        see_also: &["keyboard_shortcuts", "explorer_basics", "control_panel_overview"],
    },
    HelpTopic {
        id: "keyboard_shortcuts",
        category_id: "getting_started",
        title: "Windows Keyboard Shortcuts",
        summary: "Common keyboard combinations for switching windows, editing, and navigation.",
        keywords: &["keyboard", "shortcuts", "hotkeys", "alt", "ctrl", "copy", "paste"],
        paragraphs: &[
            "Press Alt+Tab to switch between open windows, or Alt+F4 to close the active window. Press Ctrl+Esc or the Windows key to open the Start menu.",
            "Inside documents and text fields, use Ctrl+C to copy, Ctrl+X to cut, Ctrl+V to paste, and Ctrl+Z to undo the last edit. Press F2 in Windows Explorer to rename the selected file or folder.",
            "Press Alt+Left Arrow to go back and Alt+Right Arrow to go forward in Help and Support or Windows Explorer.",
        ],
        see_also: &["welcome_windows", "explorer_basics", "cmd_basics"],
    },
    HelpTopic {
        id: "explorer_basics",
        category_id: "windows_explorer",
        title: "Navigating Files and Folders",
        summary: "Use Windows Explorer to browse drives, view folder trees, and switch view modes.",
        keywords: &["explorer", "files", "folders", "drives", "browse", "tree", "view"],
        paragraphs: &[
            "Windows Explorer displays your drives and folders in a hierarchical tree on the left and the selected folder's contents on the right.",
            "Double-click any folder to open it, or click the Up button on the toolbar to move to the parent folder. Use the View menu to switch between Large Icons, Small Icons, List, and Details.",
            "Right-click any file or folder to open its context menu for Open, Copy, Cut, Rename, Delete, and Properties.",
        ],
        see_also: &["file_operations", "welcome_windows", "cmd_file_commands"],
    },
    HelpTopic {
        id: "file_operations",
        category_id: "windows_explorer",
        title: "Copying, Moving, and Deleting Files",
        summary: "Manage files safely using drag-and-drop, clipboard commands, and the Recycle Bin.",
        keywords: &["copy", "move", "delete", "rename", "recycle", "bin", "clipboard"],
        paragraphs: &[
            "To copy a file, select it in Windows Explorer, press Ctrl+C, open the destination folder, and press Ctrl+V. To move a file instead of copying it, press Ctrl+X before pasting.",
            "Press Delete to send selected files to the Recycle Bin. Items in the Recycle Bin can be restored until you choose Empty Recycle Bin.",
            "Hold Shift while pressing Delete to permanently remove a file without moving it to the Recycle Bin.",
        ],
        see_also: &["explorer_basics", "keyboard_shortcuts", "system_restore"],
    },
    HelpTopic {
        id: "control_panel_overview",
        category_id: "control_panel",
        title: "Using Control Panel",
        summary: "Change hardware, appearance, date and time, and user account settings.",
        keywords: &["control", "panel", "settings", "applets", "configuration", "system"],
        paragraphs: &[
            "Control Panel collects system configuration applets in one place. Open it from the Start menu to customize display resolution, sound devices, network adapters, and regional formats.",
            "In Windows XP and later, Control Panel offers both Category View for common tasks and Classic or Icon View to list every applet directly.",
            "Administrative settings such as User Accounts, System Properties, and Add or Remove Programs may require administrator privileges.",
        ],
        see_also: &["display_settings", "windows_update", "device_and_drivers"],
    },
    HelpTopic {
        id: "display_settings",
        category_id: "control_panel",
        title: "Changing Display and Personalization",
        summary: "Adjust desktop wallpaper, themes, screen resolution, and color depth.",
        keywords: &["display", "wallpaper", "theme", "resolution", "colors", "personalization"],
        paragraphs: &[
            "Right-click an empty area of the desktop and choose Properties (or Personalize on Windows 7 and later) to configure your visual theme, desktop background, and screen saver.",
            "On the Settings tab, move the Screen resolution slider to match your monitor's native pixel dimensions and select 32-bit True Color for crisp icons and gradients.",
            "Click Apply to preview changes immediately. If the display becomes unreadable, wait 15 seconds for Windows to revert automatically.",
        ],
        see_also: &["control_panel_overview", "welcome_windows", "device_and_drivers"],
    },
    HelpTopic {
        id: "windows_update",
        category_id: "control_panel",
        title: "Keeping Windows Up to Date",
        summary: "Install security patches, service packs, and hardware driver updates.",
        keywords: &["update", "patch", "security", "service", "pack", "automatic"],
        paragraphs: &[
            "Windows Update checks for critical security fixes, stability rollups, and updated device drivers for your Windows edition.",
            "Enable Automatic Updates in Control Panel so important patches download in the background and install on a predictable schedule.",
            "Before installing a major service pack or driver package, create a System Restore checkpoint so you can roll back if needed.",
        ],
        see_also: &["system_restore", "control_panel_overview", "internet_connection"],
    },
    HelpTopic {
        id: "cmd_basics",
        category_id: "command_prompt",
        title: "Command Prompt Reference",
        summary: "Open cmd.exe and run essential built-in console commands.",
        keywords: &["cmd", "command", "prompt", "console", "shell", "terminal", "help"],
        paragraphs: &[
            "Open Command Prompt from Start > Programs > Accessories > Command Prompt, or open the Run dialog (Win+R) and type cmd.",
            "Type HELP to list built-in commands, or append /? to any command (for example, DIR /? or XCOPY /?) to view its switches and syntax.",
            "Use Up and Down Arrow keys to recall earlier commands in the current session, and type EXIT to close the console window.",
        ],
        see_also: &["cmd_file_commands", "network_diagnostics", "keyboard_shortcuts"],
    },
    HelpTopic {
        id: "cmd_file_commands",
        category_id: "command_prompt",
        title: "Managing Files from the Command Line",
        summary: "Use DIR, CD, COPY, MOVE, MKDIR, and DEL in Command Prompt.",
        keywords: &["dir", "cd", "copy", "move", "mkdir", "del", "xcopy", "batch"],
        paragraphs: &[
            "Use DIR to display files and subdirectories in the current folder, and CD <folder> to change directories. Type CD .. to move up one level.",
            "Use MKDIR <name> to create a folder, COPY <src> <dst> to duplicate files, MOVE <src> <dst> to relocate files, and DEL <file> to remove files.",
            "Wrap any path that contains spaces in double quotes, such as CD \"C:\\Program Files\".",
        ],
        see_also: &["cmd_basics", "explorer_basics", "file_operations"],
    },
    HelpTopic {
        id: "internet_connection",
        category_id: "networking",
        title: "Connecting to the Internet and Local Networks",
        summary: "Configure Ethernet, Wi-Fi, IP addressing, and DNS settings.",
        keywords: &["network", "internet", "tcpip", "ip", "dns", "ethernet", "wifi", "dhcp"],
        paragraphs: &[
            "Open Network Connections in Control Panel to inspect active LAN or wireless adapters. By default, Windows obtains an IP address and DNS server automatically via DHCP.",
            "To assign a static address, open the adapter's Properties, select Internet Protocol (TCP/IP), and enter your IP address, subnet mask, default gateway, and preferred DNS server.",
            "If web pages fail to load while local addresses respond, verify your DNS server configuration and proxy settings in Internet Options.",
        ],
        see_also: &["network_diagnostics", "remote_assistance", "control_panel_overview"],
    },
    HelpTopic {
        id: "network_diagnostics",
        category_id: "networking",
        title: "Diagnosing Network Problems",
        summary: "Test connectivity with ipconfig, ping, tracert, and netstat.",
        keywords: &["ipconfig", "ping", "tracert", "netstat", "dns", "troubleshoot", "network"],
        paragraphs: &[
            "Run ipconfig /all in Command Prompt to verify that your network adapter has a valid IPv4 address, default gateway, and DNS server.",
            "Use ping 127.0.0.1 to verify the local TCP/IP stack, then ping your default gateway and a remote hostname to isolate where packets stop.",
            "Run ipconfig /flushdns to clear stale DNS cache entries, or ipconfig /renew to request a fresh DHCP lease.",
        ],
        see_also: &["internet_connection", "cmd_basics", "app_not_responding"],
    },
    HelpTopic {
        id: "remote_assistance",
        category_id: "networking",
        title: "Using Remote Assistance",
        summary: "Invite a trusted helper to view your screen and diagnose issues.",
        keywords: &["remote", "assistance", "support", "invite", "helper", "screen"],
        paragraphs: &[
            "Remote Assistance allows a trusted friend or support technician to view your desktop over the network and help resolve problems.",
            "Send an invitation with a time limit and password. You stay in control at all times and can press Esc to disconnect the helper immediately.",
            "Verify that Remote Assistance is enabled on the Remote tab of System Properties before sending an invitation.",
        ],
        see_also: &["internet_connection", "network_diagnostics", "system_restore"],
    },
    HelpTopic {
        id: "system_restore",
        category_id: "troubleshooting",
        title: "Undoing Changes with System Restore",
        summary: "Roll back system files and registry settings to an earlier restore point.",
        keywords: &["restore", "recovery", "rollback", "checkpoint", "registry", "undo"],
        paragraphs: &[
            "System Restore monitors core Windows system files and registry keys, creating restore points automatically before driver or software installations.",
            "If your computer becomes unstable after an update, run System Restore and select a restore point dated before the problem began.",
            "System Restore does not delete personal documents, email, or browser favorites stored in your profile folders.",
        ],
        see_also: &["device_and_drivers", "app_not_responding", "windows_update"],
    },
    HelpTopic {
        id: "device_and_drivers",
        category_id: "troubleshooting",
        title: "Resolving Hardware and Driver Issues",
        summary: "Inspect Device Manager, roll back faulty drivers, and check compatibility.",
        keywords: &["device", "manager", "driver", "hardware", "compatible", "rollback"],
        paragraphs: &[
            "Open Device Manager from System Properties to review installed hardware. A yellow exclamation mark indicates a missing or conflicting driver.",
            "Open the device's Properties dialog and check the Device status box for error codes. Use Roll Back Driver if a recent driver update introduced instability.",
            "Always install signed drivers matching your exact Windows architecture and edition.",
        ],
        see_also: &["system_restore", "control_panel_overview", "display_settings"],
    },
    HelpTopic {
        id: "app_not_responding",
        category_id: "troubleshooting",
        title: "Recovering Unresponsive Programs",
        summary: "Use Task Manager to inspect CPU usage and end hung applications.",
        keywords: &["task", "manager", "hang", "freeze", "crash", "cpu", "process", "end"],
        paragraphs: &[
            "If a program stops responding to mouse or keyboard input, press Ctrl+Shift+Esc (or Ctrl+Alt+Del and choose Task Manager) to open Windows Task Manager.",
            "On the Applications tab, select the unresponsive task and click End Task. If the process remains stuck, switch to the Processes tab and end the executable directly.",
            "Check the Performance tab to see whether high CPU or memory usage is slowing down the rest of the desktop.",
        ],
        see_also: &["system_restore", "cmd_basics", "network_diagnostics"],
    },
];

/// Sorted alphabetical index entries for classic HTML Help Index tab and XP Index view.
pub const INDEX_ENTRIES: &[IndexEntry] = &[
    IndexEntry { keyword: "Automatic Updates", topic_id: "windows_update" },
    IndexEntry { keyword: "Command Prompt (cmd.exe)", topic_id: "cmd_basics" },
    IndexEntry { keyword: "Control Panel overview", topic_id: "control_panel_overview" },
    IndexEntry { keyword: "Copying and moving files", topic_id: "file_operations" },
    IndexEntry { keyword: "Desktop and Start menu", topic_id: "welcome_windows" },
    IndexEntry { keyword: "Device Manager and drivers", topic_id: "device_and_drivers" },
    IndexEntry { keyword: "DIR, COPY, and DEL commands", topic_id: "cmd_file_commands" },
    IndexEntry { keyword: "Display resolution and themes", topic_id: "display_settings" },
    IndexEntry { keyword: "Hardware compatibility", topic_id: "device_and_drivers" },
    IndexEntry { keyword: "Internet connection setup", topic_id: "internet_connection" },
    IndexEntry { keyword: "IPCONFIG and PING tools", topic_id: "network_diagnostics" },
    IndexEntry { keyword: "Keyboard shortcuts", topic_id: "keyboard_shortcuts" },
    IndexEntry { keyword: "Networking and TCP/IP", topic_id: "internet_connection" },
    IndexEntry { keyword: "Recycle Bin", topic_id: "file_operations" },
    IndexEntry { keyword: "Remote Assistance", topic_id: "remote_assistance" },
    IndexEntry { keyword: "System Restore checkpoints", topic_id: "system_restore" },
    IndexEntry { keyword: "Task Manager (unresponsive apps)", topic_id: "app_not_responding" },
    IndexEntry { keyword: "Windows Explorer", topic_id: "explorer_basics" },
    IndexEntry { keyword: "Windows Update", topic_id: "windows_update" },
];

/// Look up a category by its slug ID.
pub fn find_category(id: &str) -> Option<&'static HelpCategory> {
    HELP_CATEGORIES.iter().find(|cat| cat.id == id)
}

/// Look up a help article by its slug ID.
pub fn find_topic(id: &str) -> Option<&'static HelpTopic> {
    HELP_TOPICS.iter().find(|topic| topic.id == id)
}

/// Return all help articles belonging to a given category ID.
pub fn topics_in_category(category_id: &str) -> Vec<&'static HelpTopic> {
    HELP_TOPICS
        .iter()
        .filter(|topic| topic.category_id == category_id)
        .collect()
}

/// Return index entries whose keyword contains the case-insensitive filter string.
pub fn filter_index_entries(filter: &str) -> Vec<&'static IndexEntry> {
    let trimmed = filter.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return INDEX_ENTRIES.iter().collect();
    }
    INDEX_ENTRIES
        .iter()
        .filter(|entry| entry.keyword.to_ascii_lowercase().contains(&trimmed))
        .collect()
}

/// Live keyword search across all help articles (title, keywords, summary, and body).
pub fn search_topics(query: &str) -> Vec<SearchHit> {
    let terms: Vec<String> = query
        .split_whitespace()
        .map(|part| part.to_ascii_lowercase())
        .filter(|part| !part.is_empty())
        .collect();
    if terms.is_empty() {
        return Vec::new();
    }

    let mut hits = Vec::new();
    for topic in HELP_TOPICS {
        let title_lc = topic.title.to_ascii_lowercase();
        let summary_lc = topic.summary.to_ascii_lowercase();
        let cat_title = find_category(topic.category_id)
            .map(|c| c.title)
            .unwrap_or("Windows Help");
        let cat_lc = cat_title.to_ascii_lowercase();

        let mut total_score = 0u32;
        let mut matched_all = true;
        let mut snippet: &'static str = topic.summary;

        for term in &terms {
            let mut term_score = 0u32;
            if title_lc.contains(term.as_str()) {
                term_score += 40;
            }
            if cat_lc.contains(term.as_str()) {
                term_score += 15;
            }
            for kw in topic.keywords {
                let kw_lc = kw.to_ascii_lowercase();
                if kw_lc == *term {
                    term_score += 35;
                } else if kw_lc.contains(term.as_str()) {
                    term_score += 20;
                }
            }
            if summary_lc.contains(term.as_str()) {
                term_score += 18;
            }
            for para in topic.paragraphs {
                if para.to_ascii_lowercase().contains(term.as_str()) {
                    term_score += 10;
                    if snippet == topic.summary {
                        snippet = para;
                    }
                }
            }

            if term_score == 0 {
                matched_all = false;
                break;
            }
            total_score += term_score;
        }

        if matched_all && total_score > 0 {
            hits.push(SearchHit {
                topic_id: topic.id,
                title: topic.title,
                category_title: cat_title,
                snippet,
                score: total_score,
            });
        }
    }

    hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.title.cmp(b.title)));
    hits
}
