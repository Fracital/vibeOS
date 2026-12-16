#![forbid(unsafe_code)]

//! 1:1 per-edition Internet Explorer (IE 5/6/7/9/11) and Microsoft Edge module.
//!
//! Grounded in Microsoft NT 5.1 `shell/iexplore/` (`iexplore.rc`, `rcids.h`,
//! `mainloop.cpp`) and `shell/shdocvw/` (`tlog.cpp`, `basesb.cpp`, `dochost.cpp`,
//! `resource.h`, `shdoclc.rc`), extended with authentic Aero/Metro IE 9/11 and
//! Fluent Microsoft Edge chrome and rendering.
//!
//! PORT-REF: iexplore.exe:rcids.h:RES_ICO_FRAME
//! PORT-REF: iexplore.exe:mainloop.cpp:IEWinMain
//! PORT-REF: shdocvw.dll:tlog.cpp:CTravelLog::Travel
//! PORT-REF: shdocvw.dll:basesb.cpp:CBaseBrowser2

pub mod chrome;
pub mod engine;

pub use chrome::{
    compute_chrome_layout, handle_click, handle_hover, handle_middle_click, hit_test,
    render_browser_rgba32, BrowserAction, BrowserChromeLayout, HitTarget, LinkHitRect,
    MenuItemLayout, TabLayout, ToolbarButtonKind, ToolbarButtonLayout, IE6_MENU_LABELS,
    IE6_TOOLBAR_BUTTONS,
};
pub use engine::{
    parse_html, resolve_relative_url, resolve_url, BlockKind, BrowserSession, BrowserTab,
    FavoriteItem, HistoryEntry, InlineSpan, InlineStyle, OmniboxSuggestion, OmniboxSuggestionKind,
    ParsedDocument, ResolvedUrl, SecurityZone, StyledBlock, UrlKind,
};

// NT 5.1 resource and command IDs (`shell/iexplore/rcids.h` and `shell/shdocvw/resource.h`).
pub const RES_ICO_FRAME: u32 = 32528;
pub const RES_ICO_HTML: u32 = 32529;
pub const IDI_HOMEPAGE: u32 = 32536;
pub const IDI_GOTOURL: u32 = 32537;
pub const IDI_INTERNET: u32 = 32542;
pub const IDI_SECURITY: u32 = 32546;
pub const IDS_INTERNETEXPLORER: u32 = 702;

pub const FCIDM_BROWSERFIRST: u32 = 0xA000;
pub const FCIDM_BROWSER_VIEW: u32 = FCIDM_BROWSERFIRST + 0x0200;
pub const FCIDM_STOP: u32 = FCIDM_BROWSER_VIEW + 0x001A;
pub const FCIDM_REFRESH: u32 = FCIDM_BROWSER_VIEW + 0x0020;
pub const FCIDM_BROWSER_EXPLORE: u32 = FCIDM_BROWSERFIRST + 0x0110;
pub const FCIDM_NAVIGATEBACK: u32 = FCIDM_BROWSER_EXPLORE + 0x0001;
pub const FCIDM_NAVIGATEFORWARD: u32 = FCIDM_BROWSER_EXPLORE + 0x0002;
pub const FCIDM_FAVORITES: u32 = FCIDM_BROWSER_EXPLORE + 0x0052;
pub const FCIDM_ADDTOFAVORITES: u32 = FCIDM_BROWSER_EXPLORE + 0x0053;

// NT 5.1 URL security zone constants (`urlmon.h` / `shdocvw`).
pub const URLZONE_LOCAL_MACHINE: u32 = 0;
pub const URLZONE_INTRANET: u32 = 1;
pub const URLZONE_TRUSTED: u32 = 2;
pub const URLZONE_INTERNET: u32 = 3;
pub const URLZONE_UNTRUSTED: u32 = 4;

/// Axis-aligned integer rectangle in client coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const ZERO: Self = Self::new(0, 0, 0, 0);

    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    pub const fn contains_point(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    pub const fn intersects(self, other: Rect) -> bool {
        !self.is_empty()
            && !other.is_empty()
            && self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }
}

