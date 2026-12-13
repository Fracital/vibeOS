//! Era-exact Start Menus across all 11 Windows editions (`Win31` Program Manager
//! through `Win11` centered Start Menu).

use super::types::{MenuCommandId, MenuItem, MenuStateContext, WindowsEdition};

/// A program group in Windows 3.1 Program Manager.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgManGroup {
    pub title: String,
    pub items: Vec<MenuItem>,
}

/// Live Tile size on Windows 8.1 and Windows 10 Start.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StartTileSize {
    Small,
    Medium,
    Wide,
    Large,
}

/// A single Live Tile entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartTile {
    pub id: MenuCommandId,
    pub title: String,
    pub size: StartTileSize,
}

/// A named group of Live Tiles (for example `Productivity` or `Explore`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartTileGroup {
    pub title: String,
    pub tiles: Vec<StartTile>,
}

/// A recent file or app entry in the Windows 11 `Recommended` section.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecommendedItem {
    pub id: MenuCommandId,
    pub title: String,
    pub subtitle: String,
}

/// Era-exact Start Menu model across every Windows edition.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartMenuModel {
    Win31ProgramManager {
        groups: Vec<ProgManGroup>,
    },
    ClassicSingleColumn {
        edition: WindowsEdition,
        banner_text: String,
        items: Vec<MenuItem>,
    },
    WinXpLunaTwoColumn {
        user_name: String,
        pinned_left: Vec<MenuItem>,
        mfu_left: Vec<MenuItem>,
        all_programs: MenuItem,
        right_column: Vec<MenuItem>,
        footer_actions: Vec<MenuItem>,
    },
    Win7AeroTwoColumn {
        user_name: String,
        mfu_left: Vec<MenuItem>,
        all_programs: MenuItem,
        search_placeholder: String,
        right_column: Vec<MenuItem>,
        power_primary: MenuItem,
        power_submenu: Vec<MenuItem>,
    },
    Win81StartScreen {
        user_name: String,
        tile_groups: Vec<StartTileGroup>,
        all_apps: Vec<MenuItem>,
        power_actions: Vec<MenuItem>,
    },
    Win10StartMenu {
        user_name: String,
        hamburger_rail: Vec<MenuItem>,
        alphabetical_apps: Vec<MenuItem>,
        tile_groups: Vec<StartTileGroup>,
        power_submenu: Vec<MenuItem>,
    },
    Win11CenteredStart {
        user_name: String,
        search_placeholder: String,
        pinned_apps: Vec<MenuItem>,
        all_apps_button: MenuItem,
        recommended_files: Vec<RecommendedItem>,
        user_profile: MenuItem,
        power_submenu: Vec<MenuItem>,
    },
}

/// Build the 1:1 era-exact Start Menu for `ctx.edition`.
pub fn build_start_menu(ctx: &MenuStateContext) -> StartMenuModel {
    match ctx.edition {
        WindowsEdition::Win31 => build_win31_progman_groups(),
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000 => build_classic_start_menu(ctx),
        WindowsEdition::WinXp => build_winxp_start_menu(ctx),
        WindowsEdition::Win7 => build_win7_start_menu(ctx),
        WindowsEdition::Win81 => build_win81_start_screen(ctx),
        WindowsEdition::Win10 => build_win10_start_menu(ctx),
        WindowsEdition::Win11 => build_win11_start_menu(ctx),
    }
}

