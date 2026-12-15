//! Authentic per-edition Windows Start Menu User Profile menus across
//! Windows XP Luna, Windows 7 Aero, Windows 10 Fluent, and Windows 11 Mica.
//!
//! PORT-REF: explorer.exe:startmnu.cpp:CUserPane::_ShowProfileMenu
//! PORT-REF: explorer.exe:desktop2/userpane.cpp:CUserTile::PaintAeroFrame
//! PORT-REF: twinui.dll:StartView_UserAccountFlyout
//! PORT-REF: startmenuexperiencehost.exe:AccountFlyout_MicaCard

#![forbid(unsafe_code)]

use alloc::string::String;
use alloc::vec::Vec;

use crate::ported::rounded_corners_sdf::{
    draw_elevation_shadow_rgba32, fill_rounded_rect_sdf_rgba32,
    stroke_rounded_rect_aligned_sdf_rgba32, CornerRadii, ElevationPreset, Rect as SdfRect,
    Rgba as SdfRgba, StrokeAlign,
};
use crate::ported::start_menu_exact::{
    Rect, Rgba, WIN7_AERO_AVATAR_SIZE, XP_LUNA_AVATAR_SIZE,
};
use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};

/// Default display name shown in the Start Menu User Profile card.
pub const DEFAULT_PROFILE_USER_NAME: &str = "Darcy Reed";
/// Default local account email address stored in [`ProfileMenuState`].
pub const DEFAULT_PROFILE_EMAIL: &str = "darcy@vibeos.local";
/// Default account subtitle shown under the user name on Windows 11 Mica.
pub const DEFAULT_PROFILE_SUBTITLE: &str = "Local Account";

/// Windows 11 Mica circular avatar diameter in logical pixels.
pub const WIN11_AVATAR_DIAMETER: i32 = 40;
/// Windows 11 Mica floating profile card corner radius in logical pixels.
pub const WIN11_CARD_CORNER_RADIUS: i32 = 8;
/// Windows 11 Mica hover row corner radius in logical pixels.
pub const WIN11_ROW_CORNER_RADIUS: i32 = 4;
/// Windows 10 Fluent left navigation rail width in logical pixels.
pub const WIN10_LEFT_RAIL_WIDTH: i32 = 48;

/// Windows Start Menu User Profile menu visual era.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ProfileMenuEra {
    /// Windows XP Luna 48x48 white-rimmed avatar frame and Luna blue header.
    WinXpLuna,
    /// Windows 7 Aero 56x56 glossy glass avatar frame with rounded white inner border.
    Win7Aero,
    /// Windows 10 Fluent crisp dark Acrylic vertical menu anchored to the 48px left rail.
    Win10Fluent,
    /// Windows 11 Mica 8px SDF rounded floating card above the bottom-left Start user pill.
    Win11Mica,
}

impl ProfileMenuEra {
    /// All four supported Windows profile menu eras in chronological order.
    pub const ALL: [ProfileMenuEra; 4] = [
        Self::WinXpLuna,
        Self::Win7Aero,
        Self::Win10Fluent,
        Self::Win11Mica,
    ];
}

/// Action triggered by clicking a row in the Start Menu User Profile menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ProfileMenuAction {
    /// Opens User Accounts (Win 7) or Settings -> Accounts (Win 10 / Win 11).
    ChangeAccountSettings,
    /// Locks the desktop session (`LockWorkStation`).
    Lock,
    /// Signs out or logs off the current user (`ExitWindowsEx(EWX_LOGOFF)`).
    SignOut,
    /// Switches to another user session (`WTSDisconnectSession`).
    SwitchUser,
    /// Opens the Microsoft Account management page.
    ManageMicrosoftAccount,
}

impl ProfileMenuAction {
    /// Authentic Windows label for this action under the given era.
    pub const fn label_for_era(self, era: ProfileMenuEra) -> &'static str {
        match (self, era) {
            (Self::ChangeAccountSettings, ProfileMenuEra::Win7Aero) => "User Accounts",
            (Self::ChangeAccountSettings, _) => "Change account settings",
            (Self::Lock, _) => "Lock",
            (Self::SignOut, ProfileMenuEra::WinXpLuna) => "Log Off",
            (Self::SignOut, ProfileMenuEra::Win7Aero) => "Log off",
            (Self::SignOut, _) => "Sign out",
            (Self::SwitchUser, ProfileMenuEra::WinXpLuna) => "Switch User",
            (Self::SwitchUser, _) => "Switch user",
            (Self::ManageMicrosoftAccount, _) => "Manage my Microsoft account",
        }
    }
}

/// Interactive state for the Start Menu User Profile menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProfileMenuState {
    /// Active visual era for rendering and layout.
    pub era: ProfileMenuEra,
    /// User display name (default: `"Darcy Reed"`).
    pub user_name: String,
    /// User email address (default: `"darcy@vibeos.local"`).
    pub email: String,
    /// Account subtitle shown under the display name (default: `"Local Account"`).
    pub account_subtitle: String,
    /// Currently hovered action row index, if any.
    pub hovered_index: Option<usize>,
    /// Whether the pointer is hovering the user avatar frame (notably Win 7 Aero glow).
    pub avatar_hovered: bool,
    /// Whether the profile menu flyout is currently open.
    pub open: bool,
    /// Most recently activated profile action, if any.
    pub last_action: Option<ProfileMenuAction>,
}

impl Default for ProfileMenuState {
    fn default() -> Self {
        Self::new(ProfileMenuEra::Win11Mica)
    }
}

impl ProfileMenuState {
    /// Creates a closed profile menu state for `era` with default user `Darcy Reed`
    /// and email `darcy@vibeos.local`.
    pub fn new(era: ProfileMenuEra) -> Self {
        Self {
            era,
            user_name: String::from(DEFAULT_PROFILE_USER_NAME),
            email: String::from(DEFAULT_PROFILE_EMAIL),
            account_subtitle: String::from(DEFAULT_PROFILE_SUBTITLE),
            hovered_index: None,
            avatar_hovered: false,
            open: false,
            last_action: None,
        }
    }

    /// Opens the profile menu and clears stale hover state.
    pub fn open_menu(&mut self) {
        self.open = true;
        self.hovered_index = None;
        self.avatar_hovered = false;
    }

    /// Closes the profile menu and clears hover state.
    pub fn close_menu(&mut self) {
        self.open = false;
        self.hovered_index = None;
        self.avatar_hovered = false;
    }

    /// Toggles the open state of the profile menu.
    pub fn toggle(&mut self) {
        if self.open {
            self.close_menu();
        } else {
            self.open_menu();
        }
    }

    /// Updates hover state from a pointer hit test result.
    pub fn apply_hover(&mut self, hit: Option<ProfileMenuHit>) {
        match hit {
            Some(ProfileMenuHit::Row { index, .. }) => {
                self.hovered_index = Some(index);
                self.avatar_hovered = false;
            }
            Some(ProfileMenuHit::Avatar) => {
                self.hovered_index = None;
                self.avatar_hovered = true;
            }
            _ => {
                self.hovered_index = None;
                self.avatar_hovered = false;
            }
        }
    }

    /// Activates a profile flyout action, records it, and closes the flyout.
    pub fn activate_action(&mut self, action: ProfileMenuAction) -> ProfileMenuAction {
        self.last_action = Some(action);
        self.close_menu();
        action
    }

    /// Processes a hit-test result from a pointer click on the profile flyout.
    ///
    /// Clicking an action row activates that action and closes the flyout.
    /// Clicking outside (`None`) dismisses the flyout without triggering an action.
    pub fn activate_hit(&mut self, hit: Option<ProfileMenuHit>) -> Option<ProfileMenuAction> {
        match hit {
            Some(ProfileMenuHit::Row { action, .. }) => Some(self.activate_action(action)),
            Some(ProfileMenuHit::Avatar) => Some(self.activate_action(ProfileMenuAction::ChangeAccountSettings)),
            Some(ProfileMenuHit::Surface) => None,
            None => {
                self.close_menu();
                None
            }
        }
    }

