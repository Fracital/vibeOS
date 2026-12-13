//! Authentic Windows Control Panel categories and classic applets across
//! Windows 95 through Windows 11 (Category View + Large/Small Icons View).

use super::types::{ControlPanelAppletId, ControlPanelCategoryId, IconKind, WindowsEdition};

/// Control Panel presentation mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ControlPanelViewMode {
    Category,
    LargeIcons,
    SmallIcons,
}

impl ControlPanelViewMode {
    pub const fn default_for(edition: WindowsEdition) -> Self {
        if edition.control_panel_defaults_to_category() {
            Self::Category
        } else {
            Self::LargeIcons
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Category => "Category",
            Self::LargeIcons => "Large icons",
            Self::SmallIcons => "Small icons",
        }
    }
}

/// Definition of a Control Panel category (XP "Pick a category" or Vista+ 8-category grid).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlPanelCategory {
    pub id: ControlPanelCategoryId,
    pub title: &'static str,
    pub quick_tasks: Vec<&'static str>,
    pub applets: Vec<ControlPanelAppletId>,
    pub icon: IconKind,
}

/// Definition of a Control Panel classic applet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlPanelApplet {
    pub id: ControlPanelAppletId,
    pub name: &'static str,
    pub description: &'static str,
    pub command: &'static str,
    pub icon: IconKind,
}

/// Returns the authentic Control Panel category list for the given Windows edition.
pub fn categories_for_edition(edition: WindowsEdition) -> Vec<ControlPanelCategory> {
    if edition.uses_xp_control_panel_categories() {
        xp_categories()
    } else {
        modern_categories(edition)
    }
}

fn xp_categories() -> Vec<ControlPanelCategory> {
    vec![
        ControlPanelCategory {
            id: ControlPanelCategoryId::XpAppearanceAndThemes,
            title: "Appearance and Themes",
            quick_tasks: vec![
                "Change the computer's theme",
                "Change the desktop background",
                "Choose a screen saver",
                "Change the screen resolution",
            ],
            applets: vec![
                ControlPanelAppletId::Display,
                ControlPanelAppletId::TaskbarAndStartMenu,
                ControlPanelAppletId::FolderOptions,
                ControlPanelAppletId::Fonts,
            ],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::XpNetworkAndInternet,
            title: "Network and Internet Connections",
            quick_tasks: vec![
                "Set up or change your Internet connection",
                "Create a connection to the network at your workplace",
                "Set up or change your home or small office network",
            ],
            applets: vec![
                ControlPanelAppletId::InternetOptions,
                ControlPanelAppletId::NetworkConnections,
                ControlPanelAppletId::WindowsFirewall,
            ],
            icon: IconKind::Network,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::XpAddOrRemovePrograms,
            title: "Add or Remove Programs",
            quick_tasks: vec![
                "Change or remove programs",
                "Add new programs",
                "Add/Remove Windows Components",
            ],
            applets: vec![ControlPanelAppletId::ProgramsAndFeatures],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::XpSoundsSpeechAudio,
            title: "Sounds, Speech, and Audio Devices",
            quick_tasks: vec![
                "Adjust the system volume",
                "Change the sound scheme",
                "Change the speaker settings",
            ],
            applets: vec![ControlPanelAppletId::Sound],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::XpPerformanceAndMaintenance,
            title: "Performance and Maintenance",
            quick_tasks: vec![
                "See basic information about your computer",
                "Adjust visual effects",
                "Free up space on your hard disk",
                "Back up your data",
            ],
            applets: vec![
                ControlPanelAppletId::AdministrativeTools,
                ControlPanelAppletId::PowerOptions,
                ControlPanelAppletId::System,
                ControlPanelAppletId::DeviceManager,
            ],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::XpPrintersAndOtherHardware,
            title: "Printers and Other Hardware",
            quick_tasks: vec![
                "View installed printers or fax printers",
                "Add a printer",
            ],
            applets: vec![
                ControlPanelAppletId::PrintersAndFaxes,
                ControlPanelAppletId::Keyboard,
                ControlPanelAppletId::Mouse,
                ControlPanelAppletId::DeviceManager,
            ],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::XpUserAccounts,
            title: "User Accounts",
            quick_tasks: vec![
                "Change an account",
                "Create a new account",
                "Change the way users log on or off",
            ],
            applets: vec![ControlPanelAppletId::UserAccounts],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::XpDateTimeLanguageRegional,
            title: "Date, Time, Language, and Regional Options",
            quick_tasks: vec![
                "Change the date and time",
                "Change the format of numbers, dates, and times",
                "Add other languages",
            ],
            applets: vec![
                ControlPanelAppletId::DateAndTime,
                ControlPanelAppletId::RegionalOptions,
            ],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::XpAccessibilityOptions,
            title: "Accessibility Options",
            quick_tasks: vec![
                "Configure Windows to work for your vision, hearing, and mobility needs",
                "Change the contrast for text and colors on your screen",
            ],
            applets: vec![ControlPanelAppletId::AccessibilityOptions],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::XpSecurityCenter,
            title: "Security Center",
            quick_tasks: vec![
                "Check security status",
                "Manage security settings for Windows Firewall",
                "Automatic Updates",
            ],
            applets: vec![
                ControlPanelAppletId::SecurityCenter,
                ControlPanelAppletId::WindowsFirewall,
            ],
            icon: IconKind::ControlPanelApplet,
        },
    ]
}