fn build_win31_progman_groups() -> StartMenuModel {
    StartMenuModel::Win31ProgramManager {
        groups: vec![
            ProgManGroup {
                title: "Main".to_string(),
                items: vec![
                    MenuItem::action(MenuCommandId::StartLaunchApp(1), "File Manager", None, true),
                    MenuItem::action(
                        MenuCommandId::OpenControlPanel,
                        "Control Panel",
                        None,
                        true,
                    ),
                    MenuItem::action(MenuCommandId::StartLaunchApp(2), "Print Manager", None, true),
                    MenuItem::action(
                        MenuCommandId::StartLaunchApp(3),
                        "Clipboard Viewer",
                        None,
                        true,
                    ),
                    MenuItem::action(
                        MenuCommandId::StartLaunchApp(4),
                        "MS-DOS Prompt",
                        None,
                        true,
                    ),
                    MenuItem::action(MenuCommandId::StartLaunchApp(5), "Windows Setup", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(6), "PIF Editor", None, true),
                ],
            },
            ProgManGroup {
                title: "Accessories".to_string(),
                items: vec![
                    MenuItem::action(MenuCommandId::StartLaunchApp(10), "Write", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(11), "Paintbrush", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(12), "Terminal", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(13), "Notepad", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(14), "Recorder", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(15), "Cardfile", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(16), "Calendar", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(17), "Calculator", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(18), "Clock", None, true),
                ],
            },
            ProgManGroup {
                title: "Games".to_string(),
                items: vec![
                    MenuItem::action(MenuCommandId::StartLaunchApp(20), "Solitaire", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(21), "Minesweeper", None, true),
                ],
            },
            ProgManGroup {
                title: "StartUp".to_string(),
                items: Vec::new(),
            },
        ],
    }
}

fn build_classic_start_menu(ctx: &MenuStateContext) -> StartMenuModel {
    let banner_text = match ctx.edition {
        WindowsEdition::Win95 => "Windows 95",
        WindowsEdition::Win98 => "Windows 98",
        WindowsEdition::WinMe => "Windows Millennium",
        WindowsEdition::WinNt4 => "Windows NT Workstation",
        WindowsEdition::Win2000 => "Windows 2000 Professional",
        _ => ctx.edition.display_name(),
    }
    .to_string();

    let programs_submenu = vec![
        MenuItem::submenu(
            MenuCommandId::SubmenuContainer,
            "Accessories",
            true,
            vec![
                MenuItem::action(MenuCommandId::StartLaunchApp(100), "Calculator", None, true),
                MenuItem::action(MenuCommandId::StartLaunchApp(101), "Notepad", None, true),
                MenuItem::action(MenuCommandId::StartLaunchApp(102), "Paint", None, true),
                MenuItem::action(MenuCommandId::StartLaunchApp(103), "WordPad", None, true),
            ],
        ),
        MenuItem::submenu(
            MenuCommandId::SubmenuContainer,
            "Games",
            true,
            vec![
                MenuItem::action(MenuCommandId::StartLaunchApp(110), "FreeCell", None, true),
                MenuItem::action(MenuCommandId::StartLaunchApp(111), "Minesweeper", None, true),
                MenuItem::action(MenuCommandId::StartLaunchApp(112), "Solitaire", None, true),
            ],
        ),
        MenuItem::submenu(MenuCommandId::SubmenuContainer, "StartUp", true, Vec::new()),
        MenuItem::action(
            MenuCommandId::StartLaunchApp(120),
            if matches!(ctx.edition, WindowsEdition::WinNt4 | WindowsEdition::Win2000) {
                "Command Prompt"
            } else {
                "MS-DOS Prompt"
            },
            None,
            true,
        ),
        MenuItem::action(
            MenuCommandId::StartLaunchApp(121),
            "Windows Explorer",
            None,
            true,
        ),
    ];

    let mut settings_submenu = vec![
        MenuItem::action(
            MenuCommandId::OpenControlPanel,
            "&Control Panel",
            None,
            true,
        ),
        MenuItem::action(MenuCommandId::StartPrinters, "&Printers", None, true),
        MenuItem::action(
            MenuCommandId::TaskbarProperties,
            "&Taskbar && Start Menu...",
            None,
            true,
        ),
    ];
    if matches!(
        ctx.edition,
        WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::Win2000
    ) {
        settings_submenu.push(MenuItem::action(
            MenuCommandId::FolderOptions,
            "&Folder Options...",
            None,
            true,
        ));
    }

    let mut items = Vec::new();
    if matches!(
        ctx.edition,
        WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::Win2000
    ) {
        items.push(MenuItem::action(
            MenuCommandId::StartWindowsUpdate,
            "Windows &Update",
            None,
            true,
        ));
        items.push(MenuItem::separator());
    }

    items.push(MenuItem::submenu(
        MenuCommandId::StartPrograms,
        "&Programs",
        true,
        programs_submenu,
    ));

    if matches!(ctx.edition, WindowsEdition::Win98 | WindowsEdition::WinMe) {
        items.push(MenuItem::submenu(
            MenuCommandId::TopFavorites,
            "F&avorites",
            true,
            vec![MenuItem::action(
                MenuCommandId::OpenFavoriteLink,
                "Links",
                None,
                true,
            )],
        ));
    }

    items.push(MenuItem::submenu(
        MenuCommandId::StartDocuments,
        "&Documents",
        true,
        vec![MenuItem::action(
            MenuCommandId::StartMyDocuments,
            "My Documents",
            None,
            true,
        )],
    ));
    items.push(MenuItem::submenu(
        MenuCommandId::StartSettings,
        "&Settings",
        true,
        settings_submenu,
    ));

    let search_label = if matches!(ctx.edition, WindowsEdition::WinMe | WindowsEdition::Win2000) {
        "&Search"
    } else {
        "&Find"
    };
    items.push(MenuItem::submenu(
        MenuCommandId::FindOrSearch,
        search_label,
        true,
        vec![MenuItem::action(
            MenuCommandId::FindOrSearch,
            "&For Files or Folders...",
            None,
            true,
        )],
    ));
    items.push(MenuItem::action(MenuCommandId::HelpTopics, "&Help", None, true));
    items.push(MenuItem::action(MenuCommandId::StartRun, "&Run...", None, true));
    items.push(MenuItem::separator());

    if matches!(
        ctx.edition,
        WindowsEdition::Win98 | WindowsEdition::WinMe | WindowsEdition::Win2000
    ) {
        items.push(MenuItem::action(
            MenuCommandId::PowerLogOff,
            format!("&Log Off {}...", ctx.user_name),
            None,
            true,
        ));
    }

    items.push(MenuItem::action(
        MenuCommandId::PowerShutDown,
        "Sh&ut Down...",
        None,
        true,
    ));

    StartMenuModel::ClassicSingleColumn {
        edition: ctx.edition,
        banner_text,
        items,
    }
}

