//! Per-edition browser chrome layout, hit-testing, and RGBA32 software renderer
//! for Internet Explorer 5/6 (Classic/Luna), IE 9/11 (Aero/Metro), and
//! Microsoft Edge (Fluent Win10/11).
//!
//! PORT-REF: iexplore.exe:rcids.h:FCIDM_NAVIGATEBACK
//! PORT-REF: shdocvw.dll:resource.h:FCIDM_STOP
//! PORT-REF: shdocvw.dll:shdoclc.rc:IDS_DONE
//! PORT-REF: shdocvw.dll:basesb.cpp:CBaseBrowser2::_UpdateStatusBar

use super::engine::{BlockKind, BrowserSession, OmniboxSuggestionKind, SecurityZone};
use super::{BrowserChromeFamily, BrowserEdition, Rect, Rgba};
use crate::ported::rounded_corners_sdf::{
    fill_rounded_rect_sdf_rgba32, stroke_rounded_rect_sdf_rgba32, CornerRadii,
    Rect as SdfRect, Rgba as SdfRgba,
};
use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};

const EDGE_TAB_STRIP_H: i32 = 38;
const EDGE_NAV_TOOLBAR_H: i32 = 42;
const EDGE_FAVORITES_BAR_H: i32 = 28;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EdgeSiteIconKind {
    VibeOs,
    GitHub,
    Docs,
    Msn,
}

struct EdgeFavoriteBarItem {
    label: &'static str,
    url: &'static str,
    icon: EdgeSiteIconKind,
    rect: Rect,
}

fn edge_favorites_bar_items(width: i32) -> Vec<EdgeFavoriteBarItem> {
    let fav_y = EDGE_TAB_STRIP_H + EDGE_NAV_TOOLBAR_H;
    let defs: [(&str, &str, EdgeSiteIconKind); 3] = [
        ("vibeOS", "https://vibeos.dev", EdgeSiteIconKind::VibeOs),
        ("GitHub", "https://github.com", EdgeSiteIconKind::GitHub),
        ("Docs", "https://vibeos.dev/docs", EdgeSiteIconKind::Docs),
    ];
    let style = TextStyle::regular(11.0);
    let mut items = Vec::with_capacity(defs.len());
    let mut x = 10;
    for (label, url, icon) in defs {
        let text_w = measure_text_px(label, style).max((label.len() as i32) * 6);
        let item_w = 26 + text_w + 10;
        if x + item_w > width - 8 {
            break;
        }
        items.push(EdgeFavoriteBarItem {
            label,
            url,
            icon,
            rect: Rect::new(x, fav_y + 3, item_w, EDGE_FAVORITES_BAR_H - 6),
        });
        x += item_w + 6;
    }
    items
}

struct EdgeNtpQuickLink {
    label: &'static str,
    url: &'static str,
    icon: EdgeSiteIconKind,
    rect: Rect,
}

struct EdgeNtpLayout {
    brand_y: i32,
    search_pill: Rect,
    cards: Vec<EdgeNtpQuickLink>,
}

fn compute_edge_ntp_layout(vp: Rect) -> EdgeNtpLayout {
    let cx = vp.x + vp.w / 2;
    let pill_w = ((vp.w * 56) / 100).clamp(220, 520).min((vp.w - 32).max(160));
    let pill_h = 42;
    let top_margin = ((vp.h - 210) / 3).clamp(18, 72);
    let brand_y = vp.y + top_margin;
    let search_y = brand_y + 36;
    let search_pill = Rect::new(cx - pill_w / 2, search_y, pill_w, pill_h);

    let defs: [(&str, &str, EdgeSiteIconKind); 4] = [
        ("vibeOS", "https://vibeos.dev", EdgeSiteIconKind::VibeOs),
        ("GitHub", "https://github.com", EdgeSiteIconKind::GitHub),
        ("Docs", "https://vibeos.dev/docs", EdgeSiteIconKind::Docs),
        ("MSN", "https://www.msn.com", EdgeSiteIconKind::Msn),
    ];
    let gap = 14;
    let avail_w = (vp.w - 32).max(200);
    let card_w = ((avail_w - gap * 3) / 4).clamp(64, 100);
    let card_h = 84;
    let total_w = card_w * 4 + gap * 3;
    let start_x = cx - total_w / 2;
    let cards_y = search_pill.bottom() + 24;

    let mut cards = Vec::with_capacity(defs.len());
    for (idx, (label, url, icon)) in defs.iter().enumerate() {
        let rx = start_x + (idx as i32) * (card_w + gap);
        cards.push(EdgeNtpQuickLink {
            label,
            url,
            icon: *icon,
            rect: Rect::new(rx, cards_y, card_w, card_h),
        });
    }

    EdgeNtpLayout {
        brand_y,
        search_pill,
        cards,
    }
}

/// Classic IE 5/6 six-item menu bar labels.
pub const IE6_MENU_LABELS: [&str; 6] = ["File", "Edit", "View", "Favorites", "Tools", "Help"];

/// Classic IE 5/6 Standard Buttons toolbar labels.
pub const IE6_TOOLBAR_BUTTONS: [ToolbarButtonKind; 8] = [
    ToolbarButtonKind::Back,
    ToolbarButtonKind::Forward,
    ToolbarButtonKind::Stop,
    ToolbarButtonKind::Refresh,
    ToolbarButtonKind::Home,
    ToolbarButtonKind::Search,
    ToolbarButtonKind::Favorites,
    ToolbarButtonKind::History,
];

/// Standard browser toolbar actions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ToolbarButtonKind {
    Back,
    Forward,
    Stop,
    Refresh,
    Home,
    Search,
    Favorites,
    History,
    Tools,
    Extensions,
    Profile,
    MoreMenu,
}

impl ToolbarButtonKind {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Back => "Back",
            Self::Forward => "Forward",
            Self::Stop => "Stop",
            Self::Refresh => "Refresh",
            Self::Home => "Home",
            Self::Search => "Search",
            Self::Favorites => "Favorites",
            Self::History => "History",
            Self::Tools => "Tools",
            Self::Extensions => "Extensions",
            Self::Profile => "Profile",
            Self::MoreMenu => "...",
        }
    }
}

/// Interactive hit target inside browser chrome or document viewport.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HitTarget {
    MenuItem(usize),
    ToolbarButton(ToolbarButtonKind),
    AddressBar,
    OmniboxSuggestion(usize),
    GoButton,
    FavoriteStar,
    Tab(usize),
    CloseTab(usize),
    NewTab,
    ProfileFlyout,
    ProfileSyncToggle,
    ProfileManageSettings,
    Link(String),
    Throbber,
    StatusZone,
}

/// Action returned by [`handle_click`] and [`handle_middle_click`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BrowserAction {
    Navigated(String),
    WentBack,
    WentForward,
    Stopped,
    Refreshed,
    OpenedNewTab(usize),
    ClosedTab(usize),
    SelectedTab(usize),
    ToggledFavorite(bool),
    ToggledMenu(Option<usize>),
    ToggledFavoritesPanel(bool),
    ToggledHistoryPanel(bool),
    ToggledProfileMenu(bool),
    ToggledProfileSync(bool),
    OpenedProfileSettings,
    FocusedAddressBar,
    NoOp,
}

/// Positioned menu item in Classic/Luna IE 5/6.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuItemLayout {
    pub index: usize,
    pub label: &'static str,
    pub rect: Rect,
}

/// Positioned toolbar button.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolbarButtonLayout {
    pub kind: ToolbarButtonKind,
    pub rect: Rect,
    pub enabled: bool,
    pub circular: bool,
}

/// Positioned tab in IE 9/11 or Edge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TabLayout {
    pub index: usize,
    pub rect: Rect,
    pub close_rect: Rect,
    pub active: bool,
    pub title: String,
}

/// Clickable `<a href="...">` region inside the rendered viewport.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkHitRect {
    pub rect: Rect,
    pub href: String,
}

/// Complete computed chrome and viewport layout for a single frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrowserChromeLayout {
    pub edition: BrowserEdition,
    pub family: BrowserChromeFamily,
    pub width: i32,
    pub height: i32,
    pub menu_bar_rect: Rect,
    pub menu_items: Vec<MenuItemLayout>,
    pub toolbar_rect: Rect,
    pub toolbar_buttons: Vec<ToolbarButtonLayout>,
    pub address_bar_row_rect: Rect,
    pub address_input_rect: Rect,
    pub go_button_rect: Option<Rect>,
    pub lock_icon_rect: Option<Rect>,
    pub favorite_star_rect: Option<Rect>,
    pub throbber_rect: Option<Rect>,
    pub tab_strip_rect: Option<Rect>,
    pub tabs: Vec<TabLayout>,
    pub new_tab_rect: Option<Rect>,
    pub profile_rect: Option<Rect>,
    pub profile_flyout_rect: Option<Rect>,
    pub profile_sync_toggle_rect: Option<Rect>,
    pub profile_manage_rect: Option<Rect>,
    pub omnibox_dropdown_rect: Option<Rect>,
    pub omnibox_suggestion_rects: Vec<Rect>,
    pub status_bar_rect: Option<Rect>,
    pub status_zone_rect: Option<Rect>,
    pub viewport_rect: Rect,
    pub link_hits: Vec<LinkHitRect>,
}