/// Straight-alpha 8-bit sRGB RGBA color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub const fn from_hex(hex: u32) -> Self {
        Self {
            r: ((hex >> 16) & 0xFF) as u8,
            g: ((hex >> 8) & 0xFF) as u8,
            b: (hex & 0xFF) as u8,
            a: 255,
        }
    }

    pub const fn lerp(self, other: Rgba, t: u8) -> Rgba {
        let inv = 255 - t as u32;
        let tf = t as u32;
        Rgba {
            r: ((self.r as u32 * inv + other.r as u32 * tf) / 255) as u8,
            g: ((self.g as u32 * inv + other.g as u32 * tf) / 255) as u8,
            b: ((self.b as u32 * inv + other.b as u32 * tf) / 255) as u8,
            a: ((self.a as u32 * inv + other.a as u32 * tf) / 255) as u8,
        }
    }
}

/// Top-level visual chrome family across Windows eras.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BrowserChromeFamily {
    /// Win 95/98/ME/2000/XP: IE 5/6 Classic/Luna 6-menu + Standard Buttons + Address + Status bar.
    ClassicIe,
    /// Win 7 / 8.1: IE 9 / IE 11 Aero/Metro single-row circular Back/Forward + inline tabs.
    AeroIe,
    /// Win 10 / 11: Microsoft Edge Fluent rounded tabs + rounded omnibox pill + profile.
    FluentEdge,
}