fn build_winxp_start_menu(ctx: &MenuStateContext) -> StartMenuModel {
    let pinned_left = vec![
        MenuItem::action(
            MenuCommandId::StartLaunchApp(200),
            "Internet (Internet Explorer)",
            None,
            true,
        ),
        MenuItem::action(
            MenuCommandId::StartLaunchApp(201),
            "E-mail (Outlook Express)",
            None,
            true,
        ),
    ];

    let mfu_left = vec![
        MenuItem::action(MenuCommandId::StartLaunchApp(210), "Notepad", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(211), "Paint", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(212), "Command Prompt", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(213), "Windows Media Player", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(214), "Tour Windows XP", None, true),
    ];

    let all_programs = MenuItem::submenu(
        MenuCommandId::StartAllPrograms,
        "All &Programs",
        true,
        vec![
            MenuItem::action(
                MenuCommandId::StartDefaultPrograms,
                "Set Program Access and Defaults",
                None,
                true,
            ),
            MenuItem::action(MenuCommandId::StartWindowsUpdate, "Windows Update", None, true),
            MenuItem::separator(),
            MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "Accessories",
                true,
                vec![
                    MenuItem::action(MenuCommandId::StartLaunchApp(220), "Calculator", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(221), "Command Prompt", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(222), "Notepad", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(223), "Paint", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(224), "Windows Explorer", None, true),
                ],
            ),
            MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "Games",
                true,
                vec![
                    MenuItem::action(MenuCommandId::StartLaunchApp(230), "FreeCell", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(231), "Minesweeper", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(232), "Pinball", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(233), "Solitaire", None, true),
                ],
            ),
            MenuItem::submenu(MenuCommandId::SubmenuContainer, "Startup", true, Vec::new()),
        ],
    );

    let right_column = vec![
        MenuItem::action(MenuCommandId::StartMyDocuments, "My Documents", None, true),
        MenuItem::submenu(
            MenuCommandId::StartMyRecentDocuments,
            "My Recent Documents",
            true,
            Vec::new(),
        ),
        MenuItem::action(MenuCommandId::StartMyPictures, "My Pictures", None, true),
        MenuItem::action(MenuCommandId::StartMyMusic, "My Music", None, true),
        MenuItem::action(MenuCommandId::StartMyComputer, "My Computer", None, true),
        MenuItem::separator(),
        MenuItem::action(MenuCommandId::OpenControlPanel, "Control Panel", None, true),
        MenuItem::action(
            MenuCommandId::StartDefaultPrograms,
            "Set Program Access and Defaults",
            None,
            true,
        ),
        MenuItem::action(MenuCommandId::StartPrinters, "Printers and Faxes", None, true),
        MenuItem::separator(),
        MenuItem::action(MenuCommandId::HelpTopics, "Help and Support", None, true),
        MenuItem::action(MenuCommandId::FindOrSearch, "Search", None, true),
        MenuItem::action(MenuCommandId::StartRun, "Run...", None, true),
    ];

    let footer_actions = vec![
        MenuItem::action(MenuCommandId::PowerLogOff, "&Log Off", None, true),
        MenuItem::action(
            MenuCommandId::PowerTurnOffComputer,
            "T&urn Off Computer",
            None,
            true,
        ),
    ];

    StartMenuModel::WinXpLunaTwoColumn {
        user_name: ctx.user_name.clone(),
        pinned_left,
        mfu_left,
        all_programs,
        right_column,
        footer_actions,
    }
}