/// Compute per-edition chrome layout and document link hit rectangles.
pub fn compute_chrome_layout(
    session: &BrowserSession,
    width: i32,
    height: i32,
) -> BrowserChromeLayout {
    let w = width.max(320);
    let h = height.max(200);
    let family = session.edition.chrome_family();
    let tab = session.active_tab();
    let can_back = tab.can_go_back();
    let can_fwd = tab.can_go_forward();

    let mut layout = match family {
        BrowserChromeFamily::ClassicIe => {
            let menu_h = 22;
            let toolbar_h = 36;
            let address_h = 26;
            let status_h = 22;
            let throbber_w = 38;

            let menu_bar_rect = Rect::new(0, 0, w - throbber_w, menu_h);
            let mut menu_items = Vec::with_capacity(IE6_MENU_LABELS.len());
            let mut mx = 6;
            for (idx, &label) in IE6_MENU_LABELS.iter().enumerate() {
                let mw = (label.len() as i32) * 6 + 14;
                menu_items.push(MenuItemLayout {
                    index: idx,
                    label,
                    rect: Rect::new(mx, 2, mw, menu_h - 4),
                });
                mx += mw + 2;
            }

            let toolbar_rect = Rect::new(0, menu_h, w - throbber_w, toolbar_h);
            let mut toolbar_buttons = Vec::with_capacity(IE6_TOOLBAR_BUTTONS.len());
            let mut bx = 4;
            for &kind in &IE6_TOOLBAR_BUTTONS {
                let bw = match kind {
                    ToolbarButtonKind::Back | ToolbarButtonKind::Favorites => 58,
                    ToolbarButtonKind::Forward
                    | ToolbarButtonKind::Refresh
                    | ToolbarButtonKind::History => 54,
                    _ => 46,
                };
                let enabled = match kind {
                    ToolbarButtonKind::Back => can_back,
                    ToolbarButtonKind::Forward => can_fwd,
                    _ => true,
                };
                toolbar_buttons.push(ToolbarButtonLayout {
                    kind,
                    rect: Rect::new(bx, menu_h + 2, bw, toolbar_h - 4),
                    enabled,
                    circular: false,
                });
                bx += bw + 2;
            }

            let throbber_rect = Some(Rect::new(w - throbber_w, 0, throbber_w, menu_h + toolbar_h));
            let addr_y = menu_h + toolbar_h;
            let address_bar_row_rect = Rect::new(0, addr_y, w, address_h);
            let go_w = 42;
            let addr_x = 56;
            let addr_w = (w - addr_x - go_w - 8).max(80);
            let address_input_rect = Rect::new(addr_x, addr_y + 3, addr_w, address_h - 6);
            let go_button_rect = Some(Rect::new(
                address_input_rect.right() + 4,
                addr_y + 3,
                go_w,
                address_h - 6,
            ));

            let status_y = h - status_h;
            let status_bar_rect = Some(Rect::new(0, status_y, w, status_h));
            let zone_w = 132;
            let status_zone_rect = Some(Rect::new(w - zone_w - 2, status_y + 2, zone_w, status_h - 4));
            let vp_y = addr_y + address_h;
            let viewport_rect = Rect::new(0, vp_y, w, (status_y - vp_y).max(20));

            BrowserChromeLayout {
                edition: session.edition,
                family,
                width: w,
                height: h,
                menu_bar_rect,
                menu_items,
                toolbar_rect,
                toolbar_buttons,
                address_bar_row_rect,
                address_input_rect,
                go_button_rect,
                lock_icon_rect: None,
                favorite_star_rect: None,
                throbber_rect,
                tab_strip_rect: None,
                tabs: Vec::new(),
                new_tab_rect: None,
                profile_rect: None,
                profile_flyout_rect: None,
                profile_sync_toggle_rect: None,
                profile_manage_rect: None,
                omnibox_dropdown_rect: None,
                omnibox_suggestion_rects: Vec::new(),
                status_bar_rect,
                status_zone_rect,
                viewport_rect,
                link_hits: Vec::new(),
            }
        }
        BrowserChromeFamily::AeroIe => {
            // Single-row IE 9 / IE 11 Aero/Metro bar: circular Back/Forward +
            // integrated address bar + inline tabs + Home/Favorites/Tools gear.
            let header_h = 40;
            let toolbar_rect = Rect::new(0, 0, w, header_h);
            let back_rect = Rect::new(8, 6, 28, 28);
            let fwd_rect = Rect::new(38, 8, 24, 24);

            let right_btn_w = 26;
            let tools_rect = Rect::new(w - right_btn_w - 6, 7, right_btn_w, 26);
            let fav_rect = Rect::new(tools_rect.x - right_btn_w - 4, 7, right_btn_w, 26);
            let home_rect = Rect::new(fav_rect.x - right_btn_w - 4, 7, right_btn_w, 26);

            let addr_x = fwd_rect.right() + 8;
            let avail_mid = (home_rect.x - addr_x - 8).max(160);
            let addr_w = ((avail_mid * 46) / 100).clamp(140, 320);
            let refresh_w = 22;
            let address_input_rect = Rect::new(addr_x, 8, addr_w - refresh_w, 24);
            let refresh_rect = Rect::new(address_input_rect.right(), 8, refresh_w, 24);

            let tab_area_x = refresh_rect.right() + 6;
            let tab_area_w = (home_rect.x - tab_area_x - 6).max(60);
            let tab_strip_rect = Some(Rect::new(tab_area_x, 6, tab_area_w, 28));

            let tab_count = session.tabs.len().max(1);
            let new_tab_w = 24;
            let max_tabs_w = (tab_area_w - new_tab_w - 4).max(40);
            let each_tab_w = (max_tabs_w / tab_count as i32).clamp(48, 150);
            let mut tabs = Vec::with_capacity(session.tabs.len());
            let mut tx = tab_area_x;
            for (idx, t) in session.tabs.iter().enumerate() {
                let rect = Rect::new(tx, 6, each_tab_w - 2, 28);
                let close_rect = Rect::new(rect.right() - 16, rect.y + 7, 12, 14);
                tabs.push(TabLayout {
                    index: idx,
                    rect,
                    close_rect,
                    active: idx == session.active_tab,
                    title: t.title.clone(),
                });
                tx += each_tab_w;
            }
            let new_tab_rect = Some(Rect::new(tx + 2, 8, new_tab_w, 24));

            let toolbar_buttons = vec![
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::Back,
                    rect: back_rect,
                    enabled: can_back,
                    circular: true,
                },
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::Forward,
                    rect: fwd_rect,
                    enabled: can_fwd,
                    circular: true,
                },
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::Refresh,
                    rect: refresh_rect,
                    enabled: true,
                    circular: false,
                },
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::Home,
                    rect: home_rect,
                    enabled: true,
                    circular: false,
                },
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::Favorites,
                    rect: fav_rect,
                    enabled: true,
                    circular: false,
                },
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::Tools,
                    rect: tools_rect,
                    enabled: true,
                    circular: false,
                },
            ];

            BrowserChromeLayout {
                edition: session.edition,
                family,
                width: w,
                height: h,
                menu_bar_rect: Rect::ZERO,
                menu_items: Vec::new(),
                toolbar_rect,
                toolbar_buttons,
                address_bar_row_rect: toolbar_rect,
                address_input_rect,
                go_button_rect: None,
                lock_icon_rect: Some(Rect::new(address_input_rect.x + 4, 13, 12, 14)),
                favorite_star_rect: Some(fav_rect),
                throbber_rect: None,
                tab_strip_rect,
                tabs,
                new_tab_rect,
                profile_rect: None,
                profile_flyout_rect: None,
                profile_sync_toggle_rect: None,
                profile_manage_rect: None,
                omnibox_dropdown_rect: None,
                omnibox_suggestion_rects: Vec::new(),
                status_bar_rect: None,
                status_zone_rect: None,
                viewport_rect: Rect::new(0, header_h, w, (h - header_h).max(20)),
                link_hits: Vec::new(),
            }
        }
        BrowserChromeFamily::FluentEdge => {
            // Three-row Fluent Microsoft Edge chrome:
            // Row 1 (38px): Tab Search chevron + 8px top-rounded active tab + '+' new tab button.
            // Row 2 (42px): Circular Back/Forward/Reload, 14px full-pill omnibox with lock icon
            //               and Favorites star, Extensions, circular Profile avatar, "...".
            // Row 3 (28px): Favorites Bar (vibeOS, GitHub, Docs).
            let tab_h = EDGE_TAB_STRIP_H;
            let nav_h = EDGE_NAV_TOOLBAR_H;
            let fav_h = EDGE_FAVORITES_BAR_H;
            let tab_strip_rect = Some(Rect::new(0, 0, w, tab_h));

            let tab_count = session.tabs.len().max(1);
            let new_tab_w = 28;
            let tab_start_x = 42;
            let max_tabs_w = (w - tab_start_x - new_tab_w - 16).max(60);
            let each_tab_w = (max_tabs_w / tab_count as i32).clamp(48, 220);
            let mut tabs = Vec::with_capacity(session.tabs.len());
            let mut tx = tab_start_x;
            for (idx, t) in session.tabs.iter().enumerate() {
                let rect = Rect::new(tx, 6, (each_tab_w - 2).max(44), tab_h - 6);
                let close_rect = Rect::new(rect.right() - 22, rect.y + 9, 14, 14);
                tabs.push(TabLayout {
                    index: idx,
                    rect,
                    close_rect,
                    active: idx == session.active_tab,
                    title: t.title.clone(),
                });
                tx += each_tab_w;
            }
            let nt_x = (tx + 4).min((w - new_tab_w - 6).max(tab_start_x));
            let new_tab_rect = Some(Rect::new(nt_x, 8, new_tab_w, 24));

            let toolbar_rect = Rect::new(0, tab_h, w, nav_h);
            let back_rect = Rect::new(8, tab_h + 7, 28, 28);
            let fwd_rect = Rect::new(38, tab_h + 7, 28, 28);
            let reload_rect = Rect::new(68, tab_h + 7, 28, 28);

            let more_rect = Rect::new(w - 36, tab_h + 7, 28, 28);
            let profile_w = 28;
            let profile_rect = Rect::new(more_rect.x - profile_w - 6, tab_h + 7, profile_w, 28);
            let ext_rect = Rect::new(profile_rect.x - 32, tab_h + 7, 28, 28);

            let pill_x = reload_rect.right() + 10;
            let pill_w = (ext_rect.x - pill_x - 10).max(120);
            let address_input_rect = Rect::new(pill_x, tab_h + 7, pill_w, 28);
            let lock_icon_rect = Some(Rect::new(address_input_rect.x + 10, tab_h + 14, 14, 14));
            let favorite_star_rect = Some(Rect::new(
                address_input_rect.right() - 28,
                tab_h + 10,
                22,
                22,
            ));

            let toolbar_buttons = vec![
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::Back,
                    rect: back_rect,
                    enabled: can_back,
                    circular: true,
                },
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::Forward,
                    rect: fwd_rect,
                    enabled: can_fwd,
                    circular: true,
                },
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::Refresh,
                    rect: reload_rect,
                    enabled: true,
                    circular: true,
                },
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::Extensions,
                    rect: ext_rect,
                    enabled: true,
                    circular: true,
                },
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::Profile,
                    rect: profile_rect,
                    enabled: true,
                    circular: true,
                },
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::MoreMenu,
                    rect: more_rect,
                    enabled: true,
                    circular: true,
                },
            ];

            let (profile_flyout_rect, profile_sync_toggle_rect, profile_manage_rect) =
                if session.profile_menu_open {
                    let fw = 252.min((w - 16).max(180));
                    let fh = 184;
                    let fx = (profile_rect.right() - fw).clamp(8, (w - fw - 8).max(8));
                    let fy = profile_rect.bottom() + 6;
                    let flyout = Rect::new(fx, fy, fw, fh);
                    let sync_row = Rect::new(fx + 10, fy + 106, fw - 20, 30);
                    let manage_row = Rect::new(fx + 10, fy + 142, fw - 20, 30);
                    (Some(flyout), Some(sync_row), Some(manage_row))
                } else {
                    (None, None, None)
                };

            let (omnibox_dropdown_rect, omnibox_suggestion_rects) =
                if session.address_focused && !session.omnibox_suggestions.is_empty() {
                    let row_h = 30;
                    let count = session.omnibox_suggestions.len().min(6) as i32;
                    let dd_x = address_input_rect.x;
                    let dd_y = address_input_rect.bottom() + 4;
                    let dd_w = address_input_rect.w;
                    let dd_h = count * row_h + 12;
                    let mut rows = Vec::with_capacity(count as usize);
                    for i in 0..count {
                        rows.push(Rect::new(dd_x + 6, dd_y + 6 + i * row_h, dd_w - 12, row_h));
                    }
                    (Some(Rect::new(dd_x, dd_y, dd_w, dd_h)), rows)
                } else {
                    (None, Vec::new())
                };

            let vp_y = tab_h + nav_h + fav_h;
            BrowserChromeLayout {
                edition: session.edition,
                family,
                width: w,
                height: h,
                menu_bar_rect: Rect::ZERO,
                menu_items: Vec::new(),
                toolbar_rect,
                toolbar_buttons,
                address_bar_row_rect: toolbar_rect,
                address_input_rect,
                go_button_rect: None,
                lock_icon_rect,
                favorite_star_rect,
                throbber_rect: None,
                tab_strip_rect,
                tabs,
                new_tab_rect,
                profile_rect: Some(profile_rect),
                profile_flyout_rect,
                profile_sync_toggle_rect,
                profile_manage_rect,
                omnibox_dropdown_rect,
                omnibox_suggestion_rects,
                status_bar_rect: None,
                status_zone_rect: None,
                viewport_rect: Rect::new(0, vp_y, w, (h - vp_y).max(20)),
                link_hits: Vec::new(),
            }
        }
    };

    layout.link_hits = compute_document_link_hits(session, layout.viewport_rect);
    layout
}

fn compute_document_link_hits(session: &BrowserSession, vp: Rect) -> Vec<LinkHitRect> {
    let mut hits = Vec::new();
    let tab = session.active_tab();
    let pad_x = 16;
    let mut y = vp.y + 14 - tab.scroll_y;
    let max_x = vp.right() - 16;

    for block in &tab.document.blocks {
        let (scale, line_h, left_indent) = match block.kind {
            BlockKind::Heading1 => (2, 22, 0),
            BlockKind::Heading2 => (2, 20, 0),
            BlockKind::Heading3 => (1, 16, 0),
            BlockKind::ListItem => (1, 14, 18),
            BlockKind::Preformatted => (1, 13, 8),
            BlockKind::Paragraph => (1, 14, 0),
            BlockKind::HorizontalRule => {
                y += 12;
                continue;
            }
        };
        let char_w = 6 * scale;
        let mut x = vp.x + pad_x + left_indent;
        if block.kind == BlockKind::Preformatted {
            y += 6;
        }
        for span in &block.spans {
            for line in span.text.split('\n') {
                let text_w = (line.chars().count() as i32) * char_w;
                if x + text_w > max_x && x > vp.x + pad_x + left_indent {
                    x = vp.x + pad_x + left_indent;
                    y += line_h;
                }
                if let Some(href) = &span.href {
                    let rect = Rect::new(x, y, text_w.max(char_w), line_h);
                    if rect.intersects(vp) {
                        hits.push(LinkHitRect {
                            rect,
                            href: href.clone(),
                        });
                    }
                }
                x += text_w;
            }
        }
        y += line_h + 6;
    }
    hits
}

/// Hit-test a point `(x, y)` against the computed browser chrome and links.
pub fn hit_test(layout: &BrowserChromeLayout, x: i32, y: i32) -> Option<HitTarget> {
    if let Some(sync_rect) = layout.profile_sync_toggle_rect {
        if sync_rect.contains_point(x, y) {
            return Some(HitTarget::ProfileSyncToggle);
        }
    }
    if let Some(manage_rect) = layout.profile_manage_rect {
        if manage_rect.contains_point(x, y) {
            return Some(HitTarget::ProfileManageSettings);
        }
    }
    if let Some(flyout) = layout.profile_flyout_rect {
        if flyout.contains_point(x, y) {
            return Some(HitTarget::ProfileFlyout);
        }
    }
    for (idx, r) in layout.omnibox_suggestion_rects.iter().enumerate() {
        if r.contains_point(x, y) {
            return Some(HitTarget::OmniboxSuggestion(idx));
        }
    }
    if let Some(star) = layout.favorite_star_rect {
        if star.contains_point(x, y) {
            return Some(HitTarget::FavoriteStar);
        }
    }
    for tab in &layout.tabs {
        if tab.close_rect.contains_point(x, y) {
            return Some(HitTarget::CloseTab(tab.index));
        }
        if tab.rect.contains_point(x, y) {
            return Some(HitTarget::Tab(tab.index));
        }
    }
    if let Some(nt) = layout.new_tab_rect {
        if nt.contains_point(x, y) {
            return Some(HitTarget::NewTab);
        }
    }
    for item in &layout.menu_items {
        if item.rect.contains_point(x, y) {
            return Some(HitTarget::MenuItem(item.index));
        }
    }
    if let Some(go) = layout.go_button_rect {
        if go.contains_point(x, y) {
            return Some(HitTarget::GoButton);
        }
    }
    for btn in &layout.toolbar_buttons {
        if btn.rect.contains_point(x, y) {
            return Some(HitTarget::ToolbarButton(btn.kind));
        }
    }
    if layout.address_input_rect.contains_point(x, y) {
        return Some(HitTarget::AddressBar);
    }
    if let Some(throbber) = layout.throbber_rect {
        if throbber.contains_point(x, y) {
            return Some(HitTarget::Throbber);
        }
    }
    if let Some(zone) = layout.status_zone_rect {
        if zone.contains_point(x, y) {
            return Some(HitTarget::StatusZone);
        }
    }
    for link in &layout.link_hits {
        if link.rect.contains_point(x, y) {
            return Some(HitTarget::Link(link.href.clone()));
        }
    }
    None
}

/// Update hover state for tabs, close buttons, new-tab `+` button, and profile button.
/// Returns `true` when hover state changed and a repaint is needed.
pub fn handle_hover(
    session: &mut BrowserSession,
    width: i32,
    height: i32,
    x: i32,
    y: i32,
) -> bool {
    let layout = compute_chrome_layout(session, width, height);
    let mut next_tab = None;
    let mut next_close = None;
    let mut next_new_tab = false;
    let mut next_profile = false;

    match hit_test(&layout, x, y) {
        Some(HitTarget::Tab(idx)) => next_tab = Some(idx),
        Some(HitTarget::CloseTab(idx)) => {
            next_tab = Some(idx);
            next_close = Some(idx);
        }
        Some(HitTarget::NewTab) => next_new_tab = true,
        Some(HitTarget::ToolbarButton(ToolbarButtonKind::Profile)) => next_profile = true,
        _ => {}
    }

    let changed = session.hovered_tab != next_tab
        || session.hovered_close_tab != next_close
        || session.hovered_new_tab != next_new_tab
        || session.hovered_profile != next_profile;

    session.hovered_tab = next_tab;
    session.hovered_close_tab = next_close;
    session.hovered_new_tab = next_new_tab;
    session.hovered_profile = next_profile;
    changed
}

