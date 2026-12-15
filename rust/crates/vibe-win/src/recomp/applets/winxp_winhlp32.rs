#![forbid(unsafe_code)]

//! Interactive Windows Help Viewer (`winhlp32.exe` / `hh.exe` / `HelpCtr.exe`) recomp applet.
//!
//! Bridges the `recomp::applets` Win32 command/mouse/keyboard interface to the per-edition
//! `ported::help_support` state machine and RGBA32 renderer, providing clickable TOC/topic
//! navigation, Back/Forward session history, live search filtering, and host TrueType text
//! rendering via `ported::text_render::draw_text_rgba32`.

use crate::ported::help_support::{
    compute_layout, render_help_support_rgba32, ClassicNavTab, HelpAction, HelpEdition, HelpKey,
    HelpSupportState, HitRegion, HitTarget, SearchHit,
};

pub const PE_FILE_NAME: &str = "winhlp32.exe";

// Standard Help Viewer WM_COMMAND identifiers.
pub const IDM_HOME: u32 = 1001;
pub const IDM_BACK: u32 = 1002;
pub const IDM_FORWARD: u32 = 1003;
pub const IDM_HIDE_SHOW: u32 = 1004;
pub const IDM_SEARCH: u32 = 1005;
pub const IDM_EXIT: u32 = 1006;

/// Interactive Windows Help Viewer (`winhlp32.exe` / Help & Support) recomp state.
#[derive(Clone, Debug)]
pub struct WinXpWinHlp32Recomp {
    pub state: HelpSupportState,
    pub closed: bool,
    pub last_action: Option<HelpAction>,
}

impl Default for WinXpWinHlp32Recomp {
    fn default() -> Self {
        Self::new()
    }
}

impl WinXpWinHlp32Recomp {
    /// Creates a Help Viewer instance using Windows XP Help and Support Center chrome.
    pub fn new() -> Self {
        Self::with_edition(HelpEdition::WinXp)
    }

    /// Creates a Help Viewer instance for classic WinHelp/HTML Help (`Win2000`/`Win98`)
    /// or modern Help Pane (`Win7`..`Win11`).
    pub fn with_edition(edition: HelpEdition) -> Self {
        Self {
            state: HelpSupportState::new(edition),
            closed: false,
            last_action: None,
        }
    }