fn build_win7_start_menu(ctx: &MenuStateContext) -> StartMenuModel {
    let mfu_left = vec![
        MenuItem::action(MenuCommandId::StartLaunchApp(300), "Getting Started", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(301), "Windows Media Center", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(302), "Calculator", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(303), "Sticky Notes", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(304), "Snipping Tool", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(305), "Paint", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(306), "Notepad", None, true),
    ];

    let all_programs = MenuItem::submenu(
        MenuCommandId::StartAllPrograms,
        "All Programs",
        true,
        vec![
            MenuItem::action(MenuCommandId::StartLaunchApp(310), "Internet Explorer", None, true),
            MenuItem::action(MenuCommandId::StartWindowsUpdate, "Windows Update", None, true),
            MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "Accessories",
                true,
                vec![
                    MenuItem::action(MenuCommandId::StartLaunchApp(320), "Calculator", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(321), "Command Prompt", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(322), "Notepad", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(323), "Paint", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(324), "Windows Explorer", None, true),
                ],
            ),
            MenuItem::submenu(
                MenuCommandId::SubmenuContainer,
                "Games",
                true,
                vec![
                    MenuItem::action(MenuCommandId::StartLaunchApp(330), "Minesweeper", None, true),
                    MenuItem::action(MenuCommandId::StartLaunchApp(331), "Solitaire", None, true),
                ],
            ),
        ],
    );

    let right_column = vec![
        MenuItem::action(
            MenuCommandId::StartUserProfile,
            ctx.user_name.clone(),
            None,
            true,
        ),
        MenuItem::action(MenuCommandId::StartMyDocuments, "Documents", None, true),
        MenuItem::action(MenuCommandId::StartMyPictures, "Pictures", None, true),
        MenuItem::action(MenuCommandId::StartMyMusic, "Music", None, true),
        MenuItem::action(MenuCommandId::StartGames, "Games", None, true),
        MenuItem::separator(),
        MenuItem::action(MenuCommandId::StartMyComputer, "Computer", None, true),
        MenuItem::separator(),
        MenuItem::action(MenuCommandId::OpenControlPanel, "Control Panel", None, true),
        MenuItem::action(MenuCommandId::StartPrinters, "Devices and Printers", None, true),
        MenuItem::action(
            MenuCommandId::StartDefaultPrograms,
            "Default Programs",
            None,
            true,
        ),
        MenuItem::action(MenuCommandId::HelpTopics, "Help and Support", None, true),
    ];

    let power_primary = MenuItem::action(MenuCommandId::PowerShutDown, "Shut down", None, true);
    let power_submenu = vec![
        MenuItem::action(MenuCommandId::PowerSwitchUser, "Switch user", None, true),
        MenuItem::action(MenuCommandId::PowerLogOff, "Log off", None, true),
        MenuItem::action(MenuCommandId::PowerLock, "Lock", None, true),
        MenuItem::separator(),
        MenuItem::action(MenuCommandId::PowerRestart, "Restart", None, true),
        MenuItem::action(MenuCommandId::PowerSleep, "Sleep", None, true),
        MenuItem::action(MenuCommandId::PowerHibernate, "Hibernate", None, true),
    ];

    StartMenuModel::Win7AeroTwoColumn {
        user_name: ctx.user_name.clone(),
        mfu_left,
        all_programs,
        search_placeholder: "Search programs and files".to_string(),
        right_column,
        power_primary,
        power_submenu,
    }
}