/// Dispatch a middle mouse click at `(x, y)` (closes the tab under the cursor).
pub fn handle_middle_click(
    session: &mut BrowserSession,
    width: i32,
    height: i32,
    x: i32,
    y: i32,
) -> BrowserAction {
    let layout = compute_chrome_layout(session, width, height);
    match hit_test(&layout, x, y) {
        Some(HitTarget::Tab(idx)) | Some(HitTarget::CloseTab(idx)) => {
            if session.close_tab(idx) {
                BrowserAction::ClosedTab(idx)
            } else {
                BrowserAction::NoOp
            }
        }
        _ => BrowserAction::NoOp,
    }
}

/// Dispatch a mouse click at `(x, y)` against `session` and return the resulting action.
pub fn handle_click(
    session: &mut BrowserSession,
    width: i32,
    height: i32,
    x: i32,
    y: i32,
) -> BrowserAction {
    let layout = compute_chrome_layout(session, width, height);
    let Some(target) = hit_test(&layout, x, y) else {
        if session.profile_menu_open {
            session.profile_menu_open = false;
            return BrowserAction::ToggledProfileMenu(false);
        }
        if layout.family == BrowserChromeFamily::FluentEdge {
            for item in edge_favorites_bar_items(layout.width) {
                if item.rect.contains_point(x, y) {
                    session.navigate(item.url);
                    return BrowserAction::Navigated(session.active_tab().url.clone());
                }
            }
            if session.active_tab().url.eq_ignore_ascii_case("edge://newtab") {
                let ntp = compute_edge_ntp_layout(layout.viewport_rect);
                if ntp.search_pill.contains_point(x, y) {
                    session.focus_address_bar();
                    return BrowserAction::FocusedAddressBar;
                }
                for card in ntp.cards {
                    if card.rect.contains_point(x, y) {
                        session.navigate(card.url);
                        return BrowserAction::Navigated(session.active_tab().url.clone());
                    }
                }
            }
        }
        session.open_menu_index = None;
        session.blur_address_bar();
        return BrowserAction::NoOp;
    };

    let dismiss_profile_on_other = !matches!(
        target,
        HitTarget::ToolbarButton(ToolbarButtonKind::Profile)
            | HitTarget::ProfileFlyout
            | HitTarget::ProfileSyncToggle
            | HitTarget::ProfileManageSettings
    );
    if dismiss_profile_on_other {
        session.profile_menu_open = false;
    }
    if !matches!(target, HitTarget::AddressBar | HitTarget::OmniboxSuggestion(_)) {
        session.blur_address_bar();
    }

    match target {
        HitTarget::MenuItem(idx) => {
            session.open_menu_index = if session.open_menu_index == Some(idx) {
                None
            } else {
                Some(idx)
            };
            BrowserAction::ToggledMenu(session.open_menu_index)
        }
        HitTarget::ToolbarButton(kind) => match kind {
            ToolbarButtonKind::Back => {
                if session.go_back() {
                    BrowserAction::WentBack
                } else {
                    BrowserAction::NoOp
                }
            }
            ToolbarButtonKind::Forward => {
                if session.go_forward() {
                    BrowserAction::WentForward
                } else {
                    BrowserAction::NoOp
                }
            }
            ToolbarButtonKind::Stop => {
                session.stop();
                BrowserAction::Stopped
            }
            ToolbarButtonKind::Refresh => {
                session.refresh();
                BrowserAction::Refreshed
            }
            ToolbarButtonKind::Home => {
                session.go_home();
                BrowserAction::Navigated(session.active_tab().url.clone())
            }
            ToolbarButtonKind::Search => {
                session.navigate("windows");
                BrowserAction::Navigated(session.active_tab().url.clone())
            }
            ToolbarButtonKind::Favorites => {
                session.favorites_panel_open = !session.favorites_panel_open;
                BrowserAction::ToggledFavoritesPanel(session.favorites_panel_open)
            }
            ToolbarButtonKind::History => {
                session.history_panel_open = !session.history_panel_open;
                BrowserAction::ToggledHistoryPanel(session.history_panel_open)
            }
            ToolbarButtonKind::Profile => {
                session.profile_menu_open = !session.profile_menu_open;
                BrowserAction::ToggledProfileMenu(session.profile_menu_open)
            }
            ToolbarButtonKind::Tools
            | ToolbarButtonKind::Extensions
            | ToolbarButtonKind::MoreMenu => BrowserAction::NoOp,
        },
        HitTarget::AddressBar => {
            session.focus_address_bar();
            BrowserAction::FocusedAddressBar
        }
        HitTarget::OmniboxSuggestion(idx) => {
            if let Some(url) = session.omnibox_suggestions.get(idx).map(|s| s.url.clone()) {
                session.navigate(&url);
                BrowserAction::Navigated(session.active_tab().url.clone())
            } else {
                BrowserAction::NoOp
            }
        }
        HitTarget::ProfileFlyout => BrowserAction::NoOp,
        HitTarget::ProfileSyncToggle => {
            session.profile_sync_enabled = !session.profile_sync_enabled;
            BrowserAction::ToggledProfileSync(session.profile_sync_enabled)
        }
        HitTarget::ProfileManageSettings => {
            session.profile_menu_open = false;
            session.navigate("edge://settings/profiles");
            BrowserAction::OpenedProfileSettings
        }
        HitTarget::GoButton => {
            let input = session.active_tab().address_input.clone();
            session.navigate(&input);
            BrowserAction::Navigated(session.active_tab().url.clone())
        }
        HitTarget::FavoriteStar => {
            let added = session.toggle_current_favorite();
            BrowserAction::ToggledFavorite(added)
        }
        HitTarget::Tab(idx) => {
            session.select_tab(idx);
            BrowserAction::SelectedTab(idx)
        }
        HitTarget::CloseTab(idx) => {
            session.close_tab(idx);
            BrowserAction::ClosedTab(idx)
        }
        HitTarget::NewTab => {
            let idx = session.new_tab(None);
            BrowserAction::OpenedNewTab(idx)
        }
        HitTarget::Link(href) => {
            session.click_link(&href);
            BrowserAction::Navigated(session.active_tab().url.clone())
        }
        HitTarget::Throbber | HitTarget::StatusZone => BrowserAction::NoOp,
    }
}

/// Render the entire browser window (edition-authentic chrome + HTML document)
/// into a tightly-packed `width * height * 4` RGBA32 pixel buffer.
pub fn render_browser_rgba32(session: &BrowserSession, width: u32, height: u32) -> Vec<u8> {
    let w = width.max(320) as i32;
    let h = height.max(200) as i32;
    let mut fb = Framebuffer::new(w, h, Rgba::from_hex(0xFFFFFF));
    let layout = compute_chrome_layout(session, w, h);

    match layout.family {
        BrowserChromeFamily::ClassicIe => render_classic_ie(&mut fb, session, &layout),
        BrowserChromeFamily::AeroIe => render_aero_ie(&mut fb, session, &layout),
        BrowserChromeFamily::FluentEdge => render_fluent_edge(&mut fb, session, &layout),
    }

    render_document_viewport(&mut fb, session, &layout);
    if layout.family == BrowserChromeFamily::FluentEdge {
        render_edge_overlays(&mut fb, session, &layout);
    }
    fb.pixels
}

fn render_classic_ie(fb: &mut Framebuffer, session: &BrowserSession, layout: &BrowserChromeLayout) {
    let is_luna = session.edition.is_luna();
    let face = if is_luna {
        Rgba::from_hex(0xECE9D8)
    } else {
        Rgba::from_hex(0xD4D0C8)
    };
    let hi = Rgba::from_hex(0xFFFFFF);
    let shadow = if is_luna {
        Rgba::from_hex(0xACA899)
    } else {
        Rgba::from_hex(0x808080)
    };
    let dark_shadow = Rgba::from_hex(0x404040);
    let text_color = Rgba::from_hex(0x000000);
    let disabled_color = Rgba::from_hex(0x808080);

    // Menu bar
    fb.fill_rect(layout.menu_bar_rect, face);
    fb.hline(
        0,
        layout.menu_bar_rect.right(),
        layout.menu_bar_rect.bottom() - 1,
        shadow,
    );
    for item in &layout.menu_items {
        if session.open_menu_index == Some(item.index) {
            let sel = if is_luna {
                Rgba::from_hex(0x316AC5)
            } else {
                Rgba::from_hex(0x0A246A)
            };
            fb.fill_rect(item.rect, sel);
            fb.draw_text(
                item.rect.x + 6,
                item.rect.y + 5,
                item.label,
                Rgba::from_hex(0xFFFFFF),
                1,
                false,
                false,
            );
        } else {
            fb.draw_text(
                item.rect.x + 6,
                item.rect.y + 5,
                item.label,
                text_color,
                1,
                false,
                false,
            );
        }
    }

    // Standard Buttons toolbar
    fb.fill_rect(layout.toolbar_rect, face);
    fb.hline(0, layout.toolbar_rect.right(), layout.toolbar_rect.y, hi);
    fb.hline(
        0,
        layout.toolbar_rect.right(),
        layout.toolbar_rect.bottom() - 1,
        shadow,
    );
    for btn in &layout.toolbar_buttons {
        if !is_luna {
            fb.draw_bevel(btn.rect, hi, shadow, false);
        }
        let icon_color = if !btn.enabled {
            disabled_color
        } else {
            match btn.kind {
                ToolbarButtonKind::Back | ToolbarButtonKind::Forward => {
                    if is_luna {
                        Rgba::from_hex(0x2EA63E)
                    } else {
                        Rgba::from_hex(0x006600)
                    }
                }
                ToolbarButtonKind::Stop => Rgba::from_hex(0xCC2222),
                ToolbarButtonKind::Refresh => Rgba::from_hex(0x2B7A2B),
                ToolbarButtonKind::Home => Rgba::from_hex(0x215DC6),
                ToolbarButtonKind::Search => Rgba::from_hex(0x3366AA),
                ToolbarButtonKind::Favorites => Rgba::from_hex(0xD4A017),
                ToolbarButtonKind::History => Rgba::from_hex(0x2E7D32),
                _ => text_color,
            }
        };
        let cx = btn.rect.x + btn.rect.w / 2;
        let cy = btn.rect.y + 10;
        draw_toolbar_icon(fb, btn.kind, cx, cy, icon_color);
        let lbl = btn.kind.label();
        let lbl_style = TextStyle::regular(11.0);
        let lbl_w = measure_text_px(lbl, lbl_style);
        fb.draw_text_styled(
            btn.rect.x + ((btn.rect.w - lbl_w) / 2).max(1),
            btn.rect.y + 21,
            lbl,
            if btn.enabled { text_color } else { disabled_color },
            lbl_style,
            btn.rect.right() - 1,
        );
    }

    // Animated right-side throbber
    if let Some(tr) = layout.throbber_rect {
        let bg = if is_luna {
            Rgba::from_hex(0x0B2B6B)
        } else {
            Rgba::from_hex(0x000000)
        };
        fb.fill_rect(tr, bg);
        fb.draw_bevel(tr, shadow, hi, true);
        let cx = tr.x + tr.w / 2;
        let cy = tr.y + tr.h / 2;
        let phase = session.throbber_frame as i32;
        // Spinning orbital ring + Windows flag / IE 'e' emblem
        let ring_r = 10 + (phase % 3);
        fb.stroke_circle(cx, cy, ring_r, Rgba::from_hex(0x4EA3FF));
        let flag_shift = if session.active_tab().loading {
            (phase % 4) - 1
        } else {
            0
        };
        fb.fill_rect(
            Rect::new(cx - 6 + flag_shift, cy - 6, 5, 5),
            Rgba::from_hex(0xF25022),
        );
        fb.fill_rect(
            Rect::new(cx + 1 + flag_shift, cy - 6, 5, 5),
            Rgba::from_hex(0x7FBA00),
        );
        fb.fill_rect(
            Rect::new(cx - 6 - flag_shift, cy + 1, 5, 5),
            Rgba::from_hex(0x00A4EF),
        );
        fb.fill_rect(
            Rect::new(cx + 1 - flag_shift, cy + 1, 5, 5),
            Rgba::from_hex(0xFFB900),
        );
    }

    // Address bar row
    fb.fill_rect(layout.address_bar_row_rect, face);
    fb.hline(
        0,
        layout.address_bar_row_rect.right(),
        layout.address_bar_row_rect.y,
        hi,
    );
    fb.hline(
        0,
        layout.address_bar_row_rect.right(),
        layout.address_bar_row_rect.bottom() - 1,
        shadow,
    );
    fb.draw_text(
        8,
        layout.address_bar_row_rect.y + 9,
        "Address",
        text_color,
        1,
        false,
        false,
    );
    fb.fill_rect(layout.address_input_rect, Rgba::from_hex(0xFFFFFF));
    fb.draw_bevel(layout.address_input_rect, shadow, hi, true);
    let url_display = truncate_to_width(&session.active_tab().address_input, layout.address_input_rect.w - 12, 6);
    fb.draw_text(
        layout.address_input_rect.x + 6,
        layout.address_input_rect.y + 6,
        &url_display,
        text_color,
        1,
        false,
        false,
    );

    if let Some(go) = layout.go_button_rect {
        fb.fill_rect(go, face);
        fb.draw_bevel(go, hi, dark_shadow, false);
        fb.fill_rect(
            Rect::new(go.x + 4, go.y + 5, 10, 10),
            Rgba::from_hex(0x2EA63E),
        );
        fb.draw_text(go.x + 18, go.y + 6, "Go", text_color, 1, true, false);
    }

    // Bottom status bar
    if let Some(sb) = layout.status_bar_rect {
        fb.fill_rect(sb, face);
        fb.hline(0, sb.right(), sb.y, hi);
        let status_pane = Rect::new(2, sb.y + 2, sb.w - 140, sb.h - 4);
        fb.draw_bevel(status_pane, shadow, hi, true);
        let status_txt = truncate_to_width(&session.active_tab().status_text, status_pane.w - 12, 6);
        fb.draw_text(
            status_pane.x + 6,
            status_pane.y + 5,
            &status_txt,
            text_color,
            1,
            false,
            false,
        );

        if let Some(zr) = layout.status_zone_rect {
            fb.draw_bevel(zr, shadow, hi, true);
            draw_zone_icon(fb, session.active_tab().zone, zr.x + 10, zr.y + zr.h / 2);
            fb.draw_text(
                zr.x + 22,
                zr.y + 5,
                session.active_tab().zone.label(),
                text_color,
                1,
                false,
                false,
            );
        }
    }
}

