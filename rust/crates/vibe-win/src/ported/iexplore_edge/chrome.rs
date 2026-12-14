//! Per-edition browser chrome layout, hit-testing, and RGBA32 software renderer
//! for Internet Explorer 5/6 (Classic/Luna), IE 9/11 (Aero/Metro), and
//! Microsoft Edge (Fluent Win10/11).
//!
//! PORT-REF: iexplore.exe:rcids.h:FCIDM_NAVIGATEBACK
//! PORT-REF: shdocvw.dll:resource.h:FCIDM_STOP
//! PORT-REF: shdocvw.dll:shdoclc.rc:IDS_DONE
//! PORT-REF: shdocvw.dll:basesb.cpp:CBaseBrowser2::_UpdateStatusBar

use super::engine::{BlockKind, BrowserSession, SecurityZone};
use super::{BrowserChromeFamily, BrowserEdition, Rect, Rgba};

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
    GoButton,
    FavoriteStar,
    Tab(usize),
    CloseTab(usize),
    NewTab,
    Link(String),
    Throbber,
    StatusZone,
}

/// Action returned by [`handle_click`].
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
                status_bar_rect: None,
                status_zone_rect: None,
                viewport_rect: Rect::new(0, header_h, w, (h - header_h).max(20)),
                link_hits: Vec::new(),
            }
        }
        BrowserChromeFamily::FluentEdge => {
            // Two-row Fluent Microsoft Edge chrome:
            // Row 1 (36px): rounded tabs with close 'x' + '+' new tab button.
            // Row 2 (42px): Back/Forward/Reload, rounded omnibox pill with lock
            // icon + Favorites star, Extensions, Profile ("Darcy Reed"), "...".
            let tab_h = 36;
            let nav_h = 42;
            let tab_strip_rect = Some(Rect::new(0, 0, w, tab_h));

            let tab_count = session.tabs.len().max(1);
            let new_tab_w = 28;
            let max_tabs_w = (w - new_tab_w - 20).max(80);
            let each_tab_w = (max_tabs_w / tab_count as i32).clamp(90, 210);
            let mut tabs = Vec::with_capacity(session.tabs.len());
            let mut tx = 8;
            for (idx, t) in session.tabs.iter().enumerate() {
                let rect = Rect::new(tx, 6, each_tab_w - 4, tab_h - 6);
                let close_rect = Rect::new(rect.right() - 20, rect.y + 8, 14, 14);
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

            let toolbar_rect = Rect::new(0, tab_h, w, nav_h);
            let back_rect = Rect::new(8, tab_h + 7, 28, 28);
            let fwd_rect = Rect::new(38, tab_h + 7, 28, 28);
            let reload_rect = Rect::new(68, tab_h + 7, 28, 28);

            let more_rect = Rect::new(w - 34, tab_h + 7, 26, 28);
            let profile_w = 92;
            let profile_rect = Rect::new(more_rect.x - profile_w - 6, tab_h + 7, profile_w, 28);
            let ext_rect = Rect::new(profile_rect.x - 32, tab_h + 7, 26, 28);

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
                    circular: false,
                },
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::Profile,
                    rect: profile_rect,
                    enabled: true,
                    circular: false,
                },
                ToolbarButtonLayout {
                    kind: ToolbarButtonKind::MoreMenu,
                    rect: more_rect,
                    enabled: true,
                    circular: false,
                },
            ];

            let vp_y = tab_h + nav_h;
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
        session.open_menu_index = None;
        session.address_focused = false;
        return BrowserAction::NoOp;
    };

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
            ToolbarButtonKind::Tools
            | ToolbarButtonKind::Extensions
            | ToolbarButtonKind::Profile
            | ToolbarButtonKind::MoreMenu => BrowserAction::NoOp,
        },
        HitTarget::AddressBar => {
            session.address_focused = true;
            BrowserAction::FocusedAddressBar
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
        let lbl_w = (lbl.len() as i32) * 6;
        fb.draw_text(
            btn.rect.x + (btn.rect.w - lbl_w) / 2,
            btn.rect.y + 21,
            lbl,
            if btn.enabled { text_color } else { disabled_color },
            1,
            false,
            false,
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
    fb.fill_rounded_rect(layout.address_input_rect, 3, Rgba::from_hex(0xFFFFFF));
    fb.stroke_rect(layout.address_input_rect, Rgba::from_hex(0x7A9BB8));
    if session.active_tab().is_https {
        if let Some(lr) = layout.lock_icon_rect {
            draw_lock_icon(fb, lr.x + lr.w / 2, lr.y + lr.h / 2, Rgba::from_hex(0x2E7D32));
        }
    }
    let url_x = layout.address_input_rect.x + if session.active_tab().is_https { 20 } else { 6 };
    let url_txt = truncate_to_width(
        &session.active_tab().address_input,
        layout.address_input_rect.right() - url_x - 6,
        6,
    );
    fb.draw_text(
        url_x,
        layout.address_input_rect.y + 8,
        &url_txt,
        Rgba::from_hex(0x111111),
        1,
        false,
        false,
    );

    // Inline tab strip
    for tab in &layout.tabs {
        let tab_bg = if tab.active {
            Rgba::from_hex(0xFFFFFF)
        } else if is_win7 {
            Rgba::from_hex(0xC5DBF2)
        } else {
            Rgba::from_hex(0xDCE4EE)
        };
        fb.fill_rounded_rect(tab.rect, 3, tab_bg);
        fb.stroke_rect(tab.rect, Rgba::from_hex(0x7B99B8));
        let title = truncate_to_width(&tab.title, tab.rect.w - 24, 6);
        fb.draw_text(
            tab.rect.x + 6,
            tab.rect.y + 10,
            &title,
            Rgba::from_hex(0x111111),
            1,
            tab.active,
            false,
        );
        fb.draw_text(
            tab.close_rect.x + 3,
            tab.close_rect.y + 3,
            "x",
            Rgba::from_hex(0x555555),
            1,
            false,
            false,
        );
    }
    if let Some(nt) = layout.new_tab_rect {
        fb.fill_rounded_rect(nt, 3, Rgba::from_hex(0xCFE2F5));
        fb.stroke_rect(nt, Rgba::from_hex(0x7B99B8));
        fb.draw_text(nt.x + 9, nt.y + 8, "+", Rgba::from_hex(0x1B3F66), 1, true, false);
    }

    // Circular Aero Back/Forward buttons + Refresh + Home/Favorites/Tools
    for btn in &layout.toolbar_buttons {
        let cx = btn.rect.x + btn.rect.w / 2;
        let cy = btn.rect.y + btn.rect.h / 2;
        if btn.circular {
            let r = btn.rect.w / 2;
            let fill = if btn.enabled {
                if is_win7 {
                    Rgba::from_hex(0x2F84D6)
                } else {
                    Rgba::from_hex(0x0078D7)
                }
            } else {
                Rgba::from_hex(0xB8C7D6)
            };
            fb.fill_circle(cx, cy, r, fill);
            fb.stroke_circle(cx, cy, r, Rgba::from_hex(0xFFFFFF));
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
                fb.fill_rect(btn.rect, Rgba::from_hex(0xF5F8FC));
                fb.stroke_rect(btn.rect, Rgba::from_hex(0x7A9BB8));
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
    if let Some(ts) = layout.tab_strip_rect {
        fb.fill_rect(ts, strip_bg);
    }

    // Fluent rounded tabs
    for tab in &layout.tabs {
        let bg = if tab.active {
            Rgba::from_hex(0xFFFFFF)
        } else if is_win11 {
            Rgba::from_hex(0xD8E2EE)
        } else {
            Rgba::from_hex(0xCFD4DC)
        };
        fb.fill_rounded_rect(tab.rect, 8, bg);
        let title = truncate_to_width(&tab.title, tab.rect.w - 30, 6);
        fb.draw_text(
            tab.rect.x + 10,
            tab.rect.y + 11,
            &title,
            Rgba::from_hex(0x1F1F1F),
            1,
            tab.active,
            false,
        );
        fb.draw_text(
            tab.close_rect.x + 4,
            tab.close_rect.y + 3,
            "x",
            Rgba::from_hex(0x5F6368),
            1,
            false,
            false,
        );
    }

    // '+' new tab button
    if let Some(nt) = layout.new_tab_rect {
        fb.fill_rounded_rect(nt, 6, Rgba::from_hex(0xCFD6DF));
        fb.draw_text(nt.x + 11, nt.y + 8, "+", Rgba::from_hex(0x1F1F1F), 1, true, false);
    }

    // Fluent navigation row
    fb.fill_rect(layout.toolbar_rect, Rgba::from_hex(0xFFFFFF));
    fb.hline(
        0,
        layout.toolbar_rect.right(),
        layout.toolbar_rect.bottom() - 1,
        Rgba::from_hex(0xE1E3E6),
    );

    // Rounded omnibox pill
    let pill = layout.address_input_rect;
    let pill_bg = if session.address_focused {
        Rgba::from_hex(0xFFFFFF)
    } else {
        Rgba::from_hex(0xF1F3F4)
    };
    fb.fill_rounded_rect(pill, 14, pill_bg);
    if session.address_focused {
        fb.stroke_rect(pill, Rgba::from_hex(0x0067C0));
    }

    // Lock icon on left of omnibox pill
    if let Some(lr) = layout.lock_icon_rect {
        let lock_color = if session.active_tab().is_https {
            Rgba::from_hex(0x107C10)
        } else {
            Rgba::from_hex(0x5F6368)
        };
        draw_lock_icon(fb, lr.x + lr.w / 2, lr.y + lr.h / 2, lock_color);
    }

    // URL inside omnibox pill
    let url_x = pill.x + 30;
    let url_max_w = (pill.right() - 34 - url_x).max(20);
    let url_txt = truncate_to_width(&session.active_tab().address_input, url_max_w, 6);
    fb.draw_text(
        url_x,
        pill.y + 10,
        &url_txt,
        Rgba::from_hex(0x202124),
        1,
        false,
        false,
    );

    // Favorites star inside right side of omnibox pill
    if let Some(sr) = layout.favorite_star_rect {
        let is_fav = session.is_favorite(&session.active_tab().url);
        let star_color = if is_fav {
            Rgba::from_hex(0x0067C0)
        } else {
            Rgba::from_hex(0x5F6368)
        };
        draw_toolbar_icon(
            fb,
            ToolbarButtonKind::Favorites,
            sr.x + sr.w / 2,
            sr.y + sr.h / 2,
            star_color,
        );
    }

    // Back, Forward, Reload, Extensions, Profile ("Darcy Reed"), "..."
    for btn in &layout.toolbar_buttons {
        let cx = btn.rect.x + btn.rect.w / 2;
        let cy = btn.rect.y + btn.rect.h / 2;
        match btn.kind {
            ToolbarButtonKind::Profile => {
                fb.fill_rounded_rect(btn.rect, 14, Rgba::from_hex(0xEFF3F8));
                fb.fill_circle(btn.rect.x + 14, cy, 10, Rgba::from_hex(0x0067C0));
                fb.draw_text(
                    btn.rect.x + 9,
                    cy - 3,
                    "DR",
                    Rgba::from_hex(0xFFFFFF),
                    1,
                    true,
                    false,
                );
                let name = truncate_to_width(&session.profile_name, btn.rect.w - 30, 6);
                fb.draw_text(
                    btn.rect.x + 28,
                    cy - 3,
                    &name,
                    Rgba::from_hex(0x1F1F1F),
                    1,
                    false,
                    false,
                );
            }
            ToolbarButtonKind::MoreMenu => {
                let dot = Rgba::from_hex(0x3C4043);
                fb.fill_rect(Rect::new(cx - 7, cy - 1, 3, 3), dot);
                fb.fill_rect(Rect::new(cx - 1, cy - 1, 3, 3), dot);
                fb.fill_rect(Rect::new(cx + 5, cy - 1, 3, 3), dot);
            }
            _ => {
                let color = if btn.enabled {
                    Rgba::from_hex(0x3C4043)
                } else {
                    Rgba::from_hex(0xB8BDC4)
                };
                draw_toolbar_icon(fb, btn.kind, cx, cy, color);
            }
        }
    }
}

fn render_document_viewport(
    fb: &mut Framebuffer,
    session: &BrowserSession,
    layout: &BrowserChromeLayout,
) {
    let vp = layout.viewport_rect;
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
    match kind {
        ToolbarButtonKind::Back => {
            fb.fill_rect(Rect::new(cx - 4, cy - 1, 9, 3), color);
            for d in 0..5 {
                fb.fill_rect(Rect::new(cx - 5 + d, cy - d, 2, d * 2 + 1), color);
            }
        }
        ToolbarButtonKind::Forward => {
            fb.fill_rect(Rect::new(cx - 5, cy - 1, 9, 3), color);
            for d in 0..5 {
                fb.fill_rect(Rect::new(cx + 4 - d, cy - d, 2, d * 2 + 1), color);
            }
        }
        ToolbarButtonKind::Stop => {
            for d in -4..=4 {
                fb.fill_rect(Rect::new(cx + d, cy + d, 2, 2), color);
                fb.fill_rect(Rect::new(cx + d, cy - d, 2, 2), color);
            }
        }
        ToolbarButtonKind::Refresh => {
            fb.stroke_circle(cx, cy, 5, color);
            fb.fill_rect(Rect::new(cx + 3, cy - 5, 4, 4), color);
        }
        ToolbarButtonKind::Home => {
            for d in 0..5 {
                fb.hline(cx - d, cx + d + 1, cy - 5 + d, color);
            }
            fb.fill_rect(Rect::new(cx - 4, cy, 9, 5), color);
        }
        ToolbarButtonKind::Search => {
            fb.stroke_circle(cx - 2, cy - 2, 4, color);
            for d in 0..4 {
                fb.fill_rect(Rect::new(cx + 1 + d, cy + 1 + d, 2, 2), color);
            }
        }
        ToolbarButtonKind::Favorites => {
            fb.fill_rect(Rect::new(cx - 1, cy - 5, 3, 11), color);
            fb.fill_rect(Rect::new(cx - 5, cy - 1, 11, 3), color);
            fb.fill_rect(Rect::new(cx - 3, cy - 3, 7, 7), color);
        }
        ToolbarButtonKind::History => {
            fb.stroke_circle(cx, cy, 5, color);
            fb.fill_rect(Rect::new(cx, cy - 3, 1, 4), color);
            fb.fill_rect(Rect::new(cx, cy, 3, 1), color);
        }
        ToolbarButtonKind::Tools => {
            fb.stroke_circle(cx, cy, 4, color);
            fb.fill_rect(Rect::new(cx - 1, cy - 6, 3, 2), color);
            fb.fill_rect(Rect::new(cx - 1, cy + 5, 3, 2), color);
            fb.fill_rect(Rect::new(cx - 6, cy - 1, 2, 3), color);
            fb.fill_rect(Rect::new(cx + 5, cy - 1, 2, 3), color);
        }
        ToolbarButtonKind::Extensions => {
            fb.fill_rect(Rect::new(cx - 4, cy - 3, 9, 7), color);
            fb.fill_circle(cx, cy - 4, 2, color);
            fb.fill_circle(cx + 5, cy, 2, color);
        }
        ToolbarButtonKind::Profile | ToolbarButtonKind::MoreMenu => {}
    }
}

fn draw_lock_icon(fb: &mut Framebuffer, cx: i32, cy: i32, color: Rgba) {
    fb.stroke_circle(cx, cy - 3, 3, color);
    fb.fill_rect(Rect::new(cx - 4, cy - 1, 9, 6), color);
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

    fn fill_rounded_rect(&mut self, rect: Rect, radius: i32, color: Rgba) {
        if rect.is_empty() {
            return;
        }
        let r = radius.min(rect.w / 2).min(rect.h / 2).max(0);
        let r2 = r * r;
        let x0 = rect.x.max(0);
        let y0 = rect.y.max(0);
        let x1 = rect.right().min(self.w);
        let y1 = rect.bottom().min(self.h);
        for y in y0..y1 {
            let dy = if y < rect.y + r {
                rect.y + r - y
            } else if y >= rect.bottom() - r {
                y - (rect.bottom() - r - 1)
            } else {
                0
            };
            for x in x0..x1 {
                let dx = if x < rect.x + r {
                    rect.x + r - x
                } else if x >= rect.right() - r {
                    x - (rect.right() - r - 1)
                } else {
                    0
                };
                if dx == 0 || dy == 0 || dx * dx + dy * dy <= r2 {
                    self.set_pixel(x, y, color);
                }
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
        let mut cursor_x = x;
        let step = 6 * scale;
        for ch in text.chars() {
            let glyph = glyph_5x7(ch);
            for (row, &bits) in glyph.iter().enumerate() {
                for col in 0..5 {
                    if (bits & (1 << (4 - col))) != 0 {
                        let px = cursor_x + (col as i32) * scale;
                        let py = y + (row as i32) * scale;
                        for sy in 0..scale {
                            for sx in 0..scale {
                                if clip.contains_point(px + sx, py + sy) {
                                    self.set_pixel(px + sx, py + sy, color);
                                }
                                if bold && clip.contains_point(px + sx + 1, py + sy) {
                                    self.set_pixel(px + sx + 1, py + sy, color);
                                }
                            }
                        }
                    }
                }
            }
            if underline {
                let uy = y + 7 * scale;
                for ux in cursor_x..cursor_x + 5 * scale {
                    if clip.contains_point(ux, uy) {
                        self.set_pixel(ux, uy, color);
                    }
                }
            }
            cursor_x += step;
        }
    }
}

/// Compact 5x7 ASCII bitmap font for crisp software rendering.
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x06, 0x06],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x06, 0x02, 0x04],
        ':' => [0x00, 0x06, 0x06, 0x00, 0x06, 0x06, 0x00],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        '?' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
        '=' => [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        ' ' => [0x00; 7],
        _ => [0x00, 0x0E, 0x0E, 0x0E, 0x0E, 0x00, 0x00],
    }
}