    /// Hit-tests `(x, y)` against `layout` and dispatches the resulting click action.
    pub fn click_at(
        &mut self,
        layout: &ProfileMenuLayout,
        x: i32,
        y: i32,
    ) -> Option<ProfileMenuAction> {
        if !self.open {
            return None;
        }
        let hit = hit_test(layout, x, y);
        self.activate_hit(hit)
    }

    /// Computes two-letter uppercase monogram initials from `user_name` (e.g. `"DR"`).
    pub fn initials(&self) -> [char; 2] {
        let mut parts = self.user_name.split_whitespace();
        let first = parts
            .next()
            .and_then(|w| w.chars().next())
            .map(|c| c.to_ascii_uppercase())
            .unwrap_or('D');
        let second = parts
            .next()
            .and_then(|w| w.chars().next())
            .map(|c| c.to_ascii_uppercase())
            .unwrap_or('R');
        [first, second]
    }
}

/// Computed layout for a single action row inside the profile menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProfileMenuRowLayout {
    pub index: usize,
    pub action: ProfileMenuAction,
    pub label: &'static str,
    pub rect: Rect,
    pub icon_rect: Rect,
    pub label_rect: Rect,
    pub corner_radius_px: i32,
}

/// Complete geometry of a Start Menu User Profile menu for one Windows era.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProfileMenuLayout {
    pub era: ProfileMenuEra,
    pub menu_rect: Rect,
    pub corner_radius_px: i32,
    pub header_rect: Option<Rect>,
    pub avatar_rect: Option<Rect>,
    pub name_rect: Option<Rect>,
    pub subtitle_rect: Option<Rect>,
    pub separator_y: Option<i32>,
    pub rows: Vec<ProfileMenuRowLayout>,
}

/// Result of hit-testing a logical pixel coordinate against a [`ProfileMenuLayout`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProfileMenuHit {
    /// Pointer is over the user avatar frame (e.g. Win 7 56x56 glass tile, Win 11 40px ring).
    Avatar,
    /// Pointer is over action row `index`.
    Row {
        index: usize,
        action: ProfileMenuAction,
    },
    /// Pointer is inside the menu card background or header outside interactive items.
    Surface,
}

impl ProfileMenuHit {
    /// Returns the action associated with this hit, if any.
    pub const fn action(self) -> Option<ProfileMenuAction> {
        match self {
            Self::Row { action, .. } => Some(action),
            Self::Avatar | Self::Surface => None,
        }
    }

    /// Returns the hovered row index if this hit is a row.
    pub const fn row_index(self) -> Option<usize> {
        match self {
            Self::Row { index, .. } => Some(index),
            Self::Avatar | Self::Surface => None,
        }
    }
}

/// Returns the default ordered list of actions for the given Windows era.
pub fn default_actions_for_era(era: ProfileMenuEra) -> &'static [ProfileMenuAction] {
    match era {
        ProfileMenuEra::WinXpLuna => &[ProfileMenuAction::SignOut, ProfileMenuAction::SwitchUser],
        ProfileMenuEra::Win7Aero => &[
            ProfileMenuAction::ChangeAccountSettings,
            ProfileMenuAction::Lock,
            ProfileMenuAction::SwitchUser,
            ProfileMenuAction::SignOut,
        ],
        ProfileMenuEra::Win10Fluent => &[
            ProfileMenuAction::ChangeAccountSettings,
            ProfileMenuAction::Lock,
            ProfileMenuAction::SignOut,
        ],
        ProfileMenuEra::Win11Mica => &[
            ProfileMenuAction::ChangeAccountSettings,
            ProfileMenuAction::Lock,
            ProfileMenuAction::SignOut,
        ],
    }
}