fn modern_categories(edition: WindowsEdition) -> Vec<ControlPanelCategory> {
    let clock_title = match edition {
        WindowsEdition::Win10 | WindowsEdition::Win11 => "Clock and Region",
        _ => "Clock, Language, and Region",
    };
    let user_title = match edition {
        WindowsEdition::Win7 | WindowsEdition::WinVista => {
            "User Accounts and Family Safety"
        }
        _ => "User Accounts",
    };
    vec![
        ControlPanelCategory {
            id: ControlPanelCategoryId::SystemAndSecurity,
            title: "System and Security",
            quick_tasks: vec![
                "Review your computer's status",
                "Save backup copies of your files",
                "Check firewall status",
                "View amount of RAM and processor speed",
            ],
            applets: vec![
                ControlPanelAppletId::SecurityCenter,
                ControlPanelAppletId::WindowsFirewall,
                ControlPanelAppletId::System,
                ControlPanelAppletId::PowerOptions,
                ControlPanelAppletId::BackupAndRestore,
                ControlPanelAppletId::AdministrativeTools,
            ],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::NetworkAndInternet,
            title: "Network and Internet",
            quick_tasks: vec![
                "View network status and tasks",
                "Choose homegroup and sharing options",
            ],
            applets: vec![
                ControlPanelAppletId::NetworkConnections,
                ControlPanelAppletId::InternetOptions,
            ],
            icon: IconKind::Network,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::HardwareAndSound,
            title: "Hardware and Sound",
            quick_tasks: vec![
                "View devices and printers",
                "Add a device",
                "Adjust system volume",
                "Change battery settings",
            ],
            applets: vec![
                ControlPanelAppletId::PrintersAndFaxes,
                ControlPanelAppletId::DeviceManager,
                ControlPanelAppletId::Sound,
                ControlPanelAppletId::PowerOptions,
                ControlPanelAppletId::Mouse,
                ControlPanelAppletId::Keyboard,
            ],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::Programs,
            title: "Programs",
            quick_tasks: vec![
                "Uninstall a program",
                "Turn Windows features on or off",
            ],
            applets: vec![ControlPanelAppletId::ProgramsAndFeatures],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::UserAccounts,
            title: user_title,
            quick_tasks: vec![
                "Change account type",
                "Manage Windows Credentials",
            ],
            applets: vec![ControlPanelAppletId::UserAccounts],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::AppearanceAndPersonalization,
            title: "Appearance and Personalization",
            quick_tasks: vec![
                "Change the theme",
                "Change desktop background",
                "Adjust screen resolution",
                "Specify single- or double-click to open",
            ],
            applets: vec![
                ControlPanelAppletId::Display,
                ControlPanelAppletId::TaskbarAndStartMenu,
                ControlPanelAppletId::FolderOptions,
                ControlPanelAppletId::Fonts,
            ],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::ClockAndRegion,
            title: clock_title,
            quick_tasks: vec![
                "Set the time and date",
                "Change date, time, or number formats",
            ],
            applets: vec![
                ControlPanelAppletId::DateAndTime,
                ControlPanelAppletId::RegionalOptions,
            ],
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelCategory {
            id: ControlPanelCategoryId::EaseOfAccess,
            title: "Ease of Access",
            quick_tasks: vec![
                "Let Windows suggest settings",
                "Optimize visual display",
            ],
            applets: vec![ControlPanelAppletId::AccessibilityOptions],
            icon: IconKind::ControlPanelApplet,
        },
    ]
}

/// Lookup metadata for a single Control Panel applet using edition-authentic naming.
pub fn applet_info(edition: WindowsEdition, id: ControlPanelAppletId) -> ControlPanelApplet {
    match id {
        ControlPanelAppletId::System => ControlPanelApplet {
            id,
            name: "System",
            description: "View information about your computer and change settings for hardware, performance, and remote connections.",
            command: "sysdm.cpl",
            icon: IconKind::Computer,
        },
        ControlPanelAppletId::Display => ControlPanelApplet {
            id,
            name: "Display",
            description: "Change the appearance of your desktop, such as the background, screen saver, colors, font sizes, and screen resolution.",
            command: "desk.cpl",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::UserAccounts => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe => "Users",
                WindowsEdition::WinNt4 | WindowsEdition::Win2000 => "Users and Passwords",
                _ => "User Accounts",
            },
            description: "Change user account settings and passwords for people who share this computer.",
            command: "nusrmgr.cpl",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::ProgramsAndFeatures => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
                | WindowsEdition::WinXp => "Add or Remove Programs",
                _ => "Programs and Features",
            },
            description: "Install or remove programs and Windows components.",
            command: "appwiz.cpl",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::FolderOptions => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::Win10 | WindowsEdition::Win11 => "File Explorer Options",
                _ => "Folder Options",
            },
            description: "Customize the display of files and folders, change file associations, and make network files available offline.",
            command: "control folders",
            icon: IconKind::Folder,
        },
        ControlPanelAppletId::TaskbarAndStartMenu => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11 => {
                    "Taskbar and Navigation"
                }
                _ => "Taskbar and Start Menu",
            },
            description: "Customize the Start menu and the taskbar, such as the types of items to be displayed and how they should appear.",
            command: "control /name Microsoft.TaskbarAndStartMenu",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::DateAndTime => ControlPanelApplet {
            id,
            name: "Date and Time",
            description: "Set the date, time, and time zone for your computer.",
            command: "timedate.cpl",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::Mouse => ControlPanelApplet {
            id,
            name: "Mouse",
            description: "Customize your mouse settings, such as the button configuration, double-click speed, mouse pointers, and motion speed.",
            command: "main.cpl",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::Keyboard => ControlPanelApplet {
            id,
            name: "Keyboard",
            description: "Customize your keyboard settings, such as the cursor blink rate and the character repeat rate.",
            command: "main.cpl keyboard",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::Sound => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4 => "Multimedia",
                WindowsEdition::Win2000 => "Sounds and Multimedia",
                WindowsEdition::WinXp => "Sounds and Audio Devices",
                _ => "Sound",
            },
            description: "Configure your audio devices or change the sound scheme for your computer.",
            command: "mmsys.cpl",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::NetworkConnections => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::WinNt4 => {
                    "Network"
                }
                WindowsEdition::Win2000 | WindowsEdition::WinXp => "Network Connections",
                _ => "Network and Sharing Center",
            },
            description: "Connects to other computers, networks, and the Internet.",
            command: "ncpa.cpl",
            icon: IconKind::Network,
        },
        ControlPanelAppletId::DeviceManager => ControlPanelApplet {
            id,
            name: "Device Manager",
            description: "View and update your hardware's settings and driver software.",
            command: "devmgmt.msc",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::AdministrativeTools => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::Win11 => "Windows Tools",
                _ => "Administrative Tools",
            },
            description: "Configure administrative settings for your computer.",
            command: "control admintools",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::WindowsFirewall => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::Win10 | WindowsEdition::Win11 => "Windows Defender Firewall",
                _ => "Windows Firewall",
            },
            description: "Configure firewall security options to protect your computer from unauthorized access.",
            command: "firewall.cpl",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::PowerOptions => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe => {
                    "Power Management"
                }
                _ => "Power Options",
            },
            description: "Conserve energy or maximize performance by choosing how your computer manages power.",
            command: "powercfg.cpl",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::Fonts => ControlPanelApplet {
            id,
            name: "Fonts",
            description: "Add, change, and manage fonts on your computer.",
            command: "control fonts",
            icon: IconKind::Folder,
        },
        ControlPanelAppletId::SecurityCenter => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::WinXp | WindowsEdition::WinVista => "Security Center",
                WindowsEdition::Win7 | WindowsEdition::Win81 => "Action Center",
                WindowsEdition::Win10 | WindowsEdition::Win11 => "Security and Maintenance",
                _ => "Security Center",
            },
            description: "Review recent messages and resolve problems with your computer.",
            command: "wscui.cpl",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::AccessibilityOptions => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000
                | WindowsEdition::WinXp => "Accessibility Options",
                _ => "Ease of Access Center",
            },
            description: "Adjust your computer settings for vision, hearing, and mobility.",
            command: "access.cpl",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::PrintersAndFaxes => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::Win95
                | WindowsEdition::Win98
                | WindowsEdition::WinMe
                | WindowsEdition::WinNt4
                | WindowsEdition::Win2000 => "Printers",
                WindowsEdition::WinXp => "Printers and Faxes",
                _ => "Devices and Printers",
            },
            description: "Shows installed printers and fax printers and helps you add new ones.",
            command: "control printers",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::RegionalOptions => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::WinNt4 => {
                    "Regional Settings"
                }
                WindowsEdition::Win2000 | WindowsEdition::WinXp => "Regional and Language Options",
                _ => "Region",
            },
            description: "Customize settings for the display of languages, numbers, times, and dates.",
            command: "intl.cpl",
            icon: IconKind::ControlPanelApplet,
        },
        ControlPanelAppletId::InternetOptions => ControlPanelApplet {
            id,
            name: "Internet Options",
            description: "Configure your Internet display and connection settings.",
            command: "inetcpl.cpl",
            icon: IconKind::Network,
        },
        ControlPanelAppletId::BackupAndRestore => ControlPanelApplet {
            id,
            name: match edition {
                WindowsEdition::Win10 | WindowsEdition::Win11 => "Backup and Restore (Windows 7)",
                _ => "Backup and Restore",
            },
            description: "Recover copies of your files or back up your computer.",
            command: "sdclt.exe",
            icon: IconKind::ControlPanelApplet,
        },
    }
}