    /// Returns the active topic identifier.
    pub fn current_topic(&self) -> &'static str {
        self.state.current_topic
    }

    /// Navigates directly to a help topic by ID and pushes it onto Back/Forward history.
    pub fn open_topic(&mut self, topic_id: &'static str) -> bool {
        let ok = self.state.navigate_to_topic(topic_id);
        if ok {
            self.last_action = Some(HelpAction::NavigatedTopic(topic_id));
        }
        ok
    }

    /// Expands or collapses a category in the Table of Contents tree.
    pub fn toggle_category(&mut self, category_id: &'static str) -> bool {
        let expanded = self.state.toggle_category(category_id);
        self.last_action = Some(HelpAction::ToggledCategory(category_id, expanded));
        expanded
    }

    /// Returns whether Back navigation is currently available.
    pub fn can_go_back(&self) -> bool {
        self.state.can_go_back()
    }

    /// Returns whether Forward navigation is currently available.
    pub fn can_go_forward(&self) -> bool {
        self.state.can_go_forward()
    }

    /// Navigates backward one entry in history.
    pub fn go_back(&mut self) -> bool {
        let ok = self.state.go_back();
        if ok {
            self.last_action = Some(HelpAction::NavigatedBack);
        }
        ok
    }

    /// Navigates forward one entry in history.
    pub fn go_forward(&mut self) -> bool {
        let ok = self.state.go_forward();
        if ok {
            self.last_action = Some(HelpAction::NavigatedForward);
        }
        ok
    }

    /// Returns to the Help Home page / Welcome topic.
    pub fn go_home(&mut self) {
        self.state.navigate_home();
        self.last_action = Some(HelpAction::NavigatedHome);
    }

    /// Sets the live search filter query and immediately updates search results.
    pub fn set_search_query(&mut self, query: &str) {
        self.state.set_search_query(query);
    }

    /// Runs the current search query and switches to the Search Results view.
    pub fn run_search(&mut self) -> usize {
        let count = self.state.run_search();
        self.last_action = Some(HelpAction::RanSearch(count));
        count
    }

    /// Returns the ranked search results for the current search query.
    pub fn search_results(&self) -> &[SearchHit] {
        &self.state.search_results
    }

    /// Switches the active navigation tab in classic HTML Help (`Contents`, `Index`, `Search`).
    pub fn set_classic_tab(&mut self, tab: ClassicNavTab) {
        self.state.set_classic_tab(tab);
        self.last_action = Some(HelpAction::SwitchedClassicTab(tab));
    }

    /// Returns all clickable hit regions for the given viewport dimensions.
    pub fn hit_regions(&self, width: u32, height: u32) -> Vec<HitRegion> {
        compute_layout(&self.state, width as i32, height as i32).hit_regions
    }

    /// Finds the center `(x, y)` of the first hit region matching `target`.
    pub fn hit_center(&self, target: &HitTarget, width: u32, height: u32) -> Option<(i32, i32)> {
        self.hit_regions(width, height)
            .into_iter()
            .find(|r| &r.target == target)
            .map(|r| (r.rect.x + r.rect.w / 2, r.rect.y + r.rect.h / 2))
    }

    /// Dispatches a left mouse click at `(x, y)` inside a `(width, height)` client surface.
    pub fn wm_lbuttondown(
        &mut self,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
    ) -> Option<HelpAction> {
        self.state.set_viewport(width as i32, height as i32);
        let action = self.state.handle_click(x, y);
        if action.is_some() {
            self.last_action = action.clone();
        }
        action
    }

    /// Dispatches a keyboard event (search typing, Enter to search, Alt+Left/Right history).
    pub fn wm_keydown(&mut self, key: HelpKey) -> Option<HelpAction> {
        let action = self.state.handle_key(key);
        if action.is_some() {
            self.last_action = action.clone();
        }
        action
    }

    /// Dispatches a Win32 `WM_COMMAND` identifier.
    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDM_HOME => {
                self.go_home();
                true
            }
            IDM_BACK => self.go_back(),
            IDM_FORWARD => self.go_forward(),
            IDM_HIDE_SHOW => {
                let shown = self.state.toggle_nav_pane();
                self.last_action = Some(HelpAction::ToggledNavPane(shown));
                true
            }
            IDM_SEARCH => {
                let _ = self.run_search();
                true
            }
            IDM_EXIT => {
                self.closed = true;
                true
            }
            _ => false,
        }
    }

    /// Renders the Help Viewer client area to an RGBA32 framebuffer via `draw_text_rgba32`.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        render_help_support_rgba32(&self.state, width, height)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classic_toc_click_history_navigation_search_and_frame_diffs() {
        let mut help = WinXpWinHlp32Recomp::with_edition(HelpEdition::Win2000);
        let (w, h) = (760u32, 520u32);
        let frame_initial = help.render_rgba32(w, h);
        assert_eq!(frame_initial.len(), (w * h * 4) as usize);
        assert_eq!(help.current_topic(), "welcome_windows");
        assert!(!help.can_go_back());

        // 1. Click a topic link in the classic TOC pane.
        let (tx, ty) = help
            .hit_center(&HitTarget::TopicLink("keyboard_shortcuts"), w, h)
            .expect("keyboard_shortcuts TOC hit region");
        let act = help.wm_lbuttondown(tx, ty, w, h);
        assert_eq!(act, Some(HelpAction::NavigatedTopic("keyboard_shortcuts")));
        assert_eq!(help.current_topic(), "keyboard_shortcuts");
        assert!(help.can_go_back());
        let frame_topic = help.render_rgba32(w, h);
        assert_ne!(frame_initial, frame_topic, "Clicking TOC topic must update RGBA32 frame");

        // 2. Click Back toolbar button -> returns to welcome_windows and enables Forward.
        let (bx, by) = help
            .hit_center(&HitTarget::ToolbarBack, w, h)
            .expect("ToolbarBack hit region");
        assert_eq!(help.wm_lbuttondown(bx, by, w, h), Some(HelpAction::NavigatedBack));
        assert_eq!(help.current_topic(), "welcome_windows");
        assert!(help.can_go_forward());
        let frame_back = help.render_rgba32(w, h);
        assert_ne!(frame_topic, frame_back, "Back navigation must update RGBA32 frame");

        // 3. Click Forward toolbar button -> returns to keyboard_shortcuts.
        let (fx, fy) = help
            .hit_center(&HitTarget::ToolbarForward, w, h)
            .expect("ToolbarForward hit region");
        assert_eq!(
            help.wm_lbuttondown(fx, fy, w, h),
            Some(HelpAction::NavigatedForward)
        );
        assert_eq!(help.current_topic(), "keyboard_shortcuts");
        let frame_fwd = help.render_rgba32(w, h);
        assert_ne!(frame_back, frame_fwd, "Forward navigation must update RGBA32 frame");

        // 4. Switch to Search tab, filter by "explorer", and verify live results + RGBA32 diff.
        let (sx, sy) = help
            .hit_center(&HitTarget::ClassicTab(ClassicNavTab::Search), w, h)
            .expect("Search tab hit region");
        assert_eq!(
            help.wm_lbuttondown(sx, sy, w, h),
            Some(HelpAction::SwitchedClassicTab(ClassicNavTab::Search))
        );
        help.set_search_query("explorer");
        let hits = help.run_search();
        assert!(hits > 0, "Search for 'explorer' must return matching help topics");
        assert!(help
            .search_results()
            .iter()
            .any(|h| h.topic_id == "explorer_basics"));
        let frame_search = help.render_rgba32(w, h);
        assert_ne!(frame_fwd, frame_search, "Search filter view must update RGBA32 frame");
    }

    #[test]
    fn xp_help_support_search_history_and_host_truetype_text() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static CALLS: AtomicUsize = AtomicUsize::new(0);
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            text: &str,
            _rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            _clip: i32,
        ) {
            if !text.is_empty() {
                CALLS.fetch_add(1, Ordering::SeqCst);
            }
        }
        fn mock_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
            (text.len() as i32) * 7
        }

        let mut help = WinXpWinHlp32Recomp::new();
        let (w, h) = (760u32, 520u32);
        let frame_home = help.render_rgba32(w, h);

        // Open a topic, go back, go forward via WM_COMMAND.
        assert!(help.open_topic("cmd_basics"));
        let frame_topic = help.render_rgba32(w, h);
        assert_ne!(frame_home, frame_topic);
        assert!(help.wm_command(IDM_BACK));
        assert!(help.can_go_forward());
        assert!(help.wm_command(IDM_FORWARD));
        assert_eq!(help.current_topic(), "cmd_basics");

        // Search filter via query + WM_COMMAND(IDM_SEARCH).
        help.set_search_query("network");
        assert!(help.wm_command(IDM_SEARCH));
        assert!(!help.search_results().is_empty());
        let frame_search = help.render_rgba32(w, h);
        assert_ne!(frame_topic, frame_search);

        // Verify host TrueType text renderer is invoked.
        CALLS.store(0, Ordering::SeqCst);
        let _guard = crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        let _ = help.render_rgba32(w, h);
        drop(_guard);
        assert!(
            CALLS.load(Ordering::SeqCst) > 0,
            "winxp_winhlp32 must render text via draw_text_rgba32"
        );
    }
}