/// Computes the exact pixel layout of the Start Menu User Profile menu for `era`,
/// anchored relative to `anchor_rect` and clamped within `(viewport_w, viewport_h)`.
pub fn compute_profile_menu_layout(
    era: ProfileMenuEra,
    anchor_rect: Rect,
    viewport_w: i32,
    viewport_h: i32,
) -> ProfileMenuLayout {
    let actions = default_actions_for_era(era);
    match era {
        ProfileMenuEra::Win11Mica => {
            let menu_w = 264;
            let header_h = 64;
            let sep_gap = 5;
            let row_h = 36;
            let row_gap = 2;
            let bottom_pad = 6;
            let row_count = actions.len() as i32;
            let menu_h =
                header_h + sep_gap + row_count * row_h + (row_count - 1).max(0) * row_gap + bottom_pad;

            let raw_x = anchor_rect.x;
            let raw_y = anchor_rect.y - menu_h - 6;
            let (menu_x, menu_y) = clamp_menu_origin(raw_x, raw_y, menu_w, menu_h, viewport_w, viewport_h, 4);
            let menu_rect = Rect::new(menu_x, menu_y, menu_w, menu_h);

            let header_rect = Rect::new(menu_x, menu_y, menu_w, header_h);
            let avatar_rect = Rect::new(
                menu_x + 14,
                menu_y + (header_h - WIN11_AVATAR_DIAMETER) / 2,
                WIN11_AVATAR_DIAMETER,
                WIN11_AVATAR_DIAMETER,
            );
            let text_x = avatar_rect.right() + 12;
            let text_w = (menu_rect.right() - 12 - text_x).max(0);
            let name_rect = Rect::new(text_x, menu_y + 15, text_w, 16);
            let subtitle_rect = Rect::new(text_x, menu_y + 34, text_w, 14);
            let separator_y = menu_y + header_h;

            let mut rows = Vec::with_capacity(actions.len());
            for (index, &action) in actions.iter().enumerate() {
                let ry = separator_y + sep_gap + (index as i32) * (row_h + row_gap);
                let rect = Rect::new(menu_x + 4, ry, menu_w - 8, row_h);
                let icon_rect = Rect::new(rect.x + 12, rect.y + (row_h - 16) / 2, 16, 16);
                let label_rect = Rect::new(
                    icon_rect.right() + 12,
                    rect.y + (row_h - 14) / 2,
                    (rect.right() - 10 - (icon_rect.right() + 12)).max(0),
                    14,
                );
                rows.push(ProfileMenuRowLayout {
                    index,
                    action,
                    label: action.label_for_era(era),
                    rect,
                    icon_rect,
                    label_rect,
                    corner_radius_px: WIN11_ROW_CORNER_RADIUS,
                });
            }

            ProfileMenuLayout {
                era,
                menu_rect,
                corner_radius_px: WIN11_CARD_CORNER_RADIUS,
                header_rect: Some(header_rect),
                avatar_rect: Some(avatar_rect),
                name_rect: Some(name_rect),
                subtitle_rect: Some(subtitle_rect),
                separator_y: Some(separator_y),
                rows,
            }
        }
        ProfileMenuEra::Win10Fluent => {
            let menu_w = 240;
            let top_pad = 4;
            let bottom_pad = 4;
            let row_h = 40;
            let menu_h = top_pad + (actions.len() as i32) * row_h + bottom_pad;

            // Anchored directly above the 48px left rail user button.
            let raw_x = anchor_rect.x;
            let raw_y = anchor_rect.y - menu_h;
            let (menu_x, menu_y) = clamp_menu_origin(raw_x, raw_y, menu_w, menu_h, viewport_w, viewport_h, 0);
            let menu_rect = Rect::new(menu_x, menu_y, menu_w, menu_h);

            let mut rows = Vec::with_capacity(actions.len());
            for (index, &action) in actions.iter().enumerate() {
                let ry = menu_y + top_pad + (index as i32) * row_h;
                let rect = Rect::new(menu_x, ry, menu_w, row_h);
                // Icon horizontally centered inside the 48px left rail alignment column.
                let icon_rect = Rect::new(
                    rect.x + (WIN10_LEFT_RAIL_WIDTH - 16) / 2,
                    rect.y + (row_h - 16) / 2,
                    16,
                    16,
                );
                let label_x = rect.x + WIN10_LEFT_RAIL_WIDTH;
                let label_rect = Rect::new(
                    label_x,
                    rect.y + (row_h - 14) / 2,
                    (rect.right() - 12 - label_x).max(0),
                    14,
                );
                rows.push(ProfileMenuRowLayout {
                    index,
                    action,
                    label: action.label_for_era(era),
                    rect,
                    icon_rect,
                    label_rect,
                    corner_radius_px: 0,
                });
            }

            ProfileMenuLayout {
                era,
                menu_rect,
                corner_radius_px: 0,
                header_rect: None,
                avatar_rect: None,
                name_rect: None,
                subtitle_rect: None,
                separator_y: None,
                rows,
            }
        }
        ProfileMenuEra::Win7Aero => {
            let menu_w = 220;
            let header_h = 96;
            let sep_gap = 6;
            let row_h = 28;
            let row_gap = 2;
            let bottom_pad = 8;
            let row_count = actions.len() as i32;
            let menu_h =
                header_h + sep_gap + row_count * row_h + (row_count - 1).max(0) * row_gap + bottom_pad;

            let raw_x = anchor_rect.x + (anchor_rect.w - menu_w) / 2;
            let raw_y = anchor_rect.y;
            let (menu_x, menu_y) = clamp_menu_origin(raw_x, raw_y, menu_w, menu_h, viewport_w, viewport_h, 4);
            let menu_rect = Rect::new(menu_x, menu_y, menu_w, menu_h);

            let header_rect = Rect::new(menu_x, menu_y, menu_w, header_h);
            let avatar_rect = Rect::new(
                menu_x + (menu_w - WIN7_AERO_AVATAR_SIZE) / 2,
                menu_y + 12,
                WIN7_AERO_AVATAR_SIZE,
                WIN7_AERO_AVATAR_SIZE,
            );
            let name_rect = Rect::new(menu_x + 12, avatar_rect.bottom() + 6, menu_w - 24, 16);
            let separator_y = menu_y + header_h;

            let mut rows = Vec::with_capacity(actions.len());
            for (index, &action) in actions.iter().enumerate() {
                let ry = separator_y + sep_gap + (index as i32) * (row_h + row_gap);
                let rect = Rect::new(menu_x + 6, ry, menu_w - 12, row_h);
                let icon_rect = Rect::new(rect.x + 8, rect.y + (row_h - 16) / 2, 16, 16);
                let label_rect = Rect::new(
                    icon_rect.right() + 10,
                    rect.y + (row_h - 14) / 2,
                    (rect.right() - 8 - (icon_rect.right() + 10)).max(0),
                    14,
                );
                rows.push(ProfileMenuRowLayout {
                    index,
                    action,
                    label: action.label_for_era(era),
                    rect,
                    icon_rect,
                    label_rect,
                    corner_radius_px: 3,
                });
            }

            ProfileMenuLayout {
                era,
                menu_rect,
                corner_radius_px: 6,
                header_rect: Some(header_rect),
                avatar_rect: Some(avatar_rect),
                name_rect: Some(name_rect),
                subtitle_rect: None,
                separator_y: Some(separator_y),
                rows,
            }
        }
        ProfileMenuEra::WinXpLuna => {
            let menu_w = 260;
            let header_h = 64;
            let sep_gap = 6;
            let row_h = 34;
            let row_gap = 4;
            let bottom_pad = 8;
            let row_count = actions.len() as i32;
            let menu_h =
                header_h + sep_gap + row_count * row_h + (row_count - 1).max(0) * row_gap + bottom_pad;

            let raw_x = anchor_rect.x;
            let raw_y = anchor_rect.y;
            let (menu_x, menu_y) = clamp_menu_origin(raw_x, raw_y, menu_w, menu_h, viewport_w, viewport_h, 4);
            let menu_rect = Rect::new(menu_x, menu_y, menu_w, menu_h);

            let header_rect = Rect::new(menu_x, menu_y, menu_w, header_h);
            let avatar_rect = Rect::new(
                menu_x + 8,
                menu_y + (header_h - XP_LUNA_AVATAR_SIZE) / 2,
                XP_LUNA_AVATAR_SIZE,
                XP_LUNA_AVATAR_SIZE,
            );
            let text_x = avatar_rect.right() + 10;
            let name_rect = Rect::new(
                text_x,
                menu_y + (header_h - 16) / 2,
                (menu_rect.right() - 10 - text_x).max(0),
                16,
            );
            let separator_y = menu_y + header_h;

            let mut rows = Vec::with_capacity(actions.len());
            for (index, &action) in actions.iter().enumerate() {
                let ry = separator_y + sep_gap + (index as i32) * (row_h + row_gap);
                let rect = Rect::new(menu_x + 6, ry, menu_w - 12, row_h);
                let icon_rect = Rect::new(rect.x + 10, rect.y + (row_h - 16) / 2, 16, 16);
                let label_rect = Rect::new(
                    icon_rect.right() + 10,
                    rect.y + (row_h - 14) / 2,
                    (rect.right() - 8 - (icon_rect.right() + 10)).max(0),
                    14,
                );
                rows.push(ProfileMenuRowLayout {
                    index,
                    action,
                    label: action.label_for_era(era),
                    rect,
                    icon_rect,
                    label_rect,
                    corner_radius_px: 2,
                });
            }

            ProfileMenuLayout {
                era,
                menu_rect,
                corner_radius_px: 5,
                header_rect: Some(header_rect),
                avatar_rect: Some(avatar_rect),
                name_rect: Some(name_rect),
                subtitle_rect: None,
                separator_y: Some(separator_y),
                rows,
            }
        }
    }
}

/// Hit-tests `(x, y)` against `layout`.
///
/// Returns `None` if `(x, y)` lies outside the profile menu bounds.
pub fn hit_test(layout: &ProfileMenuLayout, x: i32, y: i32) -> Option<ProfileMenuHit> {
    for row in &layout.rows {
        if rect_contains(row.rect, x, y) {
            return Some(ProfileMenuHit::Row {
                index: row.index,
                action: row.action,
            });
        }
    }

    if let Some(avatar) = layout.avatar_rect {
        if rect_contains(avatar, x, y) {
            return Some(ProfileMenuHit::Avatar);
        }
    }

    if rect_contains(layout.menu_rect, x, y) {
        return Some(ProfileMenuHit::Surface);
    }

    None
}

/// Renders the Start Menu User Profile menu into a straight-alpha RGBA32 framebuffer.
///
/// Does nothing when `state.open` is `false` or when the framebuffer dimensions are invalid.
pub fn render_profile_menu_rgba32(
    buf: &mut [u8],
    width: u32,
    height: u32,
    layout: &ProfileMenuLayout,
    state: &ProfileMenuState,
) {
    if !state.open || width == 0 || height == 0 {
        return;
    }
    let expected = (width as usize).saturating_mul(height as usize).saturating_mul(4);
    if buf.len() < expected {
        return;
    }

    match layout.era {
        ProfileMenuEra::Win11Mica => render_win11_mica(buf, width, height, layout, state),
        ProfileMenuEra::Win10Fluent => render_win10_fluent(buf, width, height, layout, state),
        ProfileMenuEra::Win7Aero => render_win7_aero(buf, width, height, layout, state),
        ProfileMenuEra::WinXpLuna => render_win_xp_luna(buf, width, height, layout, state),
    }
}