/// Returns the full list of Classic View applets for an edition, sorted alphabetically by display name.
pub fn classic_applets_for_edition(edition: WindowsEdition) -> Vec<ControlPanelApplet> {
    let mut ids = vec![
        ControlPanelAppletId::System,
        ControlPanelAppletId::Display,
        ControlPanelAppletId::UserAccounts,
        ControlPanelAppletId::ProgramsAndFeatures,
        ControlPanelAppletId::FolderOptions,
        ControlPanelAppletId::TaskbarAndStartMenu,
        ControlPanelAppletId::DateAndTime,
        ControlPanelAppletId::Mouse,
        ControlPanelAppletId::Keyboard,
        ControlPanelAppletId::Sound,
        ControlPanelAppletId::NetworkConnections,
        ControlPanelAppletId::DeviceManager,
        ControlPanelAppletId::AdministrativeTools,
        ControlPanelAppletId::PowerOptions,
        ControlPanelAppletId::Fonts,
        ControlPanelAppletId::AccessibilityOptions,
        ControlPanelAppletId::PrintersAndFaxes,
        ControlPanelAppletId::RegionalOptions,
        ControlPanelAppletId::InternetOptions,
    ];
    if edition >= WindowsEdition::WinXp {
        ids.push(ControlPanelAppletId::WindowsFirewall);
        ids.push(ControlPanelAppletId::SecurityCenter);
    }
    if edition >= WindowsEdition::WinVista {
        ids.push(ControlPanelAppletId::BackupAndRestore);
    }

    let mut applets: Vec<ControlPanelApplet> = ids
        .into_iter()
        .map(|id| applet_info(edition, id))
        .collect();
    applets.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));
    applets
}

/// Find a category by id for the given edition.
pub fn find_category(
    edition: WindowsEdition,
    id: ControlPanelCategoryId,
) -> Option<ControlPanelCategory> {
    categories_for_edition(edition)
        .into_iter()
        .find(|c| c.id == id)
}

/// Return the applets belonging to a specific Control Panel category.
pub fn applets_in_category(
    edition: WindowsEdition,
    id: ControlPanelCategoryId,
) -> Vec<ControlPanelApplet> {
    match find_category(edition, id) {
        Some(cat) => cat
            .applets
            .into_iter()
            .map(|aid| applet_info(edition, aid))
            .collect(),
        None => Vec::new(),
    }
}