fn render_aero_ie(fb: &mut Framebuffer, session: &BrowserSession, layout: &BrowserChromeLayout) {
    let is_win7 = session.edition == BrowserEdition::Win7;
    if is_win7 {
        fb.fill_vertical_gradient(
            layout.toolbar_rect,
            Rgba::from_hex(0xD8E9FA),
            Rgba::from_hex(0xA9C9EA),
        );
    } else {
        // Win 8.1 flat Metro IE 11 header
        fb.fill_rect(layout.toolbar_rect, Rgba::from_hex(0xEAEFF5));
    }
    fb.hline(
        0,
        layout.toolbar_rect.right(),
        layout.toolbar_rect.bottom() - 1,
        Rgba::from_hex(0x7B99B8),
    );

    // Integrated address bar
    let addr_radii = CornerRadii::uniform(if is_win7 { 4.0 } else { 2.0 });
    fb.fill_rounded_rect_sdf(layout.address_input_rect, addr_radii, Rgba::from_hex(0xFFFFFF));
    fb.stroke_rounded_rect_sdf(
        layout.address_input_rect,
        addr_radii,
        1.0,
        Rgba::from_hex(0x7A9BB8),
    );
    if session.active_tab().is_https {
        if let Some(lr) = layout.lock_icon_rect {
            draw_edge_padlock_icon(fb, lr, Rgba::from_hex(0x2E7D32));
        }
    }
    let url_x = layout.address_input_rect.x + if session.active_tab().is_https { 22 } else { 8 };
    let url_clip = layout.address_input_rect.right() - 6;
    let url_style = TextStyle::regular(11.0);
    let url_txt = truncate_to_width_styled(
        &session.active_tab().address_input,
        (url_clip - url_x).max(12),
        url_style,
    );
    fb.draw_text_styled(
        url_x,
        layout.address_input_rect.y + 7,
        &url_txt,
        Rgba::from_hex(0x111111),
        url_style,
        url_clip,
    );

    // Inline tab strip
    let tab_radii = CornerRadii::top_only(if is_win7 { 4.0 } else { 2.0 });
    for tab in &layout.tabs {
        let tab_bg = if tab.active {
            Rgba::from_hex(0xFFFFFF)
        } else if is_win7 {
            Rgba::from_hex(0xC5DBF2)
        } else {
            Rgba::from_hex(0xDCE4EE)
        };
        fb.fill_rounded_rect_sdf(tab.rect, tab_radii, tab_bg);
        fb.stroke_rounded_rect_sdf(tab.rect, tab_radii, 1.0, Rgba::from_hex(0x7B99B8));
        let title_style = TextStyle::new(11.0, tab.active, false, false);
        let title_clip = (tab.close_rect.x - 4).max(tab.rect.x + 6);
        let title = truncate_to_width_styled(&tab.title, title_clip - (tab.rect.x + 6), title_style);
        fb.draw_text_styled(
            tab.rect.x + 6,
            tab.rect.y + 8,
            &title,
            Rgba::from_hex(0x111111),
            title_style,
            title_clip,
        );
        let ccx = tab.close_rect.x as f32 + tab.close_rect.w as f32 * 0.5;
        let ccy = tab.close_rect.y as f32 + tab.close_rect.h as f32 * 0.5;
        let x_col = Rgba::from_hex(0x555F6B);
        fb.draw_aa_line(ccx - 2.8, ccy - 2.8, ccx + 2.8, ccy + 2.8, 1.2, x_col);
        fb.draw_aa_line(ccx + 2.8, ccy - 2.8, ccx - 2.8, ccy + 2.8, 1.2, x_col);
    }
    if let Some(nt) = layout.new_tab_rect {
        let nt_radii = CornerRadii::uniform(if is_win7 { 4.0 } else { 2.0 });
        fb.fill_rounded_rect_sdf(nt, nt_radii, Rgba::from_hex(0xCFE2F5));
        fb.stroke_rounded_rect_sdf(nt, nt_radii, 1.0, Rgba::from_hex(0x7B99B8));
        let ncx = nt.x as f32 + nt.w as f32 * 0.5;
        let ncy = nt.y as f32 + nt.h as f32 * 0.5;
        let plus_col = Rgba::from_hex(0x1B3F66);
        fb.draw_aa_line(ncx - 4.0, ncy, ncx + 4.0, ncy, 1.4, plus_col);
        fb.draw_aa_line(ncx, ncy - 4.0, ncx, ncy + 4.0, 1.4, plus_col);
    }

    // Circular Aero Back/Forward buttons + Refresh + Home/Favorites/Tools
    for btn in &layout.toolbar_buttons {
        let cx = btn.rect.x + btn.rect.w / 2;
        let cy = btn.rect.y + btn.rect.h / 2;
        if btn.circular {
            let r = btn.rect.w as f32 * 0.5;
            let fcx = btn.rect.x as f32 + r;
            let fcy = btn.rect.y as f32 + btn.rect.h as f32 * 0.5;
            let fill = if btn.enabled {
                if is_win7 {
                    Rgba::from_hex(0x2F84D6)
                } else {
                    Rgba::from_hex(0x0078D7)
                }
            } else {
                Rgba::from_hex(0xB8C7D6)
            };
            fb.fill_aa_circle(fcx, fcy, r - 0.5, fill);
            fb.draw_aa_arc(
                fcx,
                fcy,
                r - 0.8,
                1.2,
                0.0,
                std::f32::consts::TAU,
                Rgba::new(255, 255, 255, 210),
            );
            draw_toolbar_icon(fb, btn.kind, cx, cy, Rgba::from_hex(0xFFFFFF));
        } else {
            let fg = if btn.kind == ToolbarButtonKind::Favorites
                && session.is_favorite(&session.active_tab().url)
            {
                Rgba::from_hex(0xE0A800)
            } else {
                Rgba::from_hex(0x2B4C73)
            };
            if btn.kind == ToolbarButtonKind::Refresh {
                let r_radii = CornerRadii::uniform(3.0);
                fb.fill_rounded_rect_sdf(btn.rect, r_radii, Rgba::from_hex(0xF5F8FC));
                fb.stroke_rounded_rect_sdf(btn.rect, r_radii, 1.0, Rgba::from_hex(0x7A9BB8));
            }
            draw_toolbar_icon(fb, btn.kind, cx, cy, fg);
        }
    }
}