fn render_win11_mica(
    buf: &mut [u8],
    width: u32,
    height: u32,
    layout: &ProfileMenuLayout,
    state: &ProfileMenuState,
) {
    let card_sdf = to_sdf_rect(layout.menu_rect);
    let card_radii = CornerRadii::uniform(layout.corner_radius_px as f32);

    // Soft Win 11 DWM flyout elevation shadow.
    draw_elevation_shadow_rgba32(
        buf,
        width,
        height,
        card_sdf,
        card_radii,
        ElevationPreset::Win11MenuFlyout,
    );

    // Translucent Mica light acrylic card + crisp 1px inner-aligned border.
    fill_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        card_sdf,
        card_radii,
        SdfRgba::new(0xF3, 0xF3, 0xF3, 245),
    );
    stroke_rounded_rect_aligned_sdf_rgba32(
        buf,
        width,
        height,
        card_sdf,
        card_radii,
        1.0,
        StrokeAlign::Inner,
        SdfRgba::new(0x00, 0x00, 0x00, 22),
    );

    // Circular 40px avatar ring.
    if let Some(avatar) = layout.avatar_rect {
        let av_sdf = to_sdf_rect(avatar);
        let av_radii = CornerRadii::uniform((avatar.w as f32) * 0.5);
        let bg = if state.avatar_hovered {
            SdfRgba::new(0x10, 0x7A, 0xD6, 255)
        } else {
            SdfRgba::new(0x00, 0x67, 0xC0, 255)
        };
        fill_rounded_rect_sdf_rgba32(buf, width, height, av_sdf, av_radii, bg);

        // White inner ring + subtle dark outer ring for crisp circular edge.
        let inner = Rect::new(avatar.x + 2, avatar.y + 2, avatar.w - 4, avatar.h - 4);
        stroke_rounded_rect_aligned_sdf_rgba32(
            buf,
            width,
            height,
            to_sdf_rect(inner),
            CornerRadii::uniform((inner.w as f32) * 0.5),
            1.5,
            StrokeAlign::Inner,
            SdfRgba::new(255, 255, 255, 220),
        );
        stroke_rounded_rect_aligned_sdf_rgba32(
            buf,
            width,
            height,
            av_sdf,
            av_radii,
            1.0,
            StrokeAlign::Inner,
            SdfRgba::new(0, 0, 0, 38),
        );

        draw_avatar_initials(buf, width as usize, avatar, state.initials(), Rgba::WHITE, 13.0);
    }

    // Display name ("Darcy Reed") and subtitle ("Local Account").
    if let Some(name_rect) = layout.name_rect {
        draw_text_rgba32(
            buf,
            width as usize,
            name_rect.x,
            name_rect.y + 2,
            &state.user_name,
            [0x1A, 0x1A, 0x1A, 255],
            TextStyle::bold(13.0),
            name_rect.right(),
        );
    }
    if let Some(sub_rect) = layout.subtitle_rect {
        draw_text_rgba32(
            buf,
            width as usize,
            sub_rect.x,
            sub_rect.y + 2,
            &state.account_subtitle,
            [0x5F, 0x5F, 0x5F, 255],
            TextStyle::regular(11.0),
            sub_rect.right(),
        );
    }

    // Subtle horizontal separator between header and actions.
    if let Some(sep_y) = layout.separator_y {
        fill_solid_rect(
            buf,
            width,
            height,
            Rect::new(layout.menu_rect.x + 1, sep_y, layout.menu_rect.w - 2, 1),
            Rgba::new(0x00, 0x00, 0x00, 18),
        );
    }

    // 4px SDF rounded hover rows with crisp icons and AA text.
    for row in &layout.rows {
        let hovered = state.hovered_index == Some(row.index);
        if hovered {
            fill_rounded_rect_sdf_rgba32(
                buf,
                width,
                height,
                to_sdf_rect(row.rect),
                CornerRadii::uniform(row.corner_radius_px as f32),
                SdfRgba::new(0x00, 0x00, 0x00, 14),
            );
        }
        draw_action_icon(
            buf,
            width,
            height,
            row.icon_rect,
            row.action,
            ProfileMenuEra::Win11Mica,
            Rgba::from_hex(0x1F1F1F),
        );
        draw_text_rgba32(
            buf,
            width as usize,
            row.label_rect.x,
            row.label_rect.y + 2,
            row.label,
            [0x1A, 0x1A, 0x1A, 255],
            TextStyle::regular(12.0),
            row.label_rect.right(),
        );
    }
}

fn render_win10_fluent(
    buf: &mut [u8],
    width: u32,
    height: u32,
    layout: &ProfileMenuLayout,
    state: &ProfileMenuState,
) {
    let card_sdf = to_sdf_rect(layout.menu_rect);

    // Subtle Win 10 Fluent shadow.
    draw_elevation_shadow_rgba32(
        buf,
        width,
        height,
        card_sdf,
        CornerRadii::ZERO,
        ElevationPreset::Win10FluentMenu,
    );

    // Crisp dark Acrylic vertical panel.
    fill_solid_rect(
        buf,
        width,
        height,
        layout.menu_rect,
        Rgba::new(0x2B, 0x2B, 0x2B, 245),
    );
    stroke_rect_1px(buf, width, height, layout.menu_rect, Rgba::new(0x48, 0x48, 0x48, 255));

    for row in &layout.rows {
        let hovered = state.hovered_index == Some(row.index);
        if hovered {
            fill_solid_rect(buf, width, height, row.rect, Rgba::new(0x41, 0x41, 0x41, 255));
            // Fluent Reveal inner border highlight on hover.
            stroke_rect_1px(buf, width, height, row.rect, Rgba::new(0x66, 0x66, 0x66, 200));
        }

        draw_action_icon(
            buf,
            width,
            height,
            row.icon_rect,
            row.action,
            ProfileMenuEra::Win10Fluent,
            Rgba::WHITE,
        );
        draw_text_rgba32(
            buf,
            width as usize,
            row.label_rect.x,
            row.label_rect.y + 2,
            row.label,
            [255, 255, 255, 255],
            TextStyle::regular(12.0),
            row.label_rect.right(),
        );
    }
}