fn build_win81_start_screen(ctx: &MenuStateContext) -> StartMenuModel {
    let tile_groups = vec![
        StartTileGroup {
            title: "Essentials".to_string(),
            tiles: vec![
                StartTile {
                    id: MenuCommandId::ShowDesktop,
                    title: "Desktop".to_string(),
                    size: StartTileSize::Wide,
                },
                StartTile {
                    id: MenuCommandId::StartLaunchApp(400),
                    title: "Internet Explorer".to_string(),
                    size: StartTileSize::Medium,
                },
                StartTile {
                    id: MenuCommandId::StartLaunchApp(401),
                    title: "Mail".to_string(),
                    size: StartTileSize::Wide,
                },
                StartTile {
                    id: MenuCommandId::StartLaunchApp(402),
                    title: "Store".to_string(),
                    size: StartTileSize::Medium,
                },
            ],
        },
        StartTileGroup {
            title: "Tools".to_string(),
            tiles: vec![
                StartTile {
                    id: MenuCommandId::StartLaunchApp(410),
                    title: "File Explorer".to_string(),
                    size: StartTileSize::Medium,
                },
                StartTile {
                    id: MenuCommandId::OpenControlPanel,
                    title: "PC settings".to_string(),
                    size: StartTileSize::Medium,
                },
            ],
        },
    ];

    let all_apps = vec![
        MenuItem::action(MenuCommandId::StartLaunchApp(420), "Calculator", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(421), "Command Prompt", None, true),
        MenuItem::action(MenuCommandId::OpenControlPanel, "Control Panel", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(422), "File Explorer", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(423), "Notepad", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(424), "Paint", None, true),
    ];

    let power_actions = vec![
        MenuItem::action(MenuCommandId::PowerSleep, "Sleep", None, true),
        MenuItem::action(MenuCommandId::PowerShutDown, "Shut down", None, true),
        MenuItem::action(MenuCommandId::PowerRestart, "Restart", None, true),
    ];

    StartMenuModel::Win81StartScreen {
        user_name: ctx.user_name.clone(),
        tile_groups,
        all_apps,
        power_actions,
    }
}