fn render_fluent_edge(
    fb: &mut Framebuffer,
    session: &BrowserSession,
    layout: &BrowserChromeLayout,
) {
    let is_win11 = session.edition == BrowserEdition::Win11;
    let strip_bg = if is_win11 {
        Rgba::from_hex(0xE7EEF6)
    } else {
        Rgba::from_hex(0xDEE1E6)
    };
    let toolbar_bg = if is_win11 {
        Rgba::from_hex(0xF7F7F7)
    } else {
        Rgba::from_hex(0xFFFFFF)
    };
    let divider_color = if is_win11 {
        Rgba::from_hex(0xC5CEDB)
    } else {
        Rgba::from_hex(0xC4C8CE)
    };
    let top_hairline = if is_win11 {
        Rgba::from_hex(0xD6DEE8)
    } else {
        Rgba::from_hex(0xD5D8DE)
    };

    if let Some(ts) = layout.tab_strip_rect {
        fb.fill_rect(ts, strip_bg);
    }

    // Left Tab Search chevron button
    let tab_search_rect = Rect::new(8, 7, 26, 24);
    fb.fill_rounded_rect_sdf(
        tab_search_rect,
        CornerRadii::uniform(6.0),
        Rgba::new(0, 0, 0, if is_win11 { 12 } else { 14 }),
    );
    let scx = tab_search_rect.x as f32 + tab_search_rect.w as f32 * 0.5;
    let scy = tab_search_rect.y as f32 + tab_search_rect.h as f32 * 0.5;
    let chevron_col = Rgba::from_hex(0x42464D);
    fb.draw_aa_line(scx - 4.0, scy - 1.5, scx, scy + 2.5, 1.4, chevron_col);
    fb.draw_aa_line(scx, scy + 2.5, scx + 4.0, scy - 1.5, 1.4, chevron_col);
    fb.vline(38, 12, 26, divider_color);

    // Fluent tabs: active tab has smooth 8px top-only SDF rounding merged into the toolbar
    let mut active_tab_rect: Option<Rect> = None;
    for (idx, tab) in layout.tabs.iter().enumerate() {
        if tab.active {
            active_tab_rect = Some(tab.rect);
            let tab_radii = CornerRadii::top_only(8.0);
            fb.fill_rounded_rect_sdf(tab.rect, tab_radii, toolbar_bg);
            fb.stroke_rounded_rect_sdf(tab.rect, tab_radii, 1.0, Rgba::new(0, 0, 0, 22));
            // Clear bottom border row so active tab merges cleanly into toolbar
            fb.hline(
                tab.rect.x + 1,
                tab.rect.right() - 1,
                tab.rect.bottom() - 1,
                toolbar_bg,
            );
        } else {
            if session.hovered_tab == Some(tab.index) {
                let hover_rect = Rect::new(tab.rect.x + 1, tab.rect.y + 1, tab.rect.w - 2, tab.rect.h - 2);
                fb.fill_rounded_rect_sdf(
                    hover_rect,
                    CornerRadii::top_only(7.0),
                    Rgba::new(0, 0, 0, 14),
                );
            }
            let next_active = layout
                .tabs
                .get(idx + 1)
                .map(|t| t.active)
                .unwrap_or(false);
            if !next_active && session.hovered_tab != Some(tab.index) {
                fb.vline(tab.rect.right() + 1, 13, 25, divider_color);
            }
        }

        // Small rounded site favicon badge
        let fav_badge = Rect::new(tab.rect.x + 10, tab.rect.y + 10, 12, 12);
        let badge_col = if tab.active {
            Rgba::from_hex(0x0078D4)
        } else {
            Rgba::from_hex(0x6B8299)
        };
        fb.fill_rounded_rect_sdf(fav_badge, CornerRadii::uniform(3.0), badge_col);
        fb.fill_rounded_rect_sdf(
            Rect::new(fav_badge.x + 3, fav_badge.y + 3, 6, 6),
            CornerRadii::uniform(3.0),
            Rgba::from_hex(0x7EE3F0),
        );

        // Tab title via ported::text_render
        let title_x = tab.rect.x + 28;
        let title_clip = (tab.close_rect.x - 4).max(title_x);
        let title_style = TextStyle::new(12.0, tab.active, false, false);
        let title_color = if tab.active {
            Rgba::from_hex(0x1F1F1F)
        } else {
            Rgba::from_hex(0x494D54)
        };
        let title = truncate_to_width_styled(&tab.title, title_clip - title_x, title_style);
        fb.draw_text_styled(
            title_x,
            tab.rect.y + 10,
            &title,
            title_color,
            title_style,
            title_clip,
        );

        // Crisp vector 'x' close icon with circular hover pill
        let ccx = tab.close_rect.x as f32 + tab.close_rect.w as f32 * 0.5;
        let ccy = tab.close_rect.y as f32 + tab.close_rect.h as f32 * 0.5;
        if session.hovered_close_tab == Some(tab.index) {
            fb.fill_aa_circle(ccx, ccy, 7.5, Rgba::new(0, 0, 0, 24));
        }
        let x_col = if session.hovered_close_tab == Some(tab.index) {
            Rgba::from_hex(0x1F1F1F)
        } else {
            Rgba::from_hex(0x5F6368)
        };
        fb.draw_aa_line(ccx - 3.0, ccy - 3.0, ccx + 3.0, ccy + 3.0, 1.3, x_col);
        fb.draw_aa_line(ccx + 3.0, ccy - 3.0, ccx - 3.0, ccy + 3.0, 1.3, x_col);
    }

    // Crisp '+' New Tab button with hover state
    if let Some(nt) = layout.new_tab_rect {
        let nt_alpha = if session.hovered_new_tab { 26 } else { 12 };
        fb.fill_rounded_rect_sdf(nt, CornerRadii::uniform(12.0), Rgba::new(0, 0, 0, nt_alpha));
        let ncx = nt.x as f32 + nt.w as f32 * 0.5;
        let ncy = nt.y as f32 + nt.h as f32 * 0.5;
        let plus_col = Rgba::from_hex(0x3C4043);
        fb.draw_aa_line(ncx - 4.5, ncy, ncx + 4.5, ncy, 1.5, plus_col);
        fb.draw_aa_line(ncx, ncy - 4.5, ncx, ncy + 4.5, 1.5, plus_col);
    }

    // Fluent navigation toolbar
    fb.fill_rect(layout.toolbar_rect, toolbar_bg);
    // Top hairline everywhere except beneath the active tab
    if let Some(at) = active_tab_rect {
        fb.hline(0, at.x + 1, layout.toolbar_rect.y, top_hairline);
        fb.hline(
            at.right() - 1,
            layout.toolbar_rect.right(),
            layout.toolbar_rect.y,
            top_hairline,
        );
    } else {
        fb.hline(0, layout.toolbar_rect.right(), layout.toolbar_rect.y, top_hairline);
    }

    // Smooth 14px full-pill Omnibox (#EFEFEF idle / #FFFFFF focused with #0067C0 2px focus ring)
    let pill = layout.address_input_rect;
    let pill_radii = CornerRadii::uniform(14.0);
    let pill_bg = if session.address_focused {
        Rgba::from_hex(0xFFFFFF)
    } else {
        Rgba::from_hex(0xEFEFEF)
    };
    fb.fill_rounded_rect_sdf(pill, pill_radii, pill_bg);
    if session.address_focused {
        fb.stroke_rounded_rect_sdf(pill, pill_radii, 2.0, Rgba::from_hex(0x0067C0));
    } else {
        fb.stroke_rounded_rect_sdf(pill, pill_radii, 1.0, Rgba::new(0, 0, 0, 18));
    }

    // Padlock security icon on left of omnibox pill
    if let Some(lr) = layout.lock_icon_rect {
        let lock_color = if session.active_tab().is_https {
            Rgba::from_hex(0x107C10)
        } else {
            Rgba::from_hex(0x5F6368)
        };
        draw_edge_padlock_icon(fb, lr, lock_color);
    }

    // Clean URL text inside omnibox pill via ported::text_render
    let url_x = pill.x + 30;
    let url_clip = layout
        .favorite_star_rect
        .map(|s| s.x - 6)
        .unwrap_or(pill.right() - 12);
    let url_style = TextStyle::regular(12.0);
    let url_txt = truncate_to_width_styled(
        &session.active_tab().address_input,
        (url_clip - url_x).max(20),
        url_style,
    );
    if session.address_focused && session.address_selected_all && !url_txt.is_empty() {
        let sel_w = (measure_text_px(&url_txt, url_style) + 4).min((url_clip - url_x).max(0));
        fb.fill_rounded_rect_sdf(
            Rect::new(url_x - 2, pill.y + 5, sel_w, 18),
            CornerRadii::uniform(3.0),
            Rgba::from_hex(0xCCE4F7),
        );
    }
    fb.draw_text_styled(
        url_x,
        pill.y + 8,
        &url_txt,
        Rgba::from_hex(0x202124),
        url_style,
        url_clip,
    );

    // Bookmark star icon inside right side of omnibox pill
    if let Some(sr) = layout.favorite_star_rect {
        let is_fav = session.is_favorite(&session.active_tab().url);
        let star_color = if is_fav {
            Rgba::from_hex(0x0067C0)
        } else {
            Rgba::from_hex(0x5F6368)
        };
        draw_edge_star_icon(
            fb,
            sr.x as f32 + sr.w as f32 * 0.5,
            sr.y as f32 + sr.h as f32 * 0.5,
            6.0,
            star_color,
            is_fav,
        );
    }

    // Back, Forward, Reload, Extensions, circular Profile avatar, "..."
    for btn in &layout.toolbar_buttons {
        let cx = btn.rect.x as f32 + btn.rect.w as f32 * 0.5;
        let cy = btn.rect.y as f32 + btn.rect.h as f32 * 0.5;
        match btn.kind {
            ToolbarButtonKind::Back | ToolbarButtonKind::Forward | ToolbarButtonKind::Refresh => {
                if btn.enabled {
                    fb.fill_rounded_rect_sdf(
                        btn.rect,
                        CornerRadii::uniform(14.0),
                        Rgba::new(0, 0, 0, 10),
                    );
                }
                let color = if btn.enabled {
                    Rgba::from_hex(0x3C4043)
                } else {
                    Rgba::from_hex(0xB4B8BF)
                };
                match btn.kind {
                    ToolbarButtonKind::Back => draw_edge_arrow_icon(fb, cx, cy, true, color),
                    ToolbarButtonKind::Forward => draw_edge_arrow_icon(fb, cx, cy, false, color),
                    ToolbarButtonKind::Refresh => draw_edge_reload_icon(fb, cx, cy, color),
                    _ => {}
                }
            }
            ToolbarButtonKind::Extensions => {
                fb.fill_rounded_rect_sdf(
                    btn.rect,
                    CornerRadii::uniform(14.0),
                    Rgba::new(0, 0, 0, 8),
                );
                draw_edge_puzzle_icon(fb, cx, cy, Rgba::from_hex(0x3C4043));
            }
            ToolbarButtonKind::Profile => {
                let bg_alpha = if session.profile_menu_open || session.hovered_profile {
                    20
                } else {
                    8
                };
                fb.fill_rounded_rect_sdf(
                    btn.rect,
                    CornerRadii::uniform(14.0),
                    Rgba::new(0, 0, 0, bg_alpha),
                );
                fb.fill_aa_circle_avatar(cx, cy, 11.5);
                fb.draw_aa_arc(
                    cx,
                    cy,
                    11.5,
                    1.0,
                    0.0,
                    std::f32::consts::TAU,
                    Rgba::new(0, 0, 0, 28),
                );
                if session.profile_menu_open || session.hovered_profile {
                    fb.draw_aa_arc(
                        cx,
                        cy,
                        13.2,
                        1.4,
                        0.0,
                        std::f32::consts::TAU,
                        Rgba::from_hex(0x0067C0),
                    );
                }
            }
            ToolbarButtonKind::MoreMenu => {
                fb.fill_rounded_rect_sdf(
                    btn.rect,
                    CornerRadii::uniform(14.0),
                    Rgba::new(0, 0, 0, 8),
                );
                let dot = Rgba::from_hex(0x3C4043);
                for dx in [-5.0_f32, 0.0, 5.0] {
                    fb.fill_aa_circle(cx + dx, cy, 1.4, dot);
                }
            }
            _ => {
                let color = if btn.enabled {
                    Rgba::from_hex(0x3C4043)
                } else {
                    Rgba::from_hex(0xB8BDC4)
                };
                draw_toolbar_icon(fb, btn.kind, cx as i32, cy as i32, color);
            }
        }
    }

    // Favorites Bar (vibeOS, GitHub, Docs)
    let fav_bar = Rect::new(
        0,
        EDGE_TAB_STRIP_H + EDGE_NAV_TOOLBAR_H,
        layout.width,
        EDGE_FAVORITES_BAR_H,
    );
    fb.fill_rect(fav_bar, toolbar_bg);
    fb.hline(0, fav_bar.right(), fav_bar.bottom() - 1, Rgba::from_hex(0xE1E3E6));

    let fav_style = TextStyle::regular(11.0);
    for item in edge_favorites_bar_items(layout.width) {
        fb.fill_rounded_rect_sdf(item.rect, CornerRadii::uniform(6.0), Rgba::new(0, 0, 0, 6));
        let badge = Rect::new(item.rect.x + 4, item.rect.y + 3, 16, 16);
        fb.fill_rounded_rect_sdf(badge, CornerRadii::uniform(4.0), Rgba::from_hex(0xFFFFFF));
        fb.stroke_rounded_rect_sdf(
            badge,
            CornerRadii::uniform(4.0),
            1.0,
            Rgba::new(0, 0, 0, 14),
        );
        draw_edge_site_icon(
            fb,
            badge.x as f32 + badge.w as f32 * 0.5,
            badge.y as f32 + badge.h as f32 * 0.5,
            0.44,
            item.icon,
        );
    fb.draw_text_styled(
        badge.right() + 6,
        item.rect.y + 6,
        item.label,
        Rgba::from_hex(0x2B2E33),
        fav_style,
        item.rect.right() - 4,
    );
    }
}

fn render_edge_overlays(
    fb: &mut Framebuffer,
    session: &BrowserSession,
    layout: &BrowserChromeLayout,
) {
    // 1. Live Omnibox Autocomplete Dropdown
    if let Some(dd) = layout.omnibox_dropdown_rect {
        let radii = CornerRadii::uniform(10.0);
        fb.fill_rounded_rect_sdf(
            Rect::new(dd.x, dd.y + 2, dd.w, dd.h),
            radii,
            Rgba::new(0, 0, 0, 22),
        );
        fb.fill_rounded_rect_sdf(dd, radii, Rgba::from_hex(0xFFFFFF));
        fb.stroke_rounded_rect_sdf(dd, radii, 1.0, Rgba::from_hex(0xD6DCE5));

        let title_style = TextStyle::regular(12.0);
        let url_style = TextStyle::regular(11.0);
        for (idx, row) in layout.omnibox_suggestion_rects.iter().enumerate() {
            let Some(sug) = session.omnibox_suggestions.get(idx) else {
                break;
            };
            let selected = session.omnibox_selected_index == Some(idx);
            if selected {
                fb.fill_rounded_rect_sdf(
                    *row,
                    CornerRadii::uniform(6.0),
                    Rgba::from_hex(0xE8F1FA),
                );
            }
            let icx = row.x as f32 + 14.0;
            let icy = row.y as f32 + row.h as f32 * 0.5;
            match sug.kind {
                OmniboxSuggestionKind::Bookmark => {
                    draw_edge_star_icon(fb, icx, icy, 5.2, Rgba::from_hex(0x0067C0), true);
                }
                OmniboxSuggestionKind::History => {
                    fb.draw_aa_arc(
                        icx,
                        icy,
                        4.8,
                        1.2,
                        0.0,
                        std::f32::consts::TAU,
                        Rgba::from_hex(0x5F6368),
                    );
                    fb.draw_aa_line(icx, icy - 2.6, icx, icy, 1.2, Rgba::from_hex(0x5F6368));
                    fb.draw_aa_line(icx, icy, icx + 2.4, icy + 1.0, 1.2, Rgba::from_hex(0x5F6368));
                }
                OmniboxSuggestionKind::Search => {
                    fb.draw_aa_arc(
                        icx - 1.0,
                        icy - 1.0,
                        3.8,
                        1.3,
                        0.0,
                        std::f32::consts::TAU,
                        Rgba::from_hex(0x5F6368),
                    );
                    fb.draw_aa_line(
                        icx + 1.8,
                        icy + 1.8,
                        icx + 4.8,
                        icy + 4.8,
                        1.4,
                        Rgba::from_hex(0x5F6368),
                    );
                }
            }
            let text_x = row.x + 28;
            let clip_r = row.right() - 8;
            let title = truncate_to_width_styled(&sug.title, (clip_r - text_x).max(20), title_style);
            fb.draw_text_styled(
                text_x,
                row.y + 8,
                &title,
                Rgba::from_hex(0x1F2937),
                title_style,
                clip_r,
            );
            if sug.kind != OmniboxSuggestionKind::Search {
                let tw = measure_text_px(&title, title_style);
                let url_x = text_x + tw + 10;
                if url_x + 40 < clip_r {
                    let url_str =
                        truncate_to_width_styled(&sug.url, clip_r - url_x, url_style);
                    fb.draw_text_styled(
                        url_x,
                        row.y + 9,
                        &url_str,
                        Rgba::from_hex(0x5F6368),
                        url_style,
                        clip_r,
                    );
                }
            }
        }
    }

    // 2. Crisp Fluent Profile Flyout Card
    if let Some(frect) = layout.profile_flyout_rect {
        let radii = CornerRadii::uniform(10.0);
        fb.fill_rounded_rect_sdf(
            Rect::new(frect.x, frect.y + 3, frect.w, frect.h),
            radii,
            Rgba::new(0, 0, 0, 26),
        );
        fb.fill_rounded_rect_sdf(frect, radii, Rgba::from_hex(0xFFFFFF));
        fb.stroke_rounded_rect_sdf(frect, radii, 1.0, Rgba::from_hex(0xD6DCE5));

        // Real circular cat avatar (40x40)
        let av_cx = frect.x as f32 + 34.0;
        let av_cy = frect.y as f32 + 38.0;
        fb.fill_aa_circle_avatar(av_cx, av_cy, 20.0);
        fb.draw_aa_arc(
            av_cx,
            av_cy,
            19.8,
            1.0,
            0.0,
            std::f32::consts::TAU,
            Rgba::new(0, 0, 0, 28),
        );

        let info_x = frect.x + 64;
        let info_clip = frect.right() - 12;
        fb.draw_text_styled(
            info_x,
            frect.y + 16,
            &session.profile_name,
            Rgba::from_hex(0x1F1F1F),
            TextStyle::bold(13.0),
            info_clip,
        );
        fb.draw_text_styled(
            info_x,
            frect.y + 36,
            &session.profile_email,
            Rgba::from_hex(0x5F6368),
            TextStyle::regular(10.5),
            info_clip,
        );

        // Sync status pill
        let (sync_label, pill_bg, pill_fg) = if session.profile_sync_enabled {
            ("Sync is on", Rgba::from_hex(0xE6F4EA), Rgba::from_hex(0x137333))
        } else {
            ("Sync is paused", Rgba::from_hex(0xF1F3F4), Rgba::from_hex(0x5F6368))
        };
        let sync_pill = Rect::new(info_x, frect.y + 56, 94, 22);
        fb.fill_rounded_rect_sdf(sync_pill, CornerRadii::uniform(11.0), pill_bg);
        fb.draw_text_styled(
            sync_pill.x + 10,
            sync_pill.y + 5,
            sync_label,
            pill_fg,
            TextStyle::regular(10.5),
            sync_pill.right() - 6,
        );

        fb.hline(frect.x + 12, frect.right() - 12, frect.y + 94, Rgba::from_hex(0xE5E9F0));

        if let Some(sync_row) = layout.profile_sync_toggle_rect {
            fb.fill_rounded_rect_sdf(
                sync_row,
                CornerRadii::uniform(6.0),
                Rgba::from_hex(0xF6F8FB),
            );
            let row_label = if session.profile_sync_enabled {
                "Pause sync"
            } else {
                "Turn on sync"
            };
            fb.draw_text_styled(
                sync_row.x + 10,
                sync_row.y + 8,
                row_label,
                Rgba::from_hex(0x1F2937),
                TextStyle::regular(11.5),
                sync_row.right() - 8,
            );
        }

        if let Some(manage_row) = layout.profile_manage_rect {
            fb.fill_rounded_rect_sdf(
                manage_row,
                CornerRadii::uniform(6.0),
                Rgba::from_hex(0xF6F8FB),
            );
            fb.draw_text_styled(
                manage_row.x + 10,
                manage_row.y + 8,
                "Manage profile settings",
                Rgba::from_hex(0x1F2937),
                TextStyle::regular(11.5),
                manage_row.right() - 8,
            );
        }
    }
}