fn render_win7_aero(
    buf: &mut [u8],
    width: u32,
    height: u32,
    layout: &ProfileMenuLayout,
    state: &ProfileMenuState,
) {
    let card_sdf = to_sdf_rect(layout.menu_rect);
    let card_radii = CornerRadii::uniform(layout.corner_radius_px as f32);

    // Win 7 Aero DWM shadow.
    draw_elevation_shadow_rgba32(
        buf,
        width,
        height,
        card_sdf,
        card_radii,
        ElevationPreset::Win7AeroWindow,
    );

    // Aero translucent glass outer body.
    fill_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        card_sdf,
        card_radii,
        SdfRgba::new(0xDF, 0xEC, 0xF8, 244),
    );
    // Outer dark glass border + 1px inner white specular glass rim.
    stroke_rounded_rect_aligned_sdf_rgba32(
        buf,
        width,
        height,
        card_sdf,
        card_radii,
        1.0,
        StrokeAlign::Inner,
        SdfRgba::new(0x2B, 0x52, 0x7A, 220),
    );
    let inner_rim = Rect::new(
        layout.menu_rect.x + 1,
        layout.menu_rect.y + 1,
        layout.menu_rect.w - 2,
        layout.menu_rect.h - 2,
    );
    stroke_rounded_rect_aligned_sdf_rgba32(
        buf,
        width,
        height,
        to_sdf_rect(inner_rim),
        CornerRadii::uniform((layout.corner_radius_px - 1).max(0) as f32),
        1.0,
        StrokeAlign::Inner,
        SdfRgba::new(255, 255, 255, 210),
    );

    // 56x56 glossy glass avatar frame with rounded white inner border + hover glow.
    if let Some(avatar) = layout.avatar_rect {
        let av_sdf = to_sdf_rect(avatar);
        let av_radii = CornerRadii::uniform(6.0);

        if state.avatar_hovered {
            let glow = Rect::new(avatar.x - 2, avatar.y - 2, avatar.w + 4, avatar.h + 4);
            fill_rounded_rect_sdf_rgba32(
                buf,
                width,
                height,
                to_sdf_rect(glow),
                CornerRadii::uniform(8.0),
                SdfRgba::new(0x6C, 0xB8, 0xFF, 140),
            );
        }

        // Outer frosted glass bezel.
        fill_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            av_sdf,
            av_radii,
            SdfRgba::new(0xB8, 0xD6, 0xF2, 235),
        );
        stroke_rounded_rect_aligned_sdf_rgba32(
            buf,
            width,
            height,
            av_sdf,
            av_radii,
            1.0,
            StrokeAlign::Inner,
            SdfRgba::new(0x2C, 0x55, 0x7E, 230),
        );

        // Rounded white inner border (2px inset).
        let white_frame = Rect::new(avatar.x + 2, avatar.y + 2, avatar.w - 4, avatar.h - 4);
        stroke_rounded_rect_aligned_sdf_rgba32(
            buf,
            width,
            height,
            to_sdf_rect(white_frame),
            CornerRadii::uniform(4.0),
            2.0,
            StrokeAlign::Inner,
            SdfRgba::new(255, 255, 255, 250),
        );

        // Inner portrait tile with top glossy Aero sheen.
        let portrait = Rect::new(avatar.x + 5, avatar.y + 5, avatar.w - 10, avatar.h - 10);
        fill_vertical_gradient_rect(
            buf,
            width,
            height,
            portrait,
            Rgba::from_hex(0x3B8AD6),
            Rgba::from_hex(0x1B5494),
        );
        let gloss = Rect::new(portrait.x, portrait.y, portrait.w, portrait.h / 2);
        fill_vertical_gradient_rect(
            buf,
            width,
            height,
            gloss,
            Rgba::new(255, 255, 255, 115),
            Rgba::new(255, 255, 255, 25),
        );
        draw_avatar_initials(buf, width as usize, portrait, state.initials(), Rgba::WHITE, 16.0);
    }

    // Centered user name below the glass avatar frame.
    if let Some(name_rect) = layout.name_rect {
        let style = TextStyle::bold(12.0);
        let tw = measure_text_px(&state.user_name, style);
        let tx = name_rect.x + ((name_rect.w - tw) / 2).max(0);
        draw_text_rgba32(
            buf,
            width as usize,
            tx,
            name_rect.y + 2,
            &state.user_name,
            [0x15, 0x2B, 0x45, 255],
            style,
            name_rect.right(),
        );
    }

    if let Some(sep_y) = layout.separator_y {
        fill_solid_rect(
            buf,
            width,
            height,
            Rect::new(layout.menu_rect.x + 8, sep_y, layout.menu_rect.w - 16, 1),
            Rgba::new(0x9A, 0xB8, 0xD6, 200),
        );
        fill_solid_rect(
            buf,
            width,
            height,
            Rect::new(layout.menu_rect.x + 8, sep_y + 1, layout.menu_rect.w - 16, 1),
            Rgba::new(255, 255, 255, 200),
        );
    }

    for row in &layout.rows {
        let hovered = state.hovered_index == Some(row.index);
        if hovered {
            let row_sdf = to_sdf_rect(row.rect);
            let row_radii = CornerRadii::uniform(row.corner_radius_px as f32);
            fill_rounded_rect_sdf_rgba32(
                buf,
                width,
                height,
                row_sdf,
                row_radii,
                SdfRgba::new(0xD5, 0xE9, 0xFC, 240),
            );
            stroke_rounded_rect_aligned_sdf_rgba32(
                buf,
                width,
                height,
                row_sdf,
                row_radii,
                1.0,
                StrokeAlign::Inner,
                SdfRgba::new(0x7D, 0xA2, 0xCE, 255),
            );
        }

        draw_action_icon(
            buf,
            width,
            height,
            row.icon_rect,
            row.action,
            ProfileMenuEra::Win7Aero,
            Rgba::from_hex(0x1E4C7A),
        );
        draw_text_rgba32(
            buf,
            width as usize,
            row.label_rect.x,
            row.label_rect.y + 2,
            row.label,
            [0x15, 0x24, 0x36, 255],
            TextStyle::regular(11.0),
            row.label_rect.right(),
        );
    }
}

fn render_win_xp_luna(
    buf: &mut [u8],
    width: u32,
    height: u32,
    layout: &ProfileMenuLayout,
    state: &ProfileMenuState,
) {
    let card_sdf = to_sdf_rect(layout.menu_rect);
    let card_radii = CornerRadii::new(
        layout.corner_radius_px as f32,
        layout.corner_radius_px as f32,
        0.0,
        0.0,
    );

    // Classic XP Luna pale-blue body.
    fill_rounded_rect_sdf_rgba32(
        buf,
        width,
        height,
        card_sdf,
        card_radii,
        SdfRgba::new(0xD3, 0xE5, 0xFA, 255),
    );

    // Classic Luna blue gradient header.
    if let Some(header) = layout.header_rect {
        fill_vertical_gradient_rect(
            buf,
            width,
            height,
            header,
            Rgba::from_hex(0x1A59C4),
            Rgba::from_hex(0x3D8BF0),
        );
        // Top specular glossy line inside Luna header.
        fill_solid_rect(
            buf,
            width,
            height,
            Rect::new(header.x + 2, header.y + 1, header.w - 4, 2),
            Rgba::new(0x7E, 0xB8, 0xFA, 210),
        );
    }

    // Orange-gold XP Luna accent rule beneath the header.
    if let Some(sep_y) = layout.separator_y {
        fill_solid_rect(
            buf,
            width,
            height,
            Rect::new(layout.menu_rect.x + 1, sep_y, layout.menu_rect.w - 2, 2),
            Rgba::from_hex(0xE8922D),
        );
    }

    // Outer Luna royal blue border.
    stroke_rounded_rect_aligned_sdf_rgba32(
        buf,
        width,
        height,
        card_sdf,
        card_radii,
        1.0,
        StrokeAlign::Inner,
        SdfRgba::new(0x0E, 0x3B, 0x8F, 255),
    );

    // 48x48 white-rimmed avatar frame.
    if let Some(avatar) = layout.avatar_rect {
        let av_sdf = to_sdf_rect(avatar);
        let av_radii = CornerRadii::uniform(3.0);

        // Crisp 2px white rim around the avatar.
        fill_rounded_rect_sdf_rgba32(
            buf,
            width,
            height,
            av_sdf,
            av_radii,
            SdfRgba::new(255, 255, 255, 255),
        );
        stroke_rounded_rect_aligned_sdf_rgba32(
            buf,
            width,
            height,
            av_sdf,
            av_radii,
            1.0,
            StrokeAlign::Inner,
            SdfRgba::new(0x0D, 0x35, 0x7A, 220),
        );

        let portrait = Rect::new(avatar.x + 3, avatar.y + 3, avatar.w - 6, avatar.h - 6);
        let top_col = if state.avatar_hovered {
            Rgba::from_hex(0x5CA9F8)
        } else {
            Rgba::from_hex(0x468CE0)
        };
        fill_vertical_gradient_rect(
            buf,
            width,
            height,
            portrait,
            top_col,
            Rgba::from_hex(0x1E56A8),
        );
        draw_avatar_initials(buf, width as usize, portrait, state.initials(), Rgba::WHITE, 15.0);
    }

    // White bold user name with 1px dark blue drop shadow.
    if let Some(name_rect) = layout.name_rect {
        draw_text_rgba32(
            buf,
            width as usize,
            name_rect.x + 1,
            name_rect.y + 3,
            &state.user_name,
            [0x0A, 0x29, 0x63, 255],
            TextStyle::bold(14.0),
            name_rect.right(),
        );
        draw_text_rgba32(
            buf,
            width as usize,
            name_rect.x,
            name_rect.y + 2,
            &state.user_name,
            [255, 255, 255, 255],
            TextStyle::bold(14.0),
            name_rect.right(),
        );
    }

    // Log Off and Switch User action rows.
    for row in &layout.rows {
        let hovered = state.hovered_index == Some(row.index);
        if hovered {
            fill_rounded_rect_sdf_rgba32(
                buf,
                width,
                height,
                to_sdf_rect(row.rect),
                CornerRadii::uniform(row.corner_radius_px as f32),
                SdfRgba::new(0x31, 0x6A, 0xC5, 255),
            );
        }

        let icon_color = match (row.action, hovered) {
            (ProfileMenuAction::SignOut, _) => Rgba::from_hex(0xE8A824),
            (ProfileMenuAction::SwitchUser, _) => Rgba::from_hex(0x3C9A3C),
            (_, true) => Rgba::WHITE,
            (_, false) => Rgba::from_hex(0x1A3D7A),
        };
        draw_action_icon(
            buf,
            width,
            height,
            row.icon_rect,
            row.action,
            ProfileMenuEra::WinXpLuna,
            icon_color,
        );

        let text_rgba = if hovered {
            [255, 255, 255, 255]
        } else {
            [0x0F, 0x26, 0x4E, 255]
        };
        draw_text_rgba32(
            buf,
            width as usize,
            row.label_rect.x,
            row.label_rect.y + 2,
            row.label,
            text_rgba,
            TextStyle::regular(12.0),
            row.label_rect.right(),
        );
    }
}