fn build_win10_start_menu(ctx: &MenuStateContext) -> StartMenuModel {
    let hamburger_rail = vec![
        MenuItem::action(MenuCommandId::StartHamburgerToggle, "START", None, true),
        MenuItem::action(
            MenuCommandId::StartUserProfile,
            ctx.user_name.clone(),
            None,
            true,
        ),
        MenuItem::action(MenuCommandId::StartMyDocuments, "Documents", None, true),
        MenuItem::action(MenuCommandId::StartMyPictures, "Pictures", None, true),
        MenuItem::action(MenuCommandId::StartSettings, "Settings", None, true),
        MenuItem::action(MenuCommandId::PowerShutDown, "Power", None, true),
    ];

    let alphabetical_apps = vec![
        MenuItem::header("C"),
        MenuItem::action(MenuCommandId::StartLaunchApp(500), "Calculator", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(501), "Calendar", None, true),
        MenuItem::header("F"),
        MenuItem::action(MenuCommandId::StartLaunchApp(502), "File Explorer", None, true),
        MenuItem::header("M"),
        MenuItem::action(MenuCommandId::StartLaunchApp(503), "Mail", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(504), "Microsoft Edge", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(505), "Microsoft Store", None, true),
        MenuItem::header("N"),
        MenuItem::action(MenuCommandId::StartLaunchApp(506), "Notepad", None, true),
        MenuItem::header("S"),
        MenuItem::action(MenuCommandId::StartSettings, "Settings", None, true),
        MenuItem::header("W"),
        MenuItem::action(MenuCommandId::OpenPowerShell, "Windows PowerShell", None, true),
    ];

    let tile_groups = vec![
        StartTileGroup {
            title: "Productivity".to_string(),
            tiles: vec![
                StartTile {
                    id: MenuCommandId::StartLaunchApp(504),
                    title: "Microsoft Edge".to_string(),
                    size: StartTileSize::Medium,
                },
                StartTile {
                    id: MenuCommandId::StartLaunchApp(503),
                    title: "Mail".to_string(),
                    size: StartTileSize::Wide,
                },
                StartTile {
                    id: MenuCommandId::StartLaunchApp(501),
                    title: "Calendar".to_string(),
                    size: StartTileSize::Medium,
                },
            ],
        },
        StartTileGroup {
            title: "Explore".to_string(),
            tiles: vec![
                StartTile {
                    id: MenuCommandId::StartLaunchApp(505),
                    title: "Microsoft Store".to_string(),
                    size: StartTileSize::Wide,
                },
                StartTile {
                    id: MenuCommandId::StartLaunchApp(510),
                    title: "Photos".to_string(),
                    size: StartTileSize::Medium,
                },
                StartTile {
                    id: MenuCommandId::StartLaunchApp(511),
                    title: "Weather".to_string(),
                    size: StartTileSize::Medium,
                },
            ],
        },
    ];

    let power_submenu = vec![
        MenuItem::action(MenuCommandId::PowerSleep, "Sleep", None, true),
        MenuItem::action(MenuCommandId::PowerShutDown, "Shut down", None, true),
        MenuItem::action(MenuCommandId::PowerRestart, "Restart", None, true),
    ];

    StartMenuModel::Win10StartMenu {
        user_name: ctx.user_name.clone(),
        hamburger_rail,
        alphabetical_apps,
        tile_groups,
        power_submenu,
    }
}

fn build_win11_start_menu(ctx: &MenuStateContext) -> StartMenuModel {
    let pinned_apps = vec![
        MenuItem::action(MenuCommandId::StartLaunchApp(600), "Microsoft Edge", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(601), "Mail", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(602), "Calendar", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(603), "Microsoft Store", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(604), "Photos", None, true),
        MenuItem::action(MenuCommandId::StartSettings, "Settings", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(605), "Calculator", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(606), "Clock", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(607), "Notepad", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(608), "Paint", None, true),
        MenuItem::action(MenuCommandId::StartLaunchApp(609), "File Explorer", None, true),
        MenuItem::action(MenuCommandId::OpenInTerminal, "Terminal", None, true),
    ];

    let all_apps_button = MenuItem::action(MenuCommandId::StartAllApps, "All apps", None, true);

    let recommended_files = vec![
        RecommendedItem {
            id: MenuCommandId::StartOpenRecentFile(0),
            title: "Get Started".to_string(),
            subtitle: "Recently added".to_string(),
        },
        RecommendedItem {
            id: MenuCommandId::StartOpenRecentFile(1),
            title: "Notes.txt".to_string(),
            subtitle: "Recently opened".to_string(),
        },
    ];

    let user_profile = MenuItem::action(
        MenuCommandId::StartUserProfile,
        ctx.user_name.clone(),
        None,
        true,
    );

    let power_submenu = vec![
        MenuItem::action(MenuCommandId::PowerSleep, "Sleep", None, true),
        MenuItem::action(MenuCommandId::PowerShutDown, "Shut down", None, true),
        MenuItem::action(MenuCommandId::PowerRestart, "Restart", None, true),
    ];

    StartMenuModel::Win11CenteredStart {
        user_name: ctx.user_name.clone(),
        search_placeholder: "Search for apps, settings, and documents".to_string(),
        pinned_apps,
        all_apps_button,
        recommended_files,
        user_profile,
        power_submenu,
    }
}