fn render_edge_new_tab_page(fb: &mut Framebuffer, session: &BrowserSession, vp: Rect) {
    let is_win11 = session.edition == BrowserEdition::Win11;
    let (bg_top, bg_bot) = if is_win11 {
        (Rgba::from_hex(0xEDF3FA), Rgba::from_hex(0xF8FAFC))
    } else {
        (Rgba::from_hex(0xF3F5F8), Rgba::from_hex(0xFFFFFF))
    };
    fb.fill_vertical_gradient(vp, bg_top, bg_bot);

    let ntp = compute_edge_ntp_layout(vp);
    let cx = vp.x + vp.w / 2;

    // Microsoft Edge brand header
    let brand_text = "Microsoft Edge";
    let brand_style = TextStyle::bold(18.0);
    let brand_w = measure_text_px(brand_text, brand_style);
    let mark_w = 22;
    let header_x = cx - (mark_w + 10 + brand_w) / 2;
    let my = ntp.brand_y + 2;
    fb.fill_rounded_rect_sdf(
        Rect::new(header_x, my, 9, 9),
        CornerRadii::uniform(2.0),
        Rgba::from_hex(0xF25022),
    );
    fb.fill_rounded_rect_sdf(
        Rect::new(header_x + 11, my, 9, 9),
        CornerRadii::uniform(2.0),
        Rgba::from_hex(0x7FBA00),
    );
    fb.fill_rounded_rect_sdf(
        Rect::new(header_x, my + 11, 9, 9),
        CornerRadii::uniform(2.0),
        Rgba::from_hex(0x00A4EF),
    );
    fb.fill_rounded_rect_sdf(
        Rect::new(header_x + 11, my + 11, 9, 9),
        CornerRadii::uniform(2.0),
        Rgba::from_hex(0xFFB900),
    );
    fb.draw_text_styled(
        header_x + mark_w + 10,
        ntp.brand_y + 3,
        brand_text,
        Rgba::from_hex(0x1F2937),
        brand_style,
        vp.right() - 12,
    );

    // Centered rounded search pill with soft elevation halo
    let pill = ntp.search_pill;
    let pill_radii = CornerRadii::uniform(21.0);
    fb.fill_rounded_rect_sdf(
        Rect::new(pill.x, pill.y + 2, pill.w, pill.h),
        pill_radii,
        Rgba::new(0, 0, 0, 14),
    );
    fb.fill_rounded_rect_sdf(pill, pill_radii, Rgba::from_hex(0xFFFFFF));
    fb.stroke_rounded_rect_sdf(pill, pill_radii, 1.0, Rgba::new(0, 0, 0, 24));

    // Magnifying glass vector icon on left of search pill
    let scx = pill.x as f32 + 22.0;
    let scy = pill.y as f32 + pill.h as f32 * 0.5 - 1.0;
    let glass_col = Rgba::from_hex(0x5F6368);
    fb.draw_aa_arc(scx, scy, 5.2, 1.5, 0.0, std::f32::consts::TAU, glass_col);
    fb.draw_aa_line(scx + 3.8, scy + 3.8, scx + 7.5, scy + 7.5, 1.6, glass_col);

    // Search placeholder text
    let search_style = TextStyle::regular(13.0);
    fb.draw_text_styled(
        pill.x + 40,
        pill.y + 14,
        "Search the web",
        Rgba::from_hex(0x6B7280),
        search_style,
        pill.right() - 46,
    );

    // Right blue search action badge inside pill
    let go_badge = Rect::new(pill.right() - 35, pill.y + 6, 30, 30);
    fb.fill_rounded_rect_sdf(
        go_badge,
        CornerRadii::uniform(15.0),
        Rgba::from_hex(0x0067C0),
    );
    draw_edge_arrow_icon(
        fb,
        go_badge.x as f32 + 15.0,
        go_badge.y as f32 + 15.0,
        false,
        Rgba::from_hex(0xFFFFFF),
    );

    // 4 Quick-Link cards with crisp Fluent white cards and vector site icons
    let card_radii = CornerRadii::uniform(10.0);
    let well_radii = CornerRadii::uniform(9.0);
    let card_label_style = TextStyle::regular(11.0);
    for card in &ntp.cards {
        if card.rect.bottom() > vp.bottom() - 4 {
            continue;
        }
        // Soft two-step Fluent elevation shadow
        fb.fill_rounded_rect_sdf(
            Rect::new(card.rect.x, card.rect.y + 2, card.rect.w, card.rect.h),
            card_radii,
            Rgba::new(0, 0, 0, 12),
        );
        fb.fill_rounded_rect_sdf(
            Rect::new(card.rect.x, card.rect.y + 1, card.rect.w, card.rect.h),
            card_radii,
            Rgba::new(0, 0, 0, 7),
        );
        fb.fill_rounded_rect_sdf(card.rect, card_radii, Rgba::from_hex(0xFFFFFF));
        fb.stroke_rounded_rect_sdf(card.rect, card_radii, 1.0, Rgba::from_hex(0xE2E6EC));

        // Subtle rounded icon well centered in the upper card area
        let well_size = 38;
        let well = Rect::new(
            card.rect.x + (card.rect.w - well_size) / 2,
            card.rect.y + 12,
            well_size,
            well_size,
        );
        fb.fill_rounded_rect_sdf(well, well_radii, Rgba::from_hex(0xF6F8FB));
        fb.stroke_rounded_rect_sdf(well, well_radii, 1.0, Rgba::from_hex(0xE8EDF3));

        let icx = well.x as f32 + well.w as f32 * 0.5;
        let icy = well.y as f32 + well.h as f32 * 0.5;
        draw_edge_site_icon(fb, icx, icy, 1.0, card.icon);

        let lw = measure_text_px(card.label, card_label_style);
        let lx = card.rect.x + ((card.rect.w - lw) / 2).max(4);
        fb.draw_text_styled(
            lx,
            well.bottom() + 9,
            card.label,
            Rgba::from_hex(0x1F2937),
            card_label_style,
            card.rect.right() - 4,
        );
    }
}

fn draw_edge_site_icon(
    fb: &mut Framebuffer,
    cx: f32,
    cy: f32,
    scale: f32,
    kind: EdgeSiteIconKind,
) {
    let s = scale.max(0.35);
    match kind {
        EdgeSiteIconKind::VibeOs => {
            // Multi-color globe with Fluent 4-pane window highlight
            let r = 13.0 * s;
            fb.fill_aa_circle(cx, cy, r, Rgba::from_hex(0x0078D4));
            fb.fill_aa_circle(cx - 2.2 * s, cy - 2.2 * s, r * 0.72, Rgba::from_hex(0x00A4EF));
            fb.fill_aa_circle(cx + 3.0 * s, cy + 3.0 * s, r * 0.55, Rgba::from_hex(0x0D9488));
            // Subtle crisp outer rim
            fb.draw_aa_arc(
                cx,
                cy,
                r - 0.5 * s,
                1.1 * s,
                0.0,
                std::f32::consts::TAU,
                Rgba::from_hex(0x005A9E),
            );
            // Globe latitude/longitude arcs
            let grid_col = Rgba::new(255, 255, 255, 165);
            fb.draw_aa_line(cx - r * 0.85, cy, cx + r * 0.85, cy, 1.0 * s, grid_col);
            fb.draw_aa_arc(cx, cy, r * 0.62, 1.0 * s, -0.9, 1.8, grid_col);
            fb.draw_aa_arc(cx, cy, r * 0.62, 1.0 * s, std::f32::consts::PI - 0.9, 1.8, grid_col);
            // Crisp white 4-pane Fluent window emblem centered on globe
            let pane = (4.2 * s).round().max(2.0) as i32;
            let gap = (1.6 * s).round().max(1.0) as i32;
            let ox = cx.round() as i32;
            let oy = cy.round() as i32;
            let pr = CornerRadii::uniform((1.0 * s).max(0.6));
            let white = Rgba::from_hex(0xFFFFFF);
            fb.fill_rounded_rect_sdf(Rect::new(ox - pane - gap / 2, oy - pane - gap / 2, pane, pane), pr, white);
            fb.fill_rounded_rect_sdf(Rect::new(ox + (gap + 1) / 2, oy - pane - gap / 2, pane, pane), pr, Rgba::from_hex(0xE0F7FF));
            fb.fill_rounded_rect_sdf(Rect::new(ox - pane - gap / 2, oy + (gap + 1) / 2, pane, pane), pr, Rgba::from_hex(0xD6F5EA));
            fb.fill_rounded_rect_sdf(Rect::new(ox + (gap + 1) / 2, oy + (gap + 1) / 2, pane, pane), pr, white);
        }
        EdgeSiteIconKind::GitHub => {
            // Dark slate circular badge with crisp white Octocat silhouette + code-branch node
            let r = 13.0 * s;
            fb.fill_aa_circle(cx, cy, r, Rgba::from_hex(0x24292F));
            fb.draw_aa_arc(
                cx,
                cy,
                r - 0.5 * s,
                1.0 * s,
                0.0,
                std::f32::consts::TAU,
                Rgba::from_hex(0x444D56),
            );
            let white = Rgba::from_hex(0xFFFFFF);
            // Octocat head dome
            fb.fill_aa_circle(cx, cy - 1.2 * s, 5.6 * s, white);
            // Pointed cat ears (left and right)
            fb.fill_aa_circle(cx - 4.2 * s, cy - 5.2 * s, 2.2 * s, white);
            fb.fill_aa_circle(cx + 4.2 * s, cy - 5.2 * s, 2.2 * s, white);
            // Rounded torso/shoulders
            fb.fill_aa_circle(cx, cy + 6.2 * s, 5.2 * s, white);
            // Curved tail on left
            fb.draw_aa_line(
                cx - 3.2 * s,
                cy + 6.5 * s,
                cx - 7.4 * s,
                cy + 4.2 * s,
                2.0 * s,
                white,
            );
            fb.draw_aa_line(
                cx - 7.4 * s,
                cy + 4.2 * s,
                cx - 8.6 * s,
                cy + 2.2 * s,
                1.6 * s,
                white,
            );
            // Subtle dark eyes + cyan code-branch spark on upper-right rim
            if s >= 0.7 {
                fb.fill_aa_circle(cx - 2.1 * s, cy - 1.5 * s, 1.15 * s, Rgba::from_hex(0x24292F));
                fb.fill_aa_circle(cx + 2.1 * s, cy - 1.5 * s, 1.15 * s, Rgba::from_hex(0x24292F));
                fb.fill_aa_circle(cx + 8.6 * s, cy - 7.8 * s, 2.0 * s, Rgba::from_hex(0x58A6FF));
            }
        }
        EdgeSiteIconKind::Docs => {
            // Crisp document/book icon with folded dog-ear corner and blue header accent
            let w = (19.0 * s).round().max(8.0) as i32;
            let h = (23.0 * s).round().max(10.0) as i32;
            let rx = (cx - w as f32 * 0.5).round() as i32;
            let ry = (cy - h as f32 * 0.5).round() as i32;
            let page = Rect::new(rx, ry, w, h);
            let pr = CornerRadii::uniform((2.6 * s).max(1.2));
            fb.fill_rounded_rect_sdf(page, pr, Rgba::from_hex(0xFFFFFF));
            fb.stroke_rounded_rect_sdf(page, pr, (1.3 * s).max(0.9), Rgba::from_hex(0x0284C7));

            // Folded top-right dog-ear accent
            let fold = (6.0 * s).round().max(3.0) as i32;
            let fold_rect = Rect::new(page.right() - fold - 1, page.y + 1, fold, fold);
            fb.fill_rounded_rect_sdf(
                fold_rect,
                CornerRadii::uniform((1.4 * s).max(0.8)),
                Rgba::from_hex(0x38BDF8),
            );
            fb.draw_aa_line(
                fold_rect.x as f32,
                fold_rect.y as f32,
                fold_rect.right() as f32,
                fold_rect.bottom() as f32,
                (1.1 * s).max(0.8),
                Rgba::from_hex(0x0369A1),
            );

            // Header bar and 3 crisp text lines
            let lx0 = page.x as f32 + 3.4 * s;
            let lx_short = page.x as f32 + (w as f32 - fold as f32 - 3.0 * s).max(5.0 * s);
            let lx1 = page.right() as f32 - 3.4 * s;
            fb.draw_aa_line(
                lx0,
                page.y as f32 + 5.6 * s,
                lx_short,
                page.y as f32 + 5.6 * s,
                (2.0 * s).max(1.2),
                Rgba::from_hex(0x0067C0),
            );
            fb.draw_aa_line(
                lx0,
                page.y as f32 + 10.6 * s,
                lx1,
                page.y as f32 + 10.6 * s,
                (1.5 * s).max(1.0),
                Rgba::from_hex(0x0284C7),
            );
            fb.draw_aa_line(
                lx0,
                page.y as f32 + 14.6 * s,
                lx1 - 1.5 * s,
                page.y as f32 + 14.6 * s,
                (1.5 * s).max(1.0),
                Rgba::from_hex(0x64748B),
            );
            fb.draw_aa_line(
                lx0,
                page.y as f32 + 18.6 * s,
                lx1 - 4.0 * s,
                page.y as f32 + 18.6 * s,
                (1.5 * s).max(1.0),
                Rgba::from_hex(0x94A3B8),
            );
        }
        EdgeSiteIconKind::Msn => {
            // Colorful 4-wing MSN butterfly icon
            // Upper-left red-orange wing
            fb.fill_aa_circle(cx - 5.2 * s, cy - 3.8 * s, 5.8 * s, Rgba::from_hex(0xF25022));
            // Upper-right bright green wing
            fb.fill_aa_circle(cx + 5.2 * s, cy - 3.8 * s, 5.8 * s, Rgba::from_hex(0x7FBA00));
            // Lower-left sky blue wing
            fb.fill_aa_circle(cx - 4.4 * s, cy + 4.4 * s, 4.8 * s, Rgba::from_hex(0x00A4EF));
            // Lower-right golden yellow wing
            fb.fill_aa_circle(cx + 4.4 * s, cy + 4.4 * s, 4.8 * s, Rgba::from_hex(0xFFB900));
            // Soft inner wing highlights
            fb.fill_aa_circle(cx - 5.6 * s, cy - 4.4 * s, 2.2 * s, Rgba::new(255, 255, 255, 72));
            fb.fill_aa_circle(cx + 5.6 * s, cy - 4.4 * s, 2.2 * s, Rgba::new(255, 255, 255, 72));
            // Sleek dark center butterfly body and antennae
            fb.draw_aa_line(
                cx,
                cy - 5.8 * s,
                cx,
                cy + 6.6 * s,
                (2.2 * s).max(1.2),
                Rgba::from_hex(0x1F2937),
            );
            fb.fill_aa_circle(cx, cy - 5.8 * s, 1.5 * s, Rgba::from_hex(0x1F2937));
            if s >= 0.65 {
                fb.draw_aa_line(
                    cx - 0.5 * s,
                    cy - 6.8 * s,
                    cx - 3.2 * s,
                    cy - 10.4 * s,
                    1.0 * s,
                    Rgba::from_hex(0x374151),
                );
                fb.draw_aa_line(
                    cx + 0.5 * s,
                    cy - 6.8 * s,
                    cx + 3.2 * s,
                    cy - 10.4 * s,
                    1.0 * s,
                    Rgba::from_hex(0x374151),
                );
            }
        }
    }
}