fn draw_avatar_initials(
    buf: &mut [u8],
    stride_px: usize,
    rect: Rect,
    initials: [char; 2],
    color: Rgba,
    size_px: f32,
) {
    let mut text_buf = [0u8; 8];
    let mut len = 0usize;
    for ch in initials {
        let encoded = ch.encode_utf8(&mut text_buf[len..]);
        len += encoded.len();
    }
    let text = core::str::from_utf8(&text_buf[..len]).unwrap_or("DR");
    let style = TextStyle::bold(size_px);
    let tw = measure_text_px(text, style);
    let tx = rect.x + (rect.w - tw) / 2;
    let ty = rect.y + (rect.h - (size_px as i32)) / 2;
    draw_text_rgba32(
        buf,
        stride_px,
        tx,
        ty,
        text,
        [color.r, color.g, color.b, color.a],
        style,
        rect.right(),
    );
}

fn draw_action_icon(
    buf: &mut [u8],
    width: u32,
    height: u32,
    rect: Rect,
    action: ProfileMenuAction,
    era: ProfileMenuEra,
    color: Rgba,
) {
    let x = rect.x;
    let y = rect.y;
    match action {
        ProfileMenuAction::ChangeAccountSettings => {
            // Crisp user silhouette (head circle + shoulders arc).
            fill_solid_rect(buf, width, height, Rect::new(x + 6, y + 2, 4, 4), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 5, y + 3, 6, 2), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 4, y + 8, 8, 2), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 3, y + 10, 10, 4), color);
        }
        ProfileMenuAction::Lock => {
            // Crisp padlock: arched shackle + rectangular body + keyhole notch.
            fill_solid_rect(buf, width, height, Rect::new(x + 5, y + 2, 6, 1), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 4, y + 3, 2, 4), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 10, y + 3, 2, 4), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 3, y + 7, 10, 7), color);
            // Subtle keyhole contrast pixel in center.
            let hole = Rgba::new(255, 255, 255, 160);
            fill_solid_rect(buf, width, height, Rect::new(x + 7, y + 9, 2, 3), hole);
        }
        ProfileMenuAction::SignOut => {
            if era == ProfileMenuEra::WinXpLuna {
                // Classic XP Luna golden key icon.
                fill_solid_rect(buf, width, height, Rect::new(x + 2, y + 5, 5, 6), color);
                fill_solid_rect(buf, width, height, Rect::new(x + 7, y + 7, 7, 2), color);
                fill_solid_rect(buf, width, height, Rect::new(x + 10, y + 9, 2, 2), color);
                fill_solid_rect(buf, width, height, Rect::new(x + 13, y + 9, 1, 2), color);
            } else {
                // Crisp door frame + right exit arrow.
                fill_solid_rect(buf, width, height, Rect::new(x + 2, y + 2, 6, 1), color);
                fill_solid_rect(buf, width, height, Rect::new(x + 2, y + 13, 6, 1), color);
                fill_solid_rect(buf, width, height, Rect::new(x + 2, y + 2, 2, 12), color);
                fill_solid_rect(buf, width, height, Rect::new(x + 6, y + 7, 7, 2), color);
                fill_solid_rect(buf, width, height, Rect::new(x + 10, y + 5, 2, 2), color);
                fill_solid_rect(buf, width, height, Rect::new(x + 10, y + 9, 2, 2), color);
                fill_solid_rect(buf, width, height, Rect::new(x + 12, y + 6, 2, 4), color);
            }
        }
        ProfileMenuAction::SwitchUser => {
            // Crisp dual opposing arrows / switch user glyph.
            fill_solid_rect(buf, width, height, Rect::new(x + 3, y + 4, 9, 2), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 10, y + 2, 2, 6), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 12, y + 4, 2, 2), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 4, y + 10, 9, 2), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 4, y + 8, 2, 6), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 2, y + 10, 2, 2), color);
        }
        ProfileMenuAction::ManageMicrosoftAccount => {
            // 4-pane Microsoft account square badge.
            fill_solid_rect(buf, width, height, Rect::new(x + 2, y + 2, 5, 5), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 9, y + 2, 5, 5), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 2, y + 9, 5, 5), color);
            fill_solid_rect(buf, width, height, Rect::new(x + 9, y + 9, 5, 5), color);
        }
    }
}

fn clamp_menu_origin(
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    viewport_w: i32,
    viewport_h: i32,
    margin: i32,
) -> (i32, i32) {
    let max_x = (viewport_w - w - margin).max(margin);
    let max_y = (viewport_h - h - margin).max(margin);
    (x.clamp(margin, max_x), y.clamp(margin, max_y))
}

#[inline]
fn rect_contains(rect: Rect, x: i32, y: i32) -> bool {
    x >= rect.x && x < rect.right() && y >= rect.y && y < rect.bottom()
}

#[inline]
fn to_sdf_rect(r: Rect) -> SdfRect {
    SdfRect::new(r.x, r.y, r.w, r.h)
}

fn fill_solid_rect(buf: &mut [u8], width: u32, height: u32, rect: Rect, color: Rgba) {
    if rect.w <= 0 || rect.h <= 0 || color.a == 0 {
        return;
    }
    let x0 = rect.x.max(0) as u32;
    let y0 = rect.y.max(0) as u32;
    let x1 = rect.right().min(width as i32).max(0) as u32;
    let y1 = rect.bottom().min(height as i32).max(0) as u32;
    for y in y0..y1 {
        for x in x0..x1 {
            blend_pixel(buf, width, x, y, color);
        }
    }
}

fn stroke_rect_1px(buf: &mut [u8], width: u32, height: u32, rect: Rect, color: Rgba) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }
    fill_solid_rect(buf, width, height, Rect::new(rect.x, rect.y, rect.w, 1), color);
    fill_solid_rect(
        buf,
        width,
        height,
        Rect::new(rect.x, rect.bottom() - 1, rect.w, 1),
        color,
    );
    fill_solid_rect(buf, width, height, Rect::new(rect.x, rect.y + 1, 1, (rect.h - 2).max(0)), color);
    fill_solid_rect(
        buf,
        width,
        height,
        Rect::new(rect.right() - 1, rect.y + 1, 1, (rect.h - 2).max(0)),
        color,
    );
}