/// Windows edition selector driving browser chrome and behavior.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BrowserEdition {
    Win95,
    Win98,
    WinMe,
    Win2000,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl BrowserEdition {
    pub const fn chrome_family(self) -> BrowserChromeFamily {
        match self {
            Self::Win95 | Self::Win98 | Self::WinMe | Self::Win2000 | Self::WinXp => {
                BrowserChromeFamily::ClassicIe
            }
            Self::Win7 | Self::Win81 => BrowserChromeFamily::AeroIe,
            Self::Win10 | Self::Win11 => BrowserChromeFamily::FluentEdge,
        }
    }

    pub const fn is_luna(self) -> bool {
        matches!(self, Self::WinXp)
    }

    pub const fn is_edge(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    pub const fn prefers_https(self) -> bool {
        matches!(self, Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11)
    }

    pub const fn supports_tabs(self) -> bool {
        !matches!(self.chrome_family(), BrowserChromeFamily::ClassicIe)
    }

    pub const fn app_title(self) -> &'static str {
        match self {
            Self::Win95 | Self::Win98 | Self::WinMe | Self::Win2000 | Self::WinXp => {
                "Microsoft Internet Explorer"
            }
            Self::Win7 | Self::Win81 => "Windows Internet Explorer",
            Self::Win10 | Self::Win11 => "Microsoft Edge",
        }
    }

    pub const fn exe_name(self) -> &'static str {
        match self {
            Self::Win10 | Self::Win11 => "msedge.exe",
            _ => "iexplore.exe",
        }
    }

    pub const fn window_class_name(self) -> &'static str {
        match self {
            Self::Win10 | Self::Win11 => "Chrome_WidgetWin_1",
            _ => "IEFrame",
        }
    }

    pub const fn default_home_url(self) -> &'static str {
        match self {
            Self::Win10 | Self::Win11 => "edge://newtab",
            _ => "about:home",
        }
    }

    pub const fn user_agent(self) -> &'static str {
        match self {
            Self::Win95 => "Mozilla/4.0 (compatible; MSIE 5.0; Windows 95)",
            Self::Win98 => "Mozilla/4.0 (compatible; MSIE 5.01; Windows 98)",
            Self::WinMe => "Mozilla/4.0 (compatible; MSIE 5.5; Windows 98; Win 9x 4.90)",
            Self::Win2000 => "Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.0)",
            Self::WinXp => "Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.1; SV1)",
            Self::Win7 => "Mozilla/5.0 (compatible; MSIE 9.0; Windows NT 6.1; Trident/5.0)",
            Self::Win81 => "Mozilla/5.0 (Windows NT 6.3; Trident/7.0; rv:11.0) like Gecko",
            Self::Win10 => {
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/120.0.0.0"
            }
            Self::Win11 => {
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131.0.0.0"
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn per_edition_chrome_pixels_are_distinct() {
        let ie6_xp = BrowserSession::new(BrowserEdition::WinXp);
        let ie5_98 = BrowserSession::new(BrowserEdition::Win98);
        let ie9_7 = BrowserSession::new(BrowserEdition::Win7);
        let ie11_81 = BrowserSession::new(BrowserEdition::Win81);
        let edge_10 = BrowserSession::new(BrowserEdition::Win10);
        let edge_11 = BrowserSession::new(BrowserEdition::Win11);

        let w = 800;
        let h = 500;
        let px_xp = render_browser_rgba32(&ie6_xp, w, h);
        let px_98 = render_browser_rgba32(&ie5_98, w, h);
        let px_7 = render_browser_rgba32(&ie9_7, w, h);
        let px_81 = render_browser_rgba32(&ie11_81, w, h);
        let px_10 = render_browser_rgba32(&edge_10, w, h);
        let px_11 = render_browser_rgba32(&edge_11, w, h);

        assert_eq!(px_xp.len(), (w * h * 4) as usize);
        // IE6 != IE9 != Edge
        assert_ne!(px_xp, px_7);
        assert_ne!(px_7, px_11);
        assert_ne!(px_xp, px_11);
        // Within-family edition distinctions
        assert_ne!(px_98, px_xp);
        assert_ne!(px_7, px_81);
        assert_ne!(px_10, px_11);
    }

    #[test]
    fn ie6_chrome_has_six_menus_eight_buttons_address_throbber_and_status_bar() {
        let session = BrowserSession::new(BrowserEdition::WinXp);
        let layout = compute_chrome_layout(&session, 800, 600);

        assert_eq!(layout.family, BrowserChromeFamily::ClassicIe);
        assert_eq!(layout.menu_items.len(), 6);
        let labels: Vec<&str> = layout.menu_items.iter().map(|m| m.label).collect();
        assert_eq!(
            labels,
            vec!["File", "Edit", "View", "Favorites", "Tools", "Help"]
        );
        assert_eq!(layout.toolbar_buttons.len(), 8);
        assert!(layout.go_button_rect.is_some());
        assert!(layout.throbber_rect.is_some());
        assert!(layout.status_bar_rect.is_some());
        assert!(layout.status_zone_rect.is_some());
        assert!(layout.tabs.is_empty());
    }

    #[test]
    fn ie9_and_edge_chrome_structures_match_editions() {
        let ie9 = BrowserSession::new(BrowserEdition::Win7);
        let l9 = compute_chrome_layout(&ie9, 900, 600);
        assert_eq!(l9.family, BrowserChromeFamily::AeroIe);
        assert!(l9.menu_items.is_empty());
        assert!(l9.status_bar_rect.is_none());
        assert!(l9.tabs.len() == 1);
        assert!(l9.new_tab_rect.is_some());
        assert!(l9
            .toolbar_buttons
            .iter()
            .any(|b| b.kind == ToolbarButtonKind::Back && b.circular));
        assert!(l9
            .toolbar_buttons
            .iter()
            .any(|b| b.kind == ToolbarButtonKind::Tools));

        let edge = BrowserSession::new(BrowserEdition::Win11);
        let le = compute_chrome_layout(&edge, 900, 600);
        assert_eq!(le.family, BrowserChromeFamily::FluentEdge);
        assert!(le.tab_strip_rect.is_some());
        assert!(le.lock_icon_rect.is_some());
        assert!(le.favorite_star_rect.is_some());
        let pr = le.profile_rect.expect("edge profile rect");
        assert_eq!(pr.w, 28);
        assert_eq!(pr.h, 28);
        assert!(le
            .toolbar_buttons
            .iter()
            .any(|b| b.kind == ToolbarButtonKind::Profile && b.circular));
        assert_eq!(edge.profile_name, "Darcy Reed");
        assert!(le
            .toolbar_buttons
            .iter()
            .any(|b| b.kind == ToolbarButtonKind::Extensions));
        assert!(le
            .toolbar_buttons
            .iter()
            .any(|b| b.kind == ToolbarButtonKind::MoreMenu));
    }

    #[test]
    fn multi_tab_and_travel_log_history_work() {
        let mut session = BrowserSession::new(BrowserEdition::Win11);
        assert_eq!(session.tabs.len(), 1);
        assert!(!session.active_tab().can_go_back());
        assert!(!session.active_tab().can_go_forward());

        session.navigate("https://example.com/a");
        session.navigate("https://example.com/b");
        assert!(session.active_tab().can_go_back());
        assert!(!session.active_tab().can_go_forward());
        assert_eq!(session.active_tab().url, "https://example.com/b");

        assert!(session.go_back());
        assert_eq!(session.active_tab().url, "https://example.com/a");
        assert!(session.active_tab().can_go_forward());

        // Navigating to a new page truncates forward history.
        session.navigate("https://example.com/c");
        assert!(!session.active_tab().can_go_forward());
        assert_eq!(session.active_tab().url, "https://example.com/c");

        assert!(session.go_back());
        assert!(session.go_forward());
        assert_eq!(session.active_tab().url, "https://example.com/c");

        // Multi-tab lifecycle.
        let t2 = session.new_tab(Some("https://github.com/"));
        assert_eq!(t2, 1);
        assert_eq!(session.tabs.len(), 2);
        assert_eq!(session.active_tab().url, "https://github.com/");
        assert!(session.select_tab(0));
        assert_eq!(session.active_tab().url, "https://example.com/c");
        assert!(session.close_tab(1));
        assert_eq!(session.tabs.len(), 1);
        // Closing last tab resets to about:blank.
        assert!(session.close_tab(0));
        assert_eq!(session.tabs.len(), 1);
        assert_eq!(session.active_tab().url, "about:blank");
    }

    #[test]
    fn url_resolver_handles_about_https_search_and_local_files() {
        let blank = resolve_url("about:blank", BrowserEdition::WinXp);
        assert_eq!(blank.kind, UrlKind::AboutBlank);
        assert_eq!(blank.zone, SecurityZone::LocalMachine);

        let https = resolve_url("https://vibeos.dev/docs", BrowserEdition::Win11);
        assert_eq!(https.kind, UrlKind::Https);
        assert!(https.is_https);
        assert_eq!(https.zone, SecurityZone::Internet);

        let bare_ie = resolve_url("example.com", BrowserEdition::WinXp);
        assert_eq!(bare_ie.normalized, "http://example.com");
        assert!(!bare_ie.is_https);

        let bare_edge = resolve_url("example.com", BrowserEdition::Win11);
        assert_eq!(bare_edge.normalized, "https://example.com");
        assert!(bare_edge.is_https);

        let query = resolve_url("windows xp luna theme", BrowserEdition::Win11);
        assert_eq!(query.kind, UrlKind::SearchQuery);
        assert!(query.normalized.contains("windows+xp+luna+theme"));

        let local = resolve_url("file://C:/Users/Darcy/notes.html", BrowserEdition::WinXp);
        assert_eq!(local.kind, UrlKind::LocalFile);
        assert_eq!(local.zone, SecurityZone::LocalMachine);
        assert_eq!(local.local_path.as_deref(), Some("C:/Users/Darcy/notes.html"));
    }

    #[test]
    fn html_parser_produces_styled_blocks_and_clickable_links() {
        let html = r#"
            <title>Test Page</title>
            <style>body { color: red; }</style>
            <script>alert("ignore");</script>
            <h1>Main Heading</h1>
            <h2>Sub Heading</h2>
            <h3>Section</h3>
            <p>Hello <b>bold</b> and <i>italic</i> &amp; <a href="/next.html">Next Page</a>.</p>
            <ul>
              <li>First item</li>
              <li>Second item</li>
            </ul>
            <pre>line 1
line 2</pre>
        "#;

        let doc = parse_html(html);
        assert_eq!(doc.title, "Test Page");
        assert_eq!(doc.links, vec!["/next.html"]);
        assert!(doc.blocks.iter().any(|b| b.kind == BlockKind::Heading1));
        assert!(doc.blocks.iter().any(|b| b.kind == BlockKind::Heading2));
        assert!(doc.blocks.iter().any(|b| b.kind == BlockKind::Heading3));
        assert_eq!(
            doc.blocks
                .iter()
                .filter(|b| b.kind == BlockKind::ListItem)
                .count(),
            2
        );
        assert!(doc.blocks.iter().any(|b| b.kind == BlockKind::Preformatted));

        let para = doc
            .blocks
            .iter()
            .find(|b| b.kind == BlockKind::Paragraph)
            .expect("paragraph block");
        assert!(para.spans.iter().any(|s| s.style.bold && s.text.contains("bold")));
        assert!(para.spans.iter().any(|s| s.style.italic && s.text.contains("italic")));
        assert!(para
            .spans
            .iter()
            .any(|s| s.href.as_deref() == Some("/next.html") && s.style.underline));
    }

    #[test]
    fn favorites_and_local_file_viewing_and_interactive_clicks() {
        let mut session = BrowserSession::new(BrowserEdition::Win11);
        session.register_local_file(
            "C:/Docs/index.html",
            "<title>Local Docs</title><h1>Local</h1><p><a href=\"file:///C:/Docs/page2.txt\">Open Text</a></p>",
        );
        session.register_local_file("C:/Docs/page2.txt", "Plain text line 1\nPlain text line 2");

        session.navigate("file://C:/Docs/index.html");
        assert_eq!(session.active_tab().title, "Local Docs");
        assert_eq!(session.active_tab().zone, SecurityZone::LocalMachine);

        // Toggle favorite via clicking the Edge omnibox star.
        let layout = compute_chrome_layout(&session, 900, 600);
        let star = layout.favorite_star_rect.expect("edge star rect");
        let act = handle_click(&mut session, 900, 600, star.x + 4, star.y + 4);
        assert_eq!(act, BrowserAction::ToggledFavorite(true));
        assert!(session.is_favorite("file:///C:/Docs/index.html"));

        // Click the rendered <a> link in the viewport to open page2.txt.
        let link = layout
            .link_hits
            .iter()
            .find(|l| l.href == "file:///C:/Docs/page2.txt")
            .expect("rendered link hit rect");
        let nav_act = handle_click(&mut session, 900, 600, link.rect.x + 4, link.rect.y + 4);
        assert_eq!(
            nav_act,
            BrowserAction::Navigated("file:///C:/Docs/page2.txt".to_string())
        );
        assert_eq!(
            session.active_tab().document.blocks[0].kind,
            BlockKind::Preformatted
        );

        // Click '+' new tab button in Edge chrome.
        let nt = layout.new_tab_rect.expect("new tab rect");
        let tab_act = handle_click(&mut session, 900, 600, nt.x + 4, nt.y + 4);
        assert_eq!(tab_act, BrowserAction::OpenedNewTab(1));
        assert_eq!(session.tabs.len(), 2);
    }

    #[test]
    fn ie6_throbber_animation_updates_rendered_pixels() {
        let mut session = BrowserSession::new(BrowserEdition::WinXp);
        session.set_loading(true);
        let frame0 = render_browser_rgba32(&session, 640, 400);
        session.tick_throbber();
        let frame1 = render_browser_rgba32(&session, 640, 400);
        assert_ne!(frame0, frame1);
    }

    #[test]
    fn edge_ntp_quick_links_and_bookmarks_render_vector_icons_not_letter_boxes() {
        use std::cell::RefCell;
        use std::collections::HashSet;

        thread_local! {
            static DRAWN_CHROME_TEXTS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride_px: usize,
            _x: i32,
            _y: i32,
            text: &str,
            _rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            _max_x: i32,
        ) {
            DRAWN_CHROME_TEXTS.with(|v| v.borrow_mut().push(text.to_string()));
        }
        fn mock_measure(text: &str, style: crate::ported::text_render::TextStyle) -> i32 {
            ((text.chars().count() as f32) * style.size_px * 0.55) as i32
        }

        let session = BrowserSession::new(BrowserEdition::Win11);
        let w = 960;
        let h = 640;

        DRAWN_CHROME_TEXTS.with(|v| v.borrow_mut().clear());
        let fb = {
            let _guard =
                crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
            render_browser_rgba32(&session, w, h)
        };
        assert_eq!(fb.len(), (w * h * 4) as usize);

        // Monogram letter boxes ("V", "GH", "D", "M", "G", "N") and invented profile/bookmark
        // text ("DR", "Darcy Reed", "New Tab") must never be drawn on Edge chrome.
        DRAWN_CHROME_TEXTS.with(|v| {
            let texts = v.borrow();
            for forbidden in ["V", "GH", "D", "M", "G", "N", "DR", "Darcy Reed", "New Tab"] {
                assert!(
                    !texts.iter().any(|t| t == forbidden),
                    "unexpected monogram or invented Edge chrome text drawn: {forbidden}"
                );
            }
            assert!(texts.iter().any(|t| t == "vibeOS"));
            assert!(texts.iter().any(|t| t == "GitHub"));
            assert!(texts.iter().any(|t| t == "Docs"));
            assert!(texts.iter().any(|t| t == "MSN"));
        });

        // Verify the NTP quick-link band contains rich multi-color anti-aliased vector pixels.
        let wi = w as i32;
        let hi = h as i32;
        let layout = compute_chrome_layout(&session, wi, hi);
        let pr = layout.profile_rect.expect("edge profile rect");
        let mut avatar_colors = HashSet::new();
        for py in (pr.y + 3).max(0)..(pr.bottom() - 3).min(hi) {
            for px in (pr.x + 3).max(0)..(pr.right() - 3).min(wi) {
                let idx = ((py * wi + px) * 4) as usize;
                avatar_colors.insert((fb[idx], fb[idx + 1], fb[idx + 2]));
            }
        }
        assert!(
            avatar_colors.len() >= 20,
            "Edge circular profile button should render the real multi-color avatar photo, found {} colors",
            avatar_colors.len()
        );
        let vp = layout.viewport_rect;
        let mut distinct_colors = HashSet::new();
        for py in (vp.y + 120).max(0)..(vp.y + 240).min(hi) {
            for px in (wi / 4)..(wi * 3 / 4) {
                let idx = ((py * wi + px) * 4) as usize;
                distinct_colors.insert((fb[idx], fb[idx + 1], fb[idx + 2]));
            }
        }
        assert!(
            distinct_colors.len() >= 40,
            "Edge NTP quick-link icons should render rich multi-color anti-aliased vectors, found {} colors",
            distinct_colors.len()
        );
    }

    #[test]
    fn edge_identity_tabs_omnibox_autocomplete_and_profile_flyout() {
        let mut edge = BrowserSession::new(BrowserEdition::Win11);
        assert_eq!(edge.exe_name(), "msedge.exe");
        assert_eq!(edge.window_class_name(), "Chrome_WidgetWin_1");
        let ie = BrowserSession::new(BrowserEdition::WinXp);
        assert_eq!(ie.exe_name(), "iexplore.exe");
        assert_eq!(ie.window_class_name(), "IEFrame");

        let w = 960;
        let h = 640;

        // 1. Multi-tab hover, switching, and middle-click close with zero clipping.
        edge.new_tab(Some("https://github.com/"));
        edge.new_tab(Some("https://vibeos.dev/docs"));
        assert_eq!(edge.tabs.len(), 3);
        let lay_tabs = compute_chrome_layout(&edge, w, h);
        let nt = lay_tabs.new_tab_rect.expect("new tab rect");
        assert!(nt.right() <= w, "new tab button must not clip past right edge");
        assert!(handle_hover(&mut edge, w, h, lay_tabs.tabs[0].rect.x + 12, lay_tabs.tabs[0].rect.y + 12));
        assert_eq!(edge.hovered_tab, Some(0));
        let fb_hover = render_browser_rgba32(&edge, w as u32, h as u32);
        assert!(handle_hover(&mut edge, w, h, lay_tabs.tabs[0].close_rect.x + 4, lay_tabs.tabs[0].close_rect.y + 4));
        assert_eq!(edge.hovered_close_tab, Some(0));
        assert!(handle_hover(&mut edge, w, h, nt.x + 6, nt.y + 6));
        assert!(edge.hovered_new_tab);

        // Middle-click closes tab 1.
        let mid_act = handle_middle_click(&mut edge, w, h, lay_tabs.tabs[1].rect.x + 12, lay_tabs.tabs[1].rect.y + 12);
        assert_eq!(mid_act, BrowserAction::ClosedTab(1));
        assert_eq!(edge.tabs.len(), 2);

        // 2. Omnibox click focuses/selects URL, typing filters live autocomplete, Enter navigates.
        let lay_omni = compute_chrome_layout(&edge, w, h);
        let omni = lay_omni.address_input_rect;
        let focus_act = handle_click(&mut edge, w, h, omni.x + 40, omni.y + 12);
        assert_eq!(focus_act, BrowserAction::FocusedAddressBar);
        assert!(edge.address_focused);
        assert!(edge.address_selected_all);
        for ch in "git".chars() {
            assert!(edge.handle_omnibox_char(ch));
        }
        assert!(!edge.address_selected_all);
        assert_eq!(edge.active_tab().address_input, "git");
        assert!(
            edge.omnibox_suggestions
                .iter()
                .any(|s| s.kind == OmniboxSuggestionKind::Bookmark && s.url.contains("github.com")),
            "omnibox must suggest matching bookmark"
        );
        assert!(
            edge.omnibox_suggestions
                .iter()
                .any(|s| s.kind == OmniboxSuggestionKind::Search),
            "omnibox must include live search suggestion"
        );
        // Down arrow selects first suggestion (GitHub bookmark) and Enter navigates cleanly.
        assert!(edge.handle_omnibox_keydown(0x28).is_none());
        let nav = edge.handle_omnibox_keydown(0x0D).expect("Enter should navigate");
        assert!(nav.contains("github.com"));
        assert!(!edge.address_focused);

        // 3. Clicking circular cat avatar opens Profile flyout; clicking outside dismisses it.
        let lay_prof = compute_chrome_layout(&edge, w, h);
        let pr = lay_prof.profile_rect.expect("profile rect");
        let open_act = handle_click(&mut edge, w, h, pr.x + 14, pr.y + 14);
        assert_eq!(open_act, BrowserAction::ToggledProfileMenu(true));
        assert!(edge.profile_menu_open);
        let fb_flyout = render_browser_rgba32(&edge, w as u32, h as u32);
        assert_ne!(fb_hover, fb_flyout);

        // Toggle sync inside flyout.
        let lay_open = compute_chrome_layout(&edge, w, h);
        let sync_r = lay_open.profile_sync_toggle_rect.expect("sync toggle rect");
        assert_eq!(
            handle_click(&mut edge, w, h, sync_r.x + 10, sync_r.y + 10),
            BrowserAction::ToggledProfileSync(false)
        );
        assert!(!edge.profile_sync_enabled);

        // Click outside flyout dismisses it.
        let dismiss_act = handle_click(&mut edge, w, h, 40, 260);
        assert_eq!(dismiss_act, BrowserAction::ToggledProfileMenu(false));
        assert!(!edge.profile_menu_open);

        // Re-open and click Manage profile settings.
        assert_eq!(
            handle_click(&mut edge, w, h, pr.x + 14, pr.y + 14),
            BrowserAction::ToggledProfileMenu(true)
        );
        let lay_open2 = compute_chrome_layout(&edge, w, h);
        let manage_r = lay_open2.profile_manage_rect.expect("manage settings rect");
        assert_eq!(
            handle_click(&mut edge, w, h, manage_r.x + 10, manage_r.y + 10),
            BrowserAction::OpenedProfileSettings
        );
        assert!(!edge.profile_menu_open);
    }
}