fn draw_edge_arrow_icon(fb: &mut Framebuffer, cx: f32, cy: f32, left: bool, color: Rgba) {
    let dir = if left { -1.0_f32 } else { 1.0_f32 };
    let tip_x = cx + dir * 5.2;
    let tail_x = cx - dir * 5.2;
    fb.draw_aa_line(tail_x, cy, tip_x, cy, 1.5, color);
    fb.draw_aa_line(tip_x, cy, tip_x - dir * 4.0, cy - 4.0, 1.5, color);
    fb.draw_aa_line(tip_x, cy, tip_x - dir * 4.0, cy + 4.0, 1.5, color);
}

fn draw_edge_reload_icon(fb: &mut Framebuffer, cx: f32, cy: f32, color: Rgba) {
    let r = 5.3_f32;
    let start = -0.55_f32;
    let sweep = std::f32::consts::TAU * 0.78;
    fb.draw_aa_arc(cx, cy, r, 1.5, start, sweep, color);
    let tip_x = cx + r * start.cos();
    let tip_y = cy + r * start.sin();
    fb.draw_aa_line(tip_x, tip_y, tip_x - 3.6, tip_y - 0.2, 1.5, color);
    fb.draw_aa_line(tip_x, tip_y, tip_x + 0.3, tip_y - 3.6, 1.5, color);
}

fn draw_edge_padlock_icon(fb: &mut Framebuffer, rect: Rect, color: Rgba) {
    let cx = rect.x as f32 + rect.w as f32 * 0.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    // Upper shackle arc (pi .. 2*pi)
    fb.draw_aa_arc(
        cx,
        cy - 2.3,
        2.7,
        1.35,
        std::f32::consts::PI,
        std::f32::consts::PI,
        color,
    );
    fb.draw_aa_line(cx - 2.7, cy - 2.3, cx - 2.7, cy - 0.2, 1.35, color);
    fb.draw_aa_line(cx + 2.7, cy - 2.3, cx + 2.7, cy - 0.2, 1.35, color);
    // Rounded lock body
    let body = Rect::new(cx as i32 - 4, cy as i32 - 1, 9, 7);
    fb.fill_rounded_rect_sdf(body, CornerRadii::uniform(1.8), color);
    // Crisp keyhole center highlight
    fb.fill_aa_circle(cx, cy + 2.3, 1.0, Rgba::new(255, 255, 255, 210));
}

fn draw_edge_star_icon(
    fb: &mut Framebuffer,
    cx: f32,
    cy: f32,
    outer_r: f32,
    color: Rgba,
    filled: bool,
) {
    let inner_r = outer_r * 0.44;
    let mut pts = [(0.0_f32, 0.0_f32); 10];
    for (i, pt) in pts.iter_mut().enumerate() {
        let angle = -std::f32::consts::FRAC_PI_2 + (i as f32) * (std::f32::consts::PI / 5.0);
        let r = if i % 2 == 0 { outer_r } else { inner_r };
        *pt = (cx + r * angle.cos(), cy + r * angle.sin());
    }
    if filled {
        let min_x = (cx - outer_r - 1.0).floor() as i32;
        let max_x = (cx + outer_r + 1.0).ceil() as i32;
        let min_y = (cy - outer_r - 1.0).floor() as i32;
        let max_y = (cy + outer_r + 1.0).ceil() as i32;
        for py in min_y..=max_y {
            for px in min_x..=max_x {
                let mut hits = 0u32;
                for sy in [0.25_f32, 0.75] {
                    for sx in [0.25_f32, 0.75] {
                        if point_in_polygon(px as f32 + sx, py as f32 + sy, &pts) {
                            hits += 1;
                        }
                    }
                }
                if hits > 0 {
                    fb.blend_pixel(px, py, color, hits as f32 * 0.25);
                }
            }
        }
    }
    for i in 0..10 {
        let (x0, y0) = pts[i];
        let (x1, y1) = pts[(i + 1) % 10];
        fb.draw_aa_line(x0, y0, x1, y1, 1.15, color);
    }
}