fn fill_vertical_gradient_rect(
    buf: &mut [u8],
    width: u32,
    height: u32,
    rect: Rect,
    top: Rgba,
    bottom: Rgba,
) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }
    let x0 = rect.x.max(0) as u32;
    let y0 = rect.y.max(0) as u32;
    let x1 = rect.right().min(width as i32).max(0) as u32;
    let y1 = rect.bottom().min(height as i32).max(0) as u32;
    let denom = (rect.h - 1).max(1) as f32;
    for y in y0..y1 {
        let t = ((y as i32 - rect.y) as f32 / denom).clamp(0.0, 1.0);
        let col = Rgba::new(
            lerp_u8(top.r, bottom.r, t),
            lerp_u8(top.g, bottom.g, t),
            lerp_u8(top.b, bottom.b, t),
            lerp_u8(top.a, bottom.a, t),
        );
        for x in x0..x1 {
            blend_pixel(buf, width, x, y, col);
        }
    }
}

#[inline]
fn lerp_u8(a: u8, b: u8, t: f32) -> u8 {
    ((a as f32) + ((b as f32) - (a as f32)) * t).round().clamp(0.0, 255.0) as u8
}

#[inline]
fn blend_pixel(buf: &mut [u8], width: u32, x: u32, y: u32, src: Rgba) {
    let idx = ((y * width + x) * 4) as usize;
    if idx + 3 >= buf.len() {
        return;
    }
    if src.a == 255 {
        buf[idx] = src.r;
        buf[idx + 1] = src.g;
        buf[idx + 2] = src.b;
        buf[idx + 3] = 255;
        return;
    }
    let sa = src.a as u32;
    let inv = 255 - sa;
    let da = buf[idx + 3] as u32;
    buf[idx] = ((src.r as u32 * sa + buf[idx] as u32 * inv + 127) / 255) as u8;
    buf[idx + 1] = ((src.g as u32 * sa + buf[idx + 1] as u32 * inv + 127) / 255) as u8;
    buf[idx + 2] = ((src.b as u32 * sa + buf[idx + 2] as u32 * inv + 127) / 255) as u8;
    buf[idx + 3] = (sa + (da * inv + 127) / 255).min(255) as u8;
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    fn pixel_at(buf: &[u8], width: u32, x: u32, y: u32) -> Rgba {
        let idx = ((y * width + x) * 4) as usize;
        Rgba::new(buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3])
    }

    fn count_non_bg_pixels(buf: &[u8], bg: Rgba) -> usize {
        buf.chunks_exact(4)
            .filter(|px| Rgba::new(px[0], px[1], px[2], px[3]) != bg)
            .count()
    }

    #[test]
    fn default_state_has_darcy_reed_and_vibeos_email() {
        let state = ProfileMenuState::default();
        assert_eq!(state.era, ProfileMenuEra::Win11Mica);
        assert_eq!(state.user_name, "Darcy Reed");
        assert_eq!(state.email, "darcy@vibeos.local");
        assert_eq!(state.account_subtitle, "Local Account");
        assert_eq!(state.hovered_index, None);
        assert!(!state.avatar_hovered);
        assert!(!state.open);
        assert_eq!(state.initials(), ['D', 'R']);
    }

    #[test]
    fn action_labels_cover_all_five_actions_and_eras() {
        assert_eq!(
            ProfileMenuAction::ChangeAccountSettings.label_for_era(ProfileMenuEra::Win11Mica),
            "Change account settings"
        );
        assert_eq!(
            ProfileMenuAction::ChangeAccountSettings.label_for_era(ProfileMenuEra::Win7Aero),
            "User Accounts"
        );
        assert_eq!(
            ProfileMenuAction::Lock.label_for_era(ProfileMenuEra::Win10Fluent),
            "Lock"
        );
        assert_eq!(
            ProfileMenuAction::SignOut.label_for_era(ProfileMenuEra::WinXpLuna),
            "Log Off"
        );
        assert_eq!(
            ProfileMenuAction::SignOut.label_for_era(ProfileMenuEra::Win7Aero),
            "Log off"
        );
        assert_eq!(
            ProfileMenuAction::SignOut.label_for_era(ProfileMenuEra::Win11Mica),
            "Sign out"
        );
        assert_eq!(
            ProfileMenuAction::SwitchUser.label_for_era(ProfileMenuEra::WinXpLuna),
            "Switch User"
        );
        assert_eq!(
            ProfileMenuAction::SwitchUser.label_for_era(ProfileMenuEra::Win7Aero),
            "Switch user"
        );
        assert_eq!(
            ProfileMenuAction::ManageMicrosoftAccount.label_for_era(ProfileMenuEra::Win11Mica),
            "Manage my Microsoft account"
        );
    }

    #[test]
    fn layouts_match_authentic_metrics_for_all_four_eras() {
        // Win 11 Mica: 8px rounded floating card above bottom-left user pill, 40px circular avatar,
        // separator, and 3 4px-rounded rows.
        let win11_anchor = Rect::new(360, 620, 140, 40);
        let win11 = compute_profile_menu_layout(ProfileMenuEra::Win11Mica, win11_anchor, 1280, 720);
        assert_eq!(win11.corner_radius_px, 8);
        assert!(win11.menu_rect.bottom() < win11_anchor.y);
        assert_eq!(win11.avatar_rect.unwrap().w, 40);
        assert_eq!(win11.avatar_rect.unwrap().h, 40);
        assert!(win11.name_rect.is_some());
        assert!(win11.subtitle_rect.is_some());
        assert!(win11.separator_y.is_some());
        assert_eq!(win11.rows.len(), 3);
        assert_eq!(win11.rows[0].label, "Change account settings");
        assert_eq!(win11.rows[0].action, ProfileMenuAction::ChangeAccountSettings);
        assert_eq!(win11.rows[0].corner_radius_px, 4);
        assert_eq!(win11.rows[1].label, "Lock");
        assert_eq!(win11.rows[2].label, "Sign out");

        // Win 10 Fluent: crisp 0px Acrylic vertical menu anchored to 48px left rail.
        let win10_anchor = Rect::new(0, 560, 48, 48);
        let win10 = compute_profile_menu_layout(ProfileMenuEra::Win10Fluent, win10_anchor, 1280, 720);
        assert_eq!(win10.corner_radius_px, 0);
        assert_eq!(win10.menu_rect.x, 0);
        assert_eq!(win10.menu_rect.bottom(), win10_anchor.y);
        assert!(win10.avatar_rect.is_none());
        assert_eq!(win10.rows.len(), 3);
        assert_eq!(win10.rows[0].label_rect.x, WIN10_LEFT_RAIL_WIDTH);
        assert_eq!(win10.rows[0].corner_radius_px, 0);

        // Win 7 Aero: 56x56 glossy glass avatar frame + 4 rows.
        let win7_anchor = Rect::new(300, 120, 56, 56);
        let win7 = compute_profile_menu_layout(ProfileMenuEra::Win7Aero, win7_anchor, 1024, 768);
        assert_eq!(win7.corner_radius_px, 6);
        let av7 = win7.avatar_rect.expect("Win 7 has 56x56 avatar");
        assert_eq!(av7.w, 56);
        assert_eq!(av7.h, 56);
        assert_eq!(win7.rows.len(), 4);
        assert_eq!(win7.rows[0].label, "User Accounts");
        assert_eq!(win7.rows[1].label, "Lock");
        assert_eq!(win7.rows[2].label, "Switch user");
        assert_eq!(win7.rows[3].label, "Log off");

        // Win XP Luna: 48x48 white-rimmed avatar + Luna blue header + 2 rows.
        let xp_anchor = Rect::new(8, 200, 380, 64);
        let xp = compute_profile_menu_layout(ProfileMenuEra::WinXpLuna, xp_anchor, 1024, 768);
        assert_eq!(xp.corner_radius_px, 5);
        assert!(xp.header_rect.is_some());
        let av_xp = xp.avatar_rect.expect("XP Luna has 48x48 avatar");
        assert_eq!(av_xp.w, 48);
        assert_eq!(av_xp.h, 48);
        assert_eq!(xp.rows.len(), 2);
        assert_eq!(xp.rows[0].label, "Log Off");
        assert_eq!(xp.rows[1].label, "Switch User");
    }

    #[test]
    fn hit_test_detects_rows_avatar_surface_and_outside_across_eras() {
        for era in ProfileMenuEra::ALL {
            let anchor = Rect::new(120, 420, 120, 48);
            let layout = compute_profile_menu_layout(era, anchor, 1024, 768);

            // Far outside returns None.
            assert_eq!(hit_test(&layout, 0, 0), None);
            assert_eq!(hit_test(&layout, 1023, 767), None);

            // Every row center hits its exact index and action.
            for row in &layout.rows {
                let cx = row.rect.x + row.rect.w / 2;
                let cy = row.rect.y + row.rect.h / 2;
                let hit = hit_test(&layout, cx, cy);
                assert_eq!(
                    hit,
                    Some(ProfileMenuHit::Row {
                        index: row.index,
                        action: row.action,
                    })
                );
                assert_eq!(hit.unwrap().action(), Some(row.action));
                assert_eq!(hit.unwrap().row_index(), Some(row.index));
            }

            // Avatar center hits Avatar when present.
            if let Some(av) = layout.avatar_rect {
                let hit = hit_test(&layout, av.x + av.w / 2, av.y + av.h / 2);
                assert_eq!(hit, Some(ProfileMenuHit::Avatar));
                assert_eq!(hit.unwrap().action(), None);
            }

            // Card corner inside menu_rect outside rows/avatar hits Surface.
            let sx = layout.menu_rect.x + 1;
            let sy = layout.menu_rect.y + 1;
            assert_eq!(hit_test(&layout, sx, sy), Some(ProfileMenuHit::Surface));
        }
    }

    #[test]
    fn closed_state_does_not_modify_framebuffer() {
        let w = 400u32;
        let h = 400u32;
        let mut fb = vec![0x33u8; (w * h * 4) as usize];
        let before = fb.clone();
        let state = ProfileMenuState::new(ProfileMenuEra::Win11Mica);
        let layout = compute_profile_menu_layout(
            ProfileMenuEra::Win11Mica,
            Rect::new(40, 320, 120, 40),
            w as i32,
            h as i32,
        );
        render_profile_menu_rgba32(&mut fb, w, h, &layout, &state);
        assert_eq!(fb, before);
    }

    #[test]
    fn rgba32_rendering_produces_authentic_pixels_and_hover_deltas_for_all_eras() {
        let w = 512u32;
        let h = 512u32;
        let bg = Rgba::new(0, 0, 0, 0);

        for era in ProfileMenuEra::ALL {
            let anchor = Rect::new(80, 320, 120, 48);
            let layout = compute_profile_menu_layout(era, anchor, w as i32, h as i32);

            let mut state = ProfileMenuState::new(era);
            state.open_menu();

            let mut base_fb = vec![0u8; (w * h * 4) as usize];
            render_profile_menu_rgba32(&mut base_fb, w, h, &layout, &state);
            let drawn = count_non_bg_pixels(&base_fb, bg);
            assert!(
                drawn > 5_000,
                "{era:?}: expected rich profile menu pixels, got {drawn}"
            );

            // Hovering row 0 must visibly change the framebuffer inside row 0.
            state.apply_hover(Some(ProfileMenuHit::Row {
                index: 0,
                action: layout.rows[0].action,
            }));
            let mut hover_fb = vec![0u8; (w * h * 4) as usize];
            render_profile_menu_rgba32(&mut hover_fb, w, h, &layout, &state);
            assert_ne!(
                base_fb, hover_fb,
                "{era:?}: hovering row 0 must change rendered pixels"
            );

            // Win 11 Mica corner pixel (0,0) of menu_rect must be transparent/soft-shadowed,
            // not opaque card interior, proving 8px SDF rounding.
            if era == ProfileMenuEra::Win11Mica {
                let corner = pixel_at(
                    &base_fb,
                    w,
                    layout.menu_rect.x as u32,
                    layout.menu_rect.y as u32,
                );
                let center = pixel_at(
                    &base_fb,
                    w,
                    (layout.menu_rect.x + layout.menu_rect.w / 2) as u32,
                    (layout.menu_rect.y + layout.menu_rect.h / 2) as u32,
                );
                assert!(
                    corner.a < center.a,
                    "Win 11 Mica 8px rounded corner alpha ({}) should be less than interior ({})",
                    corner.a,
                    center.a
                );
            }

            // Win 7 Aero avatar hover glow must visibly change pixels around the 56x56 frame.
            if era == ProfileMenuEra::Win7Aero {
                state.apply_hover(Some(ProfileMenuHit::Avatar));
                let mut av_hover_fb = vec![0u8; (w * h * 4) as usize];
                render_profile_menu_rgba32(&mut av_hover_fb, w, h, &layout, &state);
                assert_ne!(
                    base_fb, av_hover_fb,
                    "Win7Aero: hovering 56x56 avatar frame must draw glass glow"
                );
            }
        }
    }

    #[test]
    fn manage_microsoft_account_icon_renders_cleanly() {
        let w = 64u32;
        let h = 64u32;
        let mut fb = vec![0u8; (w * h * 4) as usize];
        draw_action_icon(
            &mut fb,
            w,
            h,
            Rect::new(16, 16, 16, 16),
            ProfileMenuAction::ManageMicrosoftAccount,
            ProfileMenuEra::Win11Mica,
            Rgba::from_hex(0x0067C0),
        );
        let lit = count_non_bg_pixels(&fb, Rgba::new(0, 0, 0, 0));
        assert_eq!(lit, 100); // Four 5x5 panes = 100 pixels.
    }

    #[test]
    fn profile_flyout_actions_activate_change_account_lock_and_sign_out() {
        for era in [
            ProfileMenuEra::Win7Aero,
            ProfileMenuEra::Win10Fluent,
            ProfileMenuEra::Win11Mica,
        ] {
            let mut state = ProfileMenuState::new(era);
            assert_eq!(state.user_name, "Darcy Reed");
            assert_eq!(state.email, "darcy@vibeos.local");
            assert_eq!(state.initials(), ['D', 'R']);

            let layout = compute_profile_menu_layout(era, Rect::new(24, 620, 180, 40), 1280, 720);

            for expected in [
                ProfileMenuAction::ChangeAccountSettings,
                ProfileMenuAction::Lock,
                ProfileMenuAction::SignOut,
            ] {
                let row = layout
                    .rows
                    .iter()
                    .find(|r| r.action == expected)
                    .expect("expected profile flyout action row");
                state.open_menu();
                assert!(state.open);
                let cx = row.rect.x + row.rect.w / 2;
                let cy = row.rect.y + row.rect.h / 2;
                let triggered = state.click_at(&layout, cx, cy);
                assert_eq!(triggered, Some(expected), "{era:?} action {expected:?}");
                assert_eq!(state.last_action, Some(expected));
                assert!(!state.open, "{era:?} clicking action closes flyout");
            }

            // Clicking outside dismisses the flyout without overwriting last_action.
            state.open_menu();
            assert_eq!(state.click_at(&layout, 0, 0), None);
            assert!(!state.open);
        }
    }
}