fn point_in_polygon(px: f32, py: f32, pts: &[(f32, f32)]) -> bool {
    let mut inside = false;
    let n = pts.len();
    let mut j = n - 1;
    for i in 0..n {
        let (xi, yi) = pts[i];
        let (xj, yj) = pts[j];
        let intersects = ((yi > py) != (yj > py))
            && (px < (xj - xi) * (py - yi) / ((yj - yi) + 1e-6) + xi);
        if intersects {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn draw_edge_puzzle_icon(fb: &mut Framebuffer, cx: f32, cy: f32, color: Rgba) {
    let body = Rect::new(cx as i32 - 5, cy as i32 - 3, 9, 8);
    fb.stroke_rounded_rect_sdf(body, CornerRadii::uniform(1.8), 1.35, color);
    fb.draw_aa_arc(
        cx - 0.5,
        cy - 4.0,
        2.0,
        1.35,
        std::f32::consts::PI * 0.9,
        std::f32::consts::PI * 1.2,
        color,
    );
    fb.draw_aa_arc(
        cx + 4.8,
        cy + 1.0,
        2.0,
        1.35,
        -std::f32::consts::FRAC_PI_2 * 0.9,
        std::f32::consts::PI * 1.15,
        color,
    );
}

fn truncate_to_width_styled(text: &str, max_px: i32, style: TextStyle) -> String {
    if max_px <= 0 {
        return String::new();
    }
    if measure_text_px(text, style) <= max_px {
        return text.to_string();
    }
    let ellipsis = "...";
    let ellipsis_w = measure_text_px(ellipsis, style);
    if max_px <= ellipsis_w {
        return String::new();
    }
    let mut out = String::new();
    for ch in text.chars() {
        out.push(ch);
        if measure_text_px(&out, style) + ellipsis_w > max_px {
            out.pop();
            break;
        }
    }
    out.push_str(ellipsis);
    out
}

fn render_document_viewport(
    fb: &mut Framebuffer,
    session: &BrowserSession,
    layout: &BrowserChromeLayout,
) {
    let vp = layout.viewport_rect;
    if layout.family == BrowserChromeFamily::FluentEdge
        && session.active_tab().url.eq_ignore_ascii_case("edge://newtab")
    {
        render_edge_new_tab_page(fb, session, vp);
        return;
    }
    fb.fill_rect(vp, Rgba::from_hex(0xFFFFFF));

    let tab = session.active_tab();
    let pad_x = 16;
    let mut y = vp.y + 14 - tab.scroll_y;
    let max_x = vp.right() - 16;

    for block in &tab.document.blocks {
        if block.kind == BlockKind::HorizontalRule {
            if y >= vp.y && y < vp.bottom() {
                fb.hline(vp.x + pad_x, max_x, y + 4, Rgba::from_hex(0xCCCCCC));
            }
            y += 12;
            continue;
        }

        let (scale, line_h, left_indent) = match block.kind {
            BlockKind::Heading1 => (2, 22, 0),
            BlockKind::Heading2 => (2, 20, 0),
            BlockKind::Heading3 => (1, 16, 0),
            BlockKind::ListItem => (1, 14, 18),
            BlockKind::Preformatted => (1, 13, 8),
            BlockKind::Paragraph => (1, 14, 0),
            BlockKind::HorizontalRule => (1, 12, 0),
        };

        if block.kind == BlockKind::ListItem && y >= vp.y && y + 8 < vp.bottom() {
            fb.fill_circle(vp.x + pad_x + 7, y + 4, 2, Rgba::from_hex(0x222222));
        }

        if block.kind == BlockKind::Preformatted {
            let line_count: i32 = block
                .spans
                .iter()
                .map(|s| s.text.split('\n').count() as i32)
                .sum::<i32>()
                .max(1);
            let box_rect = Rect::new(
                vp.x + pad_x,
                y,
                (max_x - vp.x - pad_x).max(20),
                line_count * line_h + 10,
            );
            if box_rect.intersects(vp) {
                fb.fill_rect(box_rect, Rgba::from_hex(0xF4F6F8));
                fb.stroke_rect(box_rect, Rgba::from_hex(0xD8DEE4));
            }
            y += 6;
        }

        let char_w = 6 * scale;
        let mut x = vp.x + pad_x + left_indent;
        for span in &block.spans {
            let color = if span.href.is_some() {
                Rgba::from_hex(0x0044CC)
            } else if matches!(block.kind, BlockKind::Heading1 | BlockKind::Heading2) {
                Rgba::from_hex(0x112244)
            } else if span.style.code {
                Rgba::from_hex(0x24292F)
            } else {
                Rgba::from_hex(0x1E1E1E)
            };

            for (li, line) in span.text.split('\n').enumerate() {
                if li > 0 {
                    x = vp.x + pad_x + left_indent;
                    y += line_h;
                }
                let text_w = (line.chars().count() as i32) * char_w;
                if x + text_w > max_x && x > vp.x + pad_x + left_indent {
                    x = vp.x + pad_x + left_indent;
                    y += line_h;
                }
                if y + line_h >= vp.y && y < vp.bottom() {
                    fb.draw_text_clipped(
                        x,
                        y,
                        line,
                        color,
                        scale,
                        span.style.bold,
                        span.style.underline,
                        vp,
                    );
                }
                x += text_w;
            }
        }
        y += line_h + 6;
    }
}

fn draw_toolbar_icon(
    fb: &mut Framebuffer,
    kind: ToolbarButtonKind,
    cx: i32,
    cy: i32,
    color: Rgba,
) {
    let fcx = cx as f32 + 0.5;
    let fcy = cy as f32 + 0.5;
    match kind {
        ToolbarButtonKind::Back => {
            draw_edge_arrow_icon(fb, fcx, fcy, true, color);
        }
        ToolbarButtonKind::Forward => {
            draw_edge_arrow_icon(fb, fcx, fcy, false, color);
        }
        ToolbarButtonKind::Stop => {
            fb.draw_aa_line(fcx - 4.2, fcy - 4.2, fcx + 4.2, fcy + 4.2, 1.7, color);
            fb.draw_aa_line(fcx + 4.2, fcy - 4.2, fcx - 4.2, fcy + 4.2, 1.7, color);
        }
        ToolbarButtonKind::Refresh => {
            draw_edge_reload_icon(fb, fcx, fcy, color);
        }
        ToolbarButtonKind::Home => {
            fb.draw_aa_line(fcx - 5.2, fcy - 0.5, fcx, fcy - 5.4, 1.5, color);
            fb.draw_aa_line(fcx, fcy - 5.4, fcx + 5.2, fcy - 0.5, 1.5, color);
            fb.draw_aa_line(fcx - 3.6, fcy - 1.0, fcx - 3.6, fcy + 4.8, 1.5, color);
            fb.draw_aa_line(fcx + 3.6, fcy - 1.0, fcx + 3.6, fcy + 4.8, 1.5, color);
            fb.draw_aa_line(fcx - 3.6, fcy + 4.8, fcx + 3.6, fcy + 4.8, 1.5, color);
        }
        ToolbarButtonKind::Search => {
            fb.draw_aa_arc(fcx - 1.4, fcy - 1.4, 3.8, 1.4, 0.0, std::f32::consts::TAU, color);
            fb.draw_aa_line(fcx + 1.4, fcy + 1.4, fcx + 4.8, fcy + 4.8, 1.6, color);
        }
        ToolbarButtonKind::Favorites => {
            draw_edge_star_icon(fb, fcx, fcy, 5.4, color, true);
        }
        ToolbarButtonKind::History => {
            fb.draw_aa_arc(fcx, fcy, 5.0, 1.35, 0.0, std::f32::consts::TAU, color);
            fb.draw_aa_line(fcx, fcy - 3.0, fcx, fcy, 1.3, color);
            fb.draw_aa_line(fcx, fcy, fcx + 2.6, fcy + 1.2, 1.3, color);
        }
        ToolbarButtonKind::Tools => {
            fb.draw_aa_arc(fcx, fcy, 3.4, 1.5, 0.0, std::f32::consts::TAU, color);
            for i in 0..8 {
                let ang = (i as f32) * std::f32::consts::FRAC_PI_4;
                let x0 = fcx + 4.0 * ang.cos();
                let y0 = fcy + 4.0 * ang.sin();
                let x1 = fcx + 5.7 * ang.cos();
                let y1 = fcy + 5.7 * ang.sin();
                fb.draw_aa_line(x0, y0, x1, y1, 1.4, color);
            }
        }
        ToolbarButtonKind::Extensions => {
            draw_edge_puzzle_icon(fb, fcx, fcy, color);
        }
        ToolbarButtonKind::Profile | ToolbarButtonKind::MoreMenu => {}
    }
}

fn draw_zone_icon(fb: &mut Framebuffer, zone: SecurityZone, cx: i32, cy: i32) {
    match zone {
        SecurityZone::Internet => {
            fb.fill_circle(cx, cy, 6, Rgba::from_hex(0x2B74C7));
            fb.fill_rect(Rect::new(cx - 3, cy - 3, 4, 3), Rgba::from_hex(0x4CAF50));
            fb.fill_rect(Rect::new(cx + 1, cy, 3, 3), Rgba::from_hex(0x4CAF50));
        }
        SecurityZone::LocalMachine => {
            fb.fill_rect(Rect::new(cx - 5, cy - 4, 10, 7), Rgba::from_hex(0x4A6A8A));
            fb.fill_rect(Rect::new(cx - 4, cy - 3, 8, 5), Rgba::from_hex(0x7EC8F2));
            fb.fill_rect(Rect::new(cx - 3, cy + 3, 6, 2), Rgba::from_hex(0x666666));
        }
        _ => {
            fb.fill_circle(cx, cy, 5, Rgba::from_hex(0xD4A017));
        }
    }
}

fn truncate_to_width(text: &str, max_px: i32, char_w: i32) -> String {
    let max_chars = (max_px / char_w).max(0) as usize;
    let count = text.chars().count();
    if count <= max_chars {
        return text.to_string();
    }
    if max_chars <= 3 {
        return text.chars().take(max_chars).collect();
    }
    let mut s: String = text.chars().take(max_chars - 3).collect();
    s.push_str("...");
    s
}

/// Software RGBA32 framebuffer.
struct Framebuffer {
    w: i32,
    h: i32,
    pixels: Vec<u8>,
}

impl Framebuffer {
    fn new(w: i32, h: i32, bg: Rgba) -> Self {
        let count = (w * h) as usize;
        let mut pixels = vec![0u8; count * 4];
        for chunk in pixels.chunks_exact_mut(4) {
            chunk[0] = bg.r;
            chunk[1] = bg.g;
            chunk[2] = bg.b;
            chunk[3] = bg.a;
        }
        Self { w, h, pixels }
    }

    #[inline]
    fn set_pixel(&mut self, x: i32, y: i32, color: Rgba) {
        if x < 0 || y < 0 || x >= self.w || y >= self.h {
            return;
        }
        let idx = ((y * self.w + x) * 4) as usize;
        self.pixels[idx] = color.r;
        self.pixels[idx + 1] = color.g;
        self.pixels[idx + 2] = color.b;
        self.pixels[idx + 3] = color.a;
    }

    fn fill_rect(&mut self, rect: Rect, color: Rgba) {
        if rect.is_empty() {
            return;
        }
        let x0 = rect.x.max(0);
        let y0 = rect.y.max(0);
        let x1 = rect.right().min(self.w);
        let y1 = rect.bottom().min(self.h);
        for y in y0..y1 {
            for x in x0..x1 {
                self.set_pixel(x, y, color);
            }
        }
    }

    fn fill_vertical_gradient(&mut self, rect: Rect, top: Rgba, bottom: Rgba) {
        if rect.is_empty() {
            return;
        }
        let y0 = rect.y.max(0);
        let y1 = rect.bottom().min(self.h);
        let x0 = rect.x.max(0);
        let x1 = rect.right().min(self.w);
        let span = (rect.h - 1).max(1);
        for y in y0..y1 {
            let t = (((y - rect.y) * 255) / span).clamp(0, 255) as u8;
            let c = top.lerp(bottom, t);
            for x in x0..x1 {
                self.set_pixel(x, y, c);
            }
        }
    }

    fn stroke_rect(&mut self, rect: Rect, color: Rgba) {
        if rect.is_empty() {
            return;
        }
        self.hline(rect.x, rect.right(), rect.y, color);
        self.hline(rect.x, rect.right(), rect.bottom() - 1, color);
        self.vline(rect.x, rect.y, rect.bottom(), color);
        self.vline(rect.right() - 1, rect.y, rect.bottom(), color);
    }

    fn draw_bevel(&mut self, rect: Rect, tl: Rgba, br: Rgba, _sunken: bool) {
        if rect.is_empty() {
            return;
        }
        self.hline(rect.x, rect.right(), rect.y, tl);
        self.vline(rect.x, rect.y, rect.bottom(), tl);
        self.hline(rect.x, rect.right(), rect.bottom() - 1, br);
        self.vline(rect.right() - 1, rect.y, rect.bottom(), br);
    }

    fn hline(&mut self, x0: i32, x1: i32, y: i32, color: Rgba) {
        for x in x0.max(0)..x1.min(self.w) {
            self.set_pixel(x, y, color);
        }
    }

    fn vline(&mut self, x: i32, y0: i32, y1: i32, color: Rgba) {
        for y in y0.max(0)..y1.min(self.h) {
            self.set_pixel(x, y, color);
        }
    }

    fn fill_circle(&mut self, cx: i32, cy: i32, r: i32, color: Rgba) {
        let r2 = r * r;
        for dy in -r..=r {
            for dx in -r..=r {
                if dx * dx + dy * dy <= r2 {
                    self.set_pixel(cx + dx, cy + dy, color);
                }
            }
        }
    }

    fn stroke_circle(&mut self, cx: i32, cy: i32, r: i32, color: Rgba) {
        let outer = r * r;
        let inner = (r - 1).max(0) * (r - 1).max(0);
        for dy in -r..=r {
            for dx in -r..=r {
                let d2 = dx * dx + dy * dy;
                if d2 <= outer && d2 >= inner {
                    self.set_pixel(cx + dx, cy + dy, color);
                }
            }
        }
    }

    fn fill_rounded_rect_sdf(&mut self, rect: Rect, radii: CornerRadii, color: Rgba) {
        if rect.is_empty() || color.a == 0 {
            return;
        }
        fill_rounded_rect_sdf_rgba32(
            &mut self.pixels,
            self.w.max(0) as u32,
            self.h.max(0) as u32,
            SdfRect::new(rect.x, rect.y, rect.w, rect.h),
            radii,
            SdfRgba::new(color.r, color.g, color.b, color.a),
        );
    }

    fn stroke_rounded_rect_sdf(
        &mut self,
        rect: Rect,
        radii: CornerRadii,
        thickness: f32,
        color: Rgba,
    ) {
        if rect.is_empty() || thickness <= 0.0 || color.a == 0 {
            return;
        }
        stroke_rounded_rect_sdf_rgba32(
            &mut self.pixels,
            self.w.max(0) as u32,
            self.h.max(0) as u32,
            SdfRect::new(rect.x, rect.y, rect.w, rect.h),
            radii,
            thickness,
            SdfRgba::new(color.r, color.g, color.b, color.a),
        );
    }

    #[inline]
    fn blend_pixel(&mut self, x: i32, y: i32, color: Rgba, cov: f32) {
        if x < 0 || y < 0 || x >= self.w || y >= self.h {
            return;
        }
        let sa = (color.a as f32 / 255.0) * cov.clamp(0.0, 1.0);
        if sa <= 0.0 {
            return;
        }
        let idx = ((y * self.w + x) * 4) as usize;
        if sa >= 1.0 {
            self.pixels[idx] = color.r;
            self.pixels[idx + 1] = color.g;
            self.pixels[idx + 2] = color.b;
            self.pixels[idx + 3] = 255;
            return;
        }
        let inv = 1.0 - sa;
        self.pixels[idx] = (color.r as f32 * sa + self.pixels[idx] as f32 * inv + 0.5) as u8;
        self.pixels[idx + 1] =
            (color.g as f32 * sa + self.pixels[idx + 1] as f32 * inv + 0.5) as u8;
        self.pixels[idx + 2] =
            (color.b as f32 * sa + self.pixels[idx + 2] as f32 * inv + 0.5) as u8;
        self.pixels[idx + 3] = 255;
    }

    fn fill_aa_circle(&mut self, cx: f32, cy: f32, radius: f32, color: Rgba) {
        let min_x = (cx - radius - 1.0).floor() as i32;
        let max_x = (cx + radius + 1.0).ceil() as i32;
        let min_y = (cy - radius - 1.0).floor() as i32;
        let max_y = (cy + radius + 1.0).ceil() as i32;
        for y in min_y..=max_y {
            let dy = y as f32 + 0.5 - cy;
            for x in min_x..=max_x {
                let dx = x as f32 + 0.5 - cx;
                let dist = (dx * dx + dy * dy).sqrt() - radius;
                let cov = (0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    self.blend_pixel(x, y, color, cov);
                }
            }
        }
    }

    fn fill_aa_circle_avatar(&mut self, cx: f32, cy: f32, radius: f32) {
        if radius <= 0.0 {
            return;
        }
        let min_x = (cx - radius - 1.0).floor() as i32;
        let max_x = (cx + radius + 1.0).ceil() as i32;
        let min_y = (cy - radius - 1.0).floor() as i32;
        let max_y = (cy + radius + 1.0).ceil() as i32;
        let inv_diam = 0.5 / radius;
        for y in min_y..=max_y {
            let dy = y as f32 + 0.5 - cy;
            let v = (dy * inv_diam + 0.5).clamp(0.0, 1.0);
            for x in min_x..=max_x {
                let dx = x as f32 + 0.5 - cx;
                let dist = (dx * dx + dy * dy).sqrt() - radius;
                let cov = (0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let u = (dx * inv_diam + 0.5).clamp(0.0, 1.0);
                    let (r, g, b) = crate::ported::user_avatar::sample_user_avatar_rgb(u, v);
                    self.blend_pixel(x, y, Rgba::new(r, g, b, 255), cov);
                }
            }
        }
    }

    fn draw_aa_line(
        &mut self,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        thickness: f32,
        color: Rgba,
    ) {
        let half_t = thickness * 0.5;
        let pad = half_t + 1.5;
        let min_x = (x0.min(x1) - pad).floor() as i32;
        let max_x = (x0.max(x1) + pad).ceil() as i32;
        let min_y = (y0.min(y1) - pad).floor() as i32;
        let max_y = (y0.max(y1) + pad).ceil() as i32;
        let vx = x1 - x0;
        let vy = y1 - y0;
        let len2 = vx * vx + vy * vy;
        for y in min_y..=max_y {
            let py = y as f32 + 0.5;
            for x in min_x..=max_x {
                let px = x as f32 + 0.5;
                let t = if len2 > 1e-6 {
                    (((px - x0) * vx + (py - y0) * vy) / len2).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let dx = px - (x0 + t * vx);
                let dy = py - (y0 + t * vy);
                let dist = (dx * dx + dy * dy).sqrt() - half_t;
                let cov = (0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    self.blend_pixel(x, y, color, cov);
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_aa_arc(
        &mut self,
        cx: f32,
        cy: f32,
        radius: f32,
        thickness: f32,
        start_rad: f32,
        sweep_rad: f32,
        color: Rgba,
    ) {
        let half_t = thickness * 0.5;
        let pad = radius + half_t + 1.5;
        let min_x = (cx - pad).floor() as i32;
        let max_x = (cx + pad).ceil() as i32;
        let min_y = (cy - pad).floor() as i32;
        let max_y = (cy + pad).ceil() as i32;
        let full_circle = sweep_rad >= std::f32::consts::TAU - 1e-4;
        for y in min_y..=max_y {
            let dy = y as f32 + 0.5 - cy;
            for x in min_x..=max_x {
                let dx = x as f32 + 0.5 - cx;
                let r = (dx * dx + dy * dy).sqrt();
                let ring_dist = (r - radius).abs() - half_t;
                if ring_dist > 1.0 {
                    continue;
                }
                if !full_circle {
                    let mut ang = dy.atan2(dx) - start_rad;
                    ang = ang.rem_euclid(std::f32::consts::TAU);
                    if ang > sweep_rad {
                        continue;
                    }
                }
                let cov = (0.5 - ring_dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    self.blend_pixel(x, y, color, cov);
                }
            }
        }
    }

    fn draw_text_styled(
        &mut self,
        x: i32,
        y: i32,
        text: &str,
        color: Rgba,
        style: TextStyle,
        clip_right: i32,
    ) {
        if text.is_empty() || clip_right <= x {
            return;
        }
        draw_text_rgba32(
            &mut self.pixels,
            self.w.max(0) as usize,
            x,
            y,
            text,
            [color.r, color.g, color.b, color.a],
            style,
            clip_right.min(self.w),
        );
    }

    fn draw_text(
        &mut self,
        x: i32,
        y: i32,
        text: &str,
        color: Rgba,
        scale: i32,
        bold: bool,
        underline: bool,
    ) {
        let clip = Rect::new(0, 0, self.w, self.h);
        self.draw_text_clipped(x, y, text, color, scale, bold, underline, clip);
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_text_clipped(
        &mut self,
        x: i32,
        y: i32,
        text: &str,
        color: Rgba,
        scale: i32,
        bold: bool,
        underline: bool,
        clip: Rect,
    ) {
        if text.is_empty() || y + 7 * scale.max(1) <= clip.y || y >= clip.bottom() {
            return;
        }
        let s = scale.max(1);
        let size_px = if s <= 1 { 11.0 } else { (s as f32) * 9.0 };
        let style = crate::ported::text_render::TextStyle::new(size_px, bold, false, false);
        let max_x = clip.right().min(self.w);
        crate::ported::text_render::draw_text_rgba32(
            &mut self.pixels,
            self.w.max(0) as usize,
            x,
            y,
            text,
            [color.r, color.g, color.b, color.a],
            style,
            max_x,
        );
        if underline {
            let tw = crate::ported::text_render::measure_text_px(text, style);
            let uy = y + 7 * s;
            let end_x = (x + tw - s).min(max_x);
            for ux in x.max(clip.x)..end_x {
                if clip.contains_point(ux, uy) {
                    self.set_pixel(ux, uy, color);
                }
            }
        }
    }
}
