//! Anti-aliased SDF/vector icon rasterizer for Windows Control Panel categories
//! and classic applets across Windows 95 through Windows 11.
//!
//! All icons are drawn in normalized `[0.0, 1.0]` coordinates inside the target
//! `Rect` with analytic coverage anti-aliasing and Porter-Duff `over` blending,
//! producing crisp multi-color icons at 16x16, 32x32, and 48x48.

use super::{Rect, Rgba};

/// Render a crisp anti-aliased Control Panel icon for `stem` inside `rect`.
pub fn draw_control_panel_icon(buf: &mut [u8], w: usize, h: usize, rect: Rect, stem: &str) {
    if rect.is_empty() || w == 0 || h == 0 {
        return;
    }
    let mut canvas = IconCanvas::new(buf, w, h, rect);
    match stem {
        // Modern & XP category icons
        "category-system-security" | "action-center" | "security-and-maintenance" => {
            draw_system_and_security(&mut canvas);
        }
        "category-security-center" => {
            draw_xp_security_center(&mut canvas);
        }
        "category-performance" => {
            draw_performance_and_maintenance(&mut canvas);
        }
        "category-network-internet"
        | "network-and-sharing-center"
        | "network-connections"
        | "network-and-dial-up-connections"
        | "network"
        | "internet"
        | "internet-options" => {
            draw_network_and_internet(&mut canvas);
        }
        "category-hardware-sound" | "devices-and-printers" => {
            draw_hardware_and_sound(&mut canvas);
        }
        "category-printers-hardware" | "printers" | "printers-and-faxes" => {
            draw_printers_and_hardware(&mut canvas);
        }
        "category-sounds"
        | "sound"
        | "sounds"
        | "sounds-and-audio-devices"
        | "sounds-and-multimedia"
        | "multimedia" => {
            draw_sounds_and_audio(&mut canvas);
        }
        "category-programs"
        | "programs-and-features"
        | "add-remove-programs"
        | "add-or-remove-programs"
        | "default-programs" => {
            draw_programs(&mut canvas);
        }
        "category-user-accounts"
        | "user-accounts"
        | "users-and-passwords"
        | "passwords" => {
            draw_user_accounts(&mut canvas);
        }
        "category-appearance"
        | "personalization"
        | "display"
        | "desktop-themes"
        | "color-management" => {
            draw_appearance_and_personalization(&mut canvas);
        }
        "category-clock-region"
        | "region"
        | "region-and-language"
        | "regional-and-language-options"
        | "regional-options"
        | "regional-settings" => {
            draw_clock_and_region(&mut canvas);
        }
        "date-and-time" | "date-time" => {
            draw_analog_clock(&mut canvas, 0.50, 0.50, 0.42);
        }
        "category-accessibility" | "accessibility-options" | "ease-of-access-center" => {
            draw_ease_of_access(&mut canvas);
        }

        // Classic and modern individual applets
        "system" | "device-manager" | "devices" | "add-hardware" | "add-new-hardware"
        | "add-remove-hardware" => {
            draw_system_monitor(&mut canvas);
        }
        "windows-firewall" | "windows-defender-firewall" => {
            draw_firewall(&mut canvas);
        }
        "windows-update" | "automatic-updates" => {
            draw_windows_update(&mut canvas);
        }
        "power-options" | "power-management" => {
            draw_power_options(&mut canvas);
        }
        "keyboard" => {
            draw_keyboard(&mut canvas);
        }
        "mouse" => {
            draw_mouse(&mut canvas);
        }
        "fonts" => {
            draw_fonts(&mut canvas);
        }
        "folder-options" | "file-explorer-options" => {
            draw_folder_options(&mut canvas);
        }
        "taskbar-and-start-menu" | "taskbar-and-navigation" => {
            draw_taskbar(&mut canvas);
        }
        "administrative-tools" | "windows-tools" | "services" | "console" | "ports" => {
            draw_admin_gears(&mut canvas);
        }
        "game-controllers" | "joystick" => {
            draw_gamepad(&mut canvas);
        }
        "modems" | "phone-and-modem" | "phone-and-modem-options" | "telephony" => {
            draw_modem(&mut canvas);
        }
        _ => {
            draw_admin_gears(&mut canvas);
        }
    }
}

struct IconCanvas<'a> {
    buf: &'a mut [u8],
    w: usize,
    h: usize,
    rect: Rect,
    inv_w: f32,
    inv_h: f32,
    aa: f32,
}

impl<'a> IconCanvas<'a> {
    fn new(buf: &'a mut [u8], w: usize, h: usize, rect: Rect) -> Self {
        let rw = rect.w.max(1) as f32;
        let rh = rect.h.max(1) as f32;
        let min_dim = rw.min(rh);
        Self {
            buf,
            w,
            h,
            rect,
            inv_w: 1.0 / rw,
            inv_h: 1.0 / rh,
            aa: 1.0 / min_dim,
        }
    }

    #[inline]
    fn blend_px(&mut self, x: i32, y: i32, color: Rgba, coverage: f32) {
        if coverage <= 0.001 || x < 0 || y < 0 || x >= self.w as i32 || y >= self.h as i32 {
            return;
        }
        let a = (color.a as f32 / 255.0) * coverage.clamp(0.0, 1.0);
        if a <= 0.001 {
            return;
        }
        let inv_a = 1.0 - a;
        let idx = ((y as usize) * self.w + (x as usize)) * 4;
        let dr = self.buf[idx] as f32;
        let dg = self.buf[idx + 1] as f32;
        let db = self.buf[idx + 2] as f32;
        self.buf[idx] = (color.r as f32 * a + dr * inv_a).round().clamp(0.0, 255.0) as u8;
        self.buf[idx + 1] = (color.g as f32 * a + dg * inv_a).round().clamp(0.0, 255.0) as u8;
        self.buf[idx + 2] = (color.b as f32 * a + db * inv_a).round().clamp(0.0, 255.0) as u8;
        self.buf[idx + 3] = 255;
    }

    fn fill_sdf<S, C>(&mut self, sdf: S, color_fn: C)
    where
        S: Fn(f32, f32) -> f32,
        C: Fn(f32, f32) -> Rgba,
    {
        let x0 = self.rect.x.max(0);
        let y0 = self.rect.y.max(0);
        let x1 = self.rect.right().min(self.w as i32);
        let y1 = self.rect.bottom().min(self.h as i32);
        let aa = self.aa;
        for y in y0..y1 {
            let v = ((y - self.rect.y) as f32 + 0.5) * self.inv_h;
            for x in x0..x1 {
                let u = ((x - self.rect.x) as f32 + 0.5) * self.inv_w;
                let d = sdf(u, v);
                if d < aa {
                    let cov = (0.5 - d / aa).clamp(0.0, 1.0);
                    if cov > 0.001 {
                        self.blend_px(x, y, color_fn(u, v), cov);
                    }
                }
            }
        }
    }

    fn fill_circle(&mut self, cx: f32, cy: f32, r: f32, color: Rgba) {
        self.fill_sdf(|u, v| sd_circle(u, v, cx, cy, r), |_, _| color);
    }

    fn fill_circle_vgrad(&mut self, cx: f32, cy: f32, r: f32, top: Rgba, bottom: Rgba) {
        let y0 = cy - r;
        let span = (2.0 * r).max(0.001);
        self.fill_sdf(
            |u, v| sd_circle(u, v, cx, cy, r),
            |_, v| lerp_rgba(top, bottom, ((v - y0) / span).clamp(0.0, 1.0)),
        );
    }

    fn stroke_circle(&mut self, cx: f32, cy: f32, r: f32, half_w: f32, color: Rgba) {
        self.fill_sdf(
            |u, v| sd_circle(u, v, cx, cy, r).abs() - half_w,
            |_, _| color,
        );
    }

    fn fill_rounded_rect(
        &mut self,
        cx: f32,
        cy: f32,
        hx: f32,
        hy: f32,
        radius: f32,
        top: Rgba,
        bottom: Rgba,
    ) {
        let y0 = cy - hy;
        let span = (2.0 * hy).max(0.001);
        self.fill_sdf(
            |u, v| sd_rounded_box(u, v, cx, cy, hx, hy, radius),
            |_, v| lerp_rgba(top, bottom, ((v - y0) / span).clamp(0.0, 1.0)),
        );
    }

    fn stroke_rounded_rect(
        &mut self,
        cx: f32,
        cy: f32,
        hx: f32,
        hy: f32,
        radius: f32,
        half_w: f32,
        color: Rgba,
    ) {
        self.fill_sdf(
            |u, v| sd_rounded_box(u, v, cx, cy, hx, hy, radius).abs() - half_w,
            |_, _| color,
        );
    }

    fn stroke_segment(&mut self, ax: f32, ay: f32, bx: f32, by: f32, radius: f32, color: Rgba) {
        self.fill_sdf(
            |u, v| sd_segment(u, v, ax, ay, bx, by) - radius,
            |_, _| color,
        );
    }

    fn fill_triangle(
        &mut self,
        ax: f32,
        ay: f32,
        bx: f32,
        by: f32,
        cx: f32,
        cy: f32,
        color: Rgba,
    ) {
        self.fill_sdf(
            |u, v| sd_triangle(u, v, ax, ay, bx, by, cx, cy),
            |_, _| color,
        );
    }

    fn stroke_arc(
        &mut self,
        cx: f32,
        cy: f32,
        r: f32,
        half_w: f32,
        a0: f32,
        a1: f32,
        color: Rgba,
    ) {
        self.fill_sdf(
            |u, v| sd_arc(u, v, cx, cy, r, a0, a1) - half_w,
            |_, _| color,
        );
    }
}

#[inline]
fn lerp_rgba(a: Rgba, b: Rgba, t: f32) -> Rgba {
    let t = t.clamp(0.0, 1.0);
    Rgba::new(
        (a.r as f32 + (b.r as f32 - a.r as f32) * t).round() as u8,
        (a.g as f32 + (b.g as f32 - a.g as f32) * t).round() as u8,
        (a.b as f32 + (b.b as f32 - a.b as f32) * t).round() as u8,
        (a.a as f32 + (b.a as f32 - a.a as f32) * t).round() as u8,
    )
}

#[inline]
fn sd_circle(u: f32, v: f32, cx: f32, cy: f32, r: f32) -> f32 {
    let dx = u - cx;
    let dy = v - cy;
    (dx * dx + dy * dy).sqrt() - r
}

#[inline]
fn sd_ellipse(u: f32, v: f32, cx: f32, cy: f32, rx: f32, ry: f32) -> f32 {
    let nx = (u - cx) / rx.max(0.001);
    let ny = (v - cy) / ry.max(0.001);
    let k = (nx * nx + ny * ny).sqrt();
    (k - 1.0) * rx.min(ry)
}

#[inline]
fn sd_rounded_box(u: f32, v: f32, cx: f32, cy: f32, hx: f32, hy: f32, r: f32) -> f32 {
    let r = r.min(hx).min(hy);
    let qx = (u - cx).abs() - (hx - r);
    let qy = (v - cy).abs() - (hy - r);
    let ox = qx.max(0.0);
    let oy = qy.max(0.0);
    (ox * ox + oy * oy).sqrt() + qx.max(qy).min(0.0) - r
}

#[inline]
fn sd_segment(u: f32, v: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let pax = u - ax;
    let pay = v - ay;
    let bax = bx - ax;
    let bay = by - ay;
    let denom = (bax * bax + bay * bay).max(1e-6);
    let h = ((pax * bax + pay * bay) / denom).clamp(0.0, 1.0);
    let dx = pax - bax * h;
    let dy = pay - bay * h;
    (dx * dx + dy * dy).sqrt()
}

#[inline]
fn sd_triangle(u: f32, v: f32, ax: f32, ay: f32, bx: f32, by: f32, cx: f32, cy: f32) -> f32 {
    let d1 = sd_segment(u, v, ax, ay, bx, by);
    let d2 = sd_segment(u, v, bx, by, cx, cy);
    let d3 = sd_segment(u, v, cx, cy, ax, ay);
    let dist = d1.min(d2).min(d3);

    let c1 = (bx - ax) * (v - ay) - (by - ay) * (u - ax);
    let c2 = (cx - bx) * (v - by) - (cy - by) * (u - bx);
    let c3 = (ax - cx) * (v - cy) - (ay - cy) * (u - cx);
    let inside = (c1 >= 0.0 && c2 >= 0.0 && c3 >= 0.0) || (c1 <= 0.0 && c2 <= 0.0 && c3 <= 0.0);
    if inside {
        -dist
    } else {
        dist
    }
}

#[inline]
fn sd_arc(u: f32, v: f32, cx: f32, cy: f32, r: f32, a0: f32, a1: f32) -> f32 {
    let dx = u - cx;
    let dy = v - cy;
    let ang = dy.atan2(dx);
    if ang >= a0 && ang <= a1 {
        ((dx * dx + dy * dy).sqrt() - r).abs()
    } else {
        let p0x = cx + r * a0.cos();
        let p0y = cy + r * a0.sin();
        let p1x = cx + r * a1.cos();
        let p1y = cy + r * a1.sin();
        let d0 = ((u - p0x).powi(2) + (v - p0y).powi(2)).sqrt();
        let d1 = ((u - p1x).powi(2) + (v - p1y).powi(2)).sqrt();
        d0.min(d1)
    }
}

/// Signed distance to a classic Windows security shield centered at `(cx, cy)`
/// with half-width `hw` and half-height `hh`.
#[inline]
fn sd_shield(u: f32, v: f32, cx: f32, cy: f32, hw: f32, hh: f32) -> f32 {
    let x = (u - cx).abs();
    let y = (v - cy) / hh.max(0.001); // -1 at top, +1 at bottom tip
    let top_curve = -1.0 + 0.10 * (x / hw.max(0.001)).powi(2);
    let d_top = (top_curve - y) * hh;
    let d_bottom = (y - 1.0) * hh;
    // Side wall tapers smoothly below y = 0.05 to a point at y = 1.0
    let t = ((y - 0.05) / 0.95).clamp(0.0, 1.0);
    let allowed_x = hw * (1.0 - t * t * 0.96);
    let d_side = x - allowed_x;
    d_side.max(d_top).max(d_bottom)
}

/// Helper: draw a shaded blue Earth globe with green continents and subtle meridian lines.
fn draw_globe(c: &mut IconCanvas<'_>, cx: f32, cy: f32, r: f32) {
    // Drop shadow
    c.fill_circle(cx + 0.02, cy + 0.03, r, Rgba::new(20, 40, 80, 48));
    // Ocean sphere gradient
    c.fill_sdf(
        |u, v| sd_circle(u, v, cx, cy, r),
        |u, v| {
            let lx = (u - (cx - r * 0.35)) / (r * 1.6);
            let ly = (v - (cy - r * 0.35)) / (r * 1.6);
            let radial = (lx * lx + ly * ly).sqrt().clamp(0.0, 1.0);
            lerp_rgba(Rgba::from_hex(0x64C7FF), Rgba::from_hex(0x1354A6), radial)
        },
    );
    // Green continent blobs clipped inside globe
    c.fill_sdf(
        |u, v| {
            let g = sd_circle(u, v, cx, cy, r * 0.96);
            let c1 = sd_ellipse(u, v, cx - r * 0.25, cy - r * 0.20, r * 0.34, r * 0.26);
            let c2 = sd_ellipse(u, v, cx + r * 0.26, cy - r * 0.08, r * 0.28, r * 0.34);
            let c3 = sd_ellipse(u, v, cx - r * 0.08, cy + r * 0.34, r * 0.24, r * 0.20);
            g.max(c1.min(c2).min(c3))
        },
        |_, v| {
            let t = ((v - (cy - r)) / (2.0 * r)).clamp(0.0, 1.0);
            lerp_rgba(Rgba::from_hex(0x66BB6A), Rgba::from_hex(0x2E7D32), t)
        },
    );
    // Subtle latitude & meridian grid lines clipped inside globe
    c.fill_sdf(
        |u, v| {
            let g = sd_circle(u, v, cx, cy, r * 0.96);
            let eq = (v - cy).abs() - r * 0.03;
            let lat1 = (v - (cy - r * 0.44)).abs() - r * 0.025;
            let lat2 = (v - (cy + r * 0.44)).abs() - r * 0.025;
            let mer = sd_ellipse(u, v, cx, cy, r * 0.46, r).abs() - r * 0.03;
            g.max(eq.min(lat1).min(lat2).min(mer))
        },
        |_, _| Rgba::new(255, 255, 255, 115),
    );
    // Rim stroke
    c.stroke_circle(cx, cy, r, r * 0.045, Rgba::from_hex(0x0E3D7A));
}

/// Helper: draw a crisp metallic gear centered at `(cx, cy)`.
fn draw_gear(c: &mut IconCanvas<'_>, cx: f32, cy: f32, r: f32, fill_top: Rgba, fill_bot: Rgba) {
    let teeth = 8;
    let body_r = r * 0.76;
    let tooth_r = r * 0.20;
    c.fill_sdf(
        |u, v| {
            let mut d = sd_circle(u, v, cx, cy, body_r);
            for i in 0..teeth {
                let ang = (i as f32) * std::f32::consts::TAU / (teeth as f32);
                let tx = cx + r * 0.80 * ang.cos();
                let ty = cy + r * 0.80 * ang.sin();
                d = d.min(sd_circle(u, v, tx, ty, tooth_r));
            }
            let hole = -sd_circle(u, v, cx, cy, r * 0.34);
            d.max(hole)
        },
        |_, v| {
            let t = ((v - (cy - r)) / (2.0 * r)).clamp(0.0, 1.0);
            lerp_rgba(fill_top, fill_bot, t)
        },
    );
    c.stroke_circle(cx, cy, r * 0.34, r * 0.06, Rgba::from_hex(0x4A5568));
}

/// Helper: draw an analog clock face centered at `(cx, cy)` with radius `r`.
fn draw_analog_clock(c: &mut IconCanvas<'_>, cx: f32, cy: f32, r: f32) {
    // Drop shadow
    c.fill_circle(cx + 0.02, cy + 0.03, r, Rgba::new(20, 35, 65, 55));
    // Blue/steel bezel
    c.fill_circle_vgrad(
        cx,
        cy,
        r,
        Rgba::from_hex(0x4A90D9),
        Rgba::from_hex(0x1B4B8A),
    );
    // White dial face
    c.fill_circle_vgrad(
        cx,
        cy,
        r * 0.84,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xEBF3FA),
    );
    // Cardinal ticks (12, 3, 6, 9)
    let tick_col = Rgba::from_hex(0x2C3E50);
    let tw = r * 0.055;
    c.stroke_segment(cx, cy - r * 0.72, cx, cy - r * 0.56, tw, tick_col);
    c.stroke_segment(cx, cy + r * 0.56, cx, cy + r * 0.72, tw, tick_col);
    c.stroke_segment(cx - r * 0.72, cy, cx - r * 0.56, cy, tw, tick_col);
    c.stroke_segment(cx + r * 0.56, cy, cx + r * 0.72, cy, tw, tick_col);
    // Hour hand (10 o'clock)
    c.stroke_segment(
        cx,
        cy,
        cx - r * 0.34,
        cy - r * 0.24,
        r * 0.075,
        Rgba::from_hex(0x1A202C),
    );
    // Minute hand (2 o'clock)
    c.stroke_segment(
        cx,
        cy,
        cx + r * 0.42,
        cy - r * 0.36,
        r * 0.055,
        Rgba::from_hex(0x1A202C),
    );
    // Red second hand
    c.stroke_segment(
        cx,
        cy,
        cx + r * 0.16,
        cy + r * 0.48,
        r * 0.035,
        Rgba::from_hex(0xD93025),
    );
    // Center pin
    c.fill_circle(cx, cy, r * 0.10, Rgba::from_hex(0x1B4B8A));
}

/// 1. System and Security: blue/white/gold security shield + checkmark + small gear.
fn draw_system_and_security(c: &mut IconCanvas<'_>) {
    // Subtle gear peeking at bottom-right
    draw_gear(
        c,
        0.74,
        0.74,
        0.20,
        Rgba::from_hex(0xCFD8E3),
        Rgba::from_hex(0x718096),
    );

    // Shield drop shadow
    c.fill_sdf(
        |u, v| sd_shield(u, v, 0.48, 0.51, 0.34, 0.41),
        |_, _| Rgba::new(15, 30, 60, 52),
    );
    // Outer metallic rim
    c.fill_sdf(
        |u, v| sd_shield(u, v, 0.46, 0.48, 0.34, 0.41),
        |_, v| {
            let t = ((v - 0.07) / 0.82).clamp(0.0, 1.0);
            lerp_rgba(Rgba::from_hex(0xE2E8F0), Rgba::from_hex(0x4A5568), t)
        },
    );
    // Inner blue (left) and gold (right) shield quadrants
    c.fill_sdf(
        |u, v| sd_shield(u, v, 0.46, 0.48, 0.29, 0.35),
        |u, v| {
            let t = ((v - 0.13) / 0.70).clamp(0.0, 1.0);
            let is_right = u >= 0.46;
            let is_bottom = v >= 0.46;
            match (is_right, is_bottom) {
                (false, false) => lerp_rgba(Rgba::from_hex(0x42A5F5), Rgba::from_hex(0x1565C0), t),
                (true, false) => lerp_rgba(Rgba::from_hex(0xFFE066), Rgba::from_hex(0xE5A100), t),
                (false, true) => lerp_rgba(Rgba::from_hex(0xF6C844), Rgba::from_hex(0xC98208), t),
                (true, true) => lerp_rgba(Rgba::from_hex(0x2B84E8), Rgba::from_hex(0x0D47A1), t),
            }
        },
    );
    // Gloss highlight across upper half of shield
    c.fill_sdf(
        |u, v| {
            let s = sd_shield(u, v, 0.46, 0.48, 0.28, 0.34);
            s.max(v - 0.44)
        },
        |_, _| Rgba::new(255, 255, 255, 42),
    );
    // Crisp white checkmark across shield
    c.stroke_segment(0.32, 0.49, 0.42, 0.60, 0.045, Rgba::from_hex(0xFFFFFF));
    c.stroke_segment(0.42, 0.60, 0.61, 0.36, 0.045, Rgba::from_hex(0xFFFFFF));
}

/// XP Security Center: classic 4-color Windows Security shield (red, green, blue, yellow) + check.
fn draw_xp_security_center(c: &mut IconCanvas<'_>) {
    c.fill_sdf(
        |u, v| sd_shield(u, v, 0.52, 0.52, 0.35, 0.42),
        |_, _| Rgba::new(15, 25, 50, 50),
    );
    c.fill_sdf(
        |u, v| sd_shield(u, v, 0.50, 0.49, 0.35, 0.42),
        |_, v| lerp_rgba(Rgba::from_hex(0xE2E8F0), Rgba::from_hex(0x52606D), v),
    );
    c.fill_sdf(
        |u, v| sd_shield(u, v, 0.50, 0.49, 0.30, 0.36),
        |u, v| {
            let t = ((v - 0.13) / 0.72).clamp(0.0, 1.0);
            match (u >= 0.50, v >= 0.47) {
                (false, false) => lerp_rgba(Rgba::from_hex(0xEF5350), Rgba::from_hex(0xB71C1C), t),
                (true, false) => lerp_rgba(Rgba::from_hex(0x66BB6A), Rgba::from_hex(0x2E7D32), t),
                (false, true) => lerp_rgba(Rgba::from_hex(0x42A5F5), Rgba::from_hex(0x1565C0), t),
                (true, true) => lerp_rgba(Rgba::from_hex(0xFFCA28), Rgba::from_hex(0xD98200), t),
            }
        },
    );
    c.stroke_segment(0.36, 0.50, 0.46, 0.61, 0.042, Rgba::from_hex(0xFFFFFF));
    c.stroke_segment(0.46, 0.61, 0.65, 0.37, 0.042, Rgba::from_hex(0xFFFFFF));
}

/// XP Performance and Maintenance: performance meter monitor + metallic gear.
fn draw_performance_and_maintenance(c: &mut IconCanvas<'_>) {
    // Monitor body
    c.fill_rounded_rect(
        0.44,
        0.40,
        0.34,
        0.26,
        0.06,
        Rgba::from_hex(0x607080),
        Rgba::from_hex(0x2D3748),
    );
    // Dark green oscilloscope screen
    c.fill_rounded_rect(
        0.44,
        0.39,
        0.28,
        0.19,
        0.03,
        Rgba::from_hex(0x0D3B26),
        Rgba::from_hex(0x072316),
    );
    // Performance graph polyline
    let line_col = Rgba::from_hex(0x4ADE80);
    c.stroke_segment(0.20, 0.48, 0.30, 0.44, 0.022, line_col);
    c.stroke_segment(0.30, 0.44, 0.38, 0.32, 0.022, line_col);
    c.stroke_segment(0.38, 0.32, 0.47, 0.45, 0.022, line_col);
    c.stroke_segment(0.47, 0.45, 0.56, 0.28, 0.022, line_col);
    c.stroke_segment(0.56, 0.28, 0.68, 0.36, 0.022, line_col);
    // Monitor stand
    c.fill_rounded_rect(
        0.44,
        0.72,
        0.09,
        0.07,
        0.02,
        Rgba::from_hex(0x94A3B8),
        Rgba::from_hex(0x475569),
    );
    c.fill_rounded_rect(
        0.44,
        0.80,
        0.22,
        0.04,
        0.02,
        Rgba::from_hex(0xCBD5E1),
        Rgba::from_hex(0x64748B),
    );
    // Metallic gear badge at lower-right
    draw_gear(
        c,
        0.73,
        0.71,
        0.22,
        Rgba::from_hex(0xF6C844),
        Rgba::from_hex(0xC07B10),
    );
}

/// 2. Network and Internet: blue globe + network monitor + cable.
fn draw_network_and_internet(c: &mut IconCanvas<'_>) {
    // Blue Earth globe in upper-left
    draw_globe(c, 0.38, 0.38, 0.30);

    // Network cable bus under monitor
    c.stroke_segment(0.18, 0.86, 0.84, 0.86, 0.028, Rgba::from_hex(0x1E6FD9));
    c.stroke_segment(0.64, 0.76, 0.64, 0.86, 0.028, Rgba::from_hex(0x1E6FD9));
    c.fill_circle(0.64, 0.86, 0.048, Rgba::from_hex(0x0D47A1));

    // Monitor in lower-right
    c.fill_rounded_rect(
        0.64,
        0.58,
        0.24,
        0.19,
        0.04,
        Rgba::from_hex(0x4A5568),
        Rgba::from_hex(0x1A202C),
    );
    c.fill_rounded_rect(
        0.64,
        0.57,
        0.19,
        0.13,
        0.02,
        Rgba::from_hex(0x80D8FF),
        Rgba::from_hex(0x1976D2),
    );
    // Monitor stand
    c.fill_rounded_rect(
        0.64,
        0.79,
        0.11,
        0.03,
        0.015,
        Rgba::from_hex(0xCBD5E1),
        Rgba::from_hex(0x64748B),
    );
}

/// 3. Hardware and Sound: printer + speaker with sound waves.
fn draw_hardware_and_sound(c: &mut IconCanvas<'_>) {
    // Upper-left compact printer
    // Top paper sheet
    c.fill_rounded_rect(
        0.38,
        0.22,
        0.17,
        0.14,
        0.02,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xE2E8F0),
    );
    c.stroke_rounded_rect(
        0.38,
        0.22,
        0.17,
        0.14,
        0.02,
        0.012,
        Rgba::from_hex(0x94A3B8),
    );
    // Printer body
    c.fill_rounded_rect(
        0.38,
        0.44,
        0.28,
        0.16,
        0.05,
        Rgba::from_hex(0xDDE5EE),
        Rgba::from_hex(0x8A99AA),
    );
    c.stroke_rounded_rect(
        0.38,
        0.44,
        0.28,
        0.16,
        0.05,
        0.014,
        Rgba::from_hex(0x4A5568),
    );
    // Paper output tray + green LED
    c.fill_rounded_rect(
        0.38,
        0.54,
        0.19,
        0.05,
        0.015,
        Rgba::from_hex(0x334155),
        Rgba::from_hex(0x1E293B),
    );
    c.fill_circle(0.58, 0.39, 0.03, Rgba::from_hex(0x22C55E));

    // Lower-right speaker + sound waves
    // Speaker box
    c.fill_rounded_rect(
        0.52,
        0.72,
        0.07,
        0.09,
        0.02,
        Rgba::from_hex(0x64748B),
        Rgba::from_hex(0x334155),
    );
    // Speaker cone
    c.fill_triangle(
        0.55,
        0.64,
        0.55,
        0.80,
        0.70,
        0.87,
        Rgba::from_hex(0x3B4958),
    );
    c.fill_triangle(
        0.55,
        0.64,
        0.70,
        0.57,
        0.70,
        0.87,
        Rgba::from_hex(0x4E5F72),
    );
    // Sound wave arcs
    c.stroke_arc(
        0.71,
        0.72,
        0.10,
        0.022,
        -0.75,
        0.75,
        Rgba::from_hex(0x1976D2),
    );
    c.stroke_arc(
        0.71,
        0.72,
        0.18,
        0.022,
        -0.80,
        0.80,
        Rgba::from_hex(0x42A5F5),
    );
}

/// XP Printers and Other Hardware: full-size printer with output page + mouse.
fn draw_printers_and_hardware(c: &mut IconCanvas<'_>) {
    // Top paper feed
    c.fill_rounded_rect(
        0.46,
        0.22,
        0.21,
        0.15,
        0.02,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xE2E8F0),
    );
    c.stroke_rounded_rect(
        0.46,
        0.22,
        0.21,
        0.15,
        0.02,
        0.015,
        Rgba::from_hex(0x94A3B8),
    );
    // Printer body
    c.fill_rounded_rect(
        0.46,
        0.47,
        0.35,
        0.18,
        0.05,
        Rgba::from_hex(0xE2E8F0),
        Rgba::from_hex(0x8E9DAC),
    );
    c.stroke_rounded_rect(
        0.46,
        0.47,
        0.35,
        0.18,
        0.05,
        0.015,
        Rgba::from_hex(0x475569),
    );
    // Front slot + printed sheet
    c.fill_rounded_rect(
        0.46,
        0.57,
        0.24,
        0.05,
        0.015,
        Rgba::from_hex(0x334155),
        Rgba::from_hex(0x1E293B),
    );
    c.fill_rounded_rect(
        0.46,
        0.71,
        0.19,
        0.12,
        0.015,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xCBD5E1),
    );
    c.stroke_rounded_rect(
        0.46,
        0.71,
        0.19,
        0.12,
        0.015,
        0.012,
        Rgba::from_hex(0x94A3B8),
    );
    // Text lines on printed sheet
    c.stroke_segment(0.34, 0.68, 0.56, 0.68, 0.014, Rgba::from_hex(0x64748B));
    c.stroke_segment(0.34, 0.74, 0.52, 0.74, 0.014, Rgba::from_hex(0x64748B));
    // Green power LED
    c.fill_circle(0.71, 0.41, 0.032, Rgba::from_hex(0x22C55E));
}

/// XP Sounds, Speech, and Audio Devices: bold speaker + cyan/blue sound waves.
fn draw_sounds_and_audio(c: &mut IconCanvas<'_>) {
    // Speaker back block
    c.fill_rounded_rect(
        0.24,
        0.50,
        0.11,
        0.14,
        0.03,
        Rgba::from_hex(0x64748B),
        Rgba::from_hex(0x334155),
    );
    // Speaker horn
    c.fill_triangle(
        0.28,
        0.37,
        0.28,
        0.63,
        0.54,
        0.78,
        Rgba::from_hex(0x2D3748),
    );
    c.fill_triangle(
        0.28,
        0.37,
        0.54,
        0.22,
        0.54,
        0.78,
        Rgba::from_hex(0x4A5568),
    );
    // Highlight stripe on horn
    c.stroke_segment(0.32, 0.40, 0.50, 0.28, 0.018, Rgba::from_hex(0xCBD5E1));
    // Three crisp blue sound wave arcs
    c.stroke_arc(
        0.56,
        0.50,
        0.12,
        0.026,
        -0.72,
        0.72,
        Rgba::from_hex(0x1565C0),
    );
    c.stroke_arc(
        0.56,
        0.50,
        0.22,
        0.026,
        -0.78,
        0.78,
        Rgba::from_hex(0x1E88E5),
    );
    c.stroke_arc(
        0.56,
        0.50,
        0.32,
        0.024,
        -0.82,
        0.82,
        Rgba::from_hex(0x64B5F6),
    );
}

/// 4. Programs: silver/blue optical disc + software installer box.
fn draw_programs(c: &mut IconCanvas<'_>) {
    // Optical disc in upper-left
    let dcx = 0.39;
    let dcy = 0.40;
    let dr = 0.30;
    c.fill_circle(dcx + 0.02, dcy + 0.03, dr, Rgba::new(20, 35, 65, 45));
    c.fill_sdf(
        |u, v| {
            let outer = sd_circle(u, v, dcx, dcy, dr);
            let inner = -sd_circle(u, v, dcx, dcy, dr * 0.26);
            outer.max(inner)
        },
        |u, v| {
            let dx = u - dcx;
            let dy = v - dcy;
            let ang = dy.atan2(dx);
            let sheen = (ang * 2.0 + 0.8).sin() * 0.5 + 0.5;
            lerp_rgba(Rgba::from_hex(0xDCE6F2), Rgba::from_hex(0x6EC6FF), sheen * 0.72)
        },
    );
    c.stroke_circle(dcx, dcy, dr, 0.014, Rgba::from_hex(0x64748B));
    c.stroke_circle(dcx, dcy, dr * 0.36, 0.012, Rgba::from_hex(0x94A3B8));

    // Software installer box in lower-right
    c.fill_rounded_rect(
        0.64,
        0.66,
        0.23,
        0.21,
        0.03,
        Rgba::from_hex(0xECC37A),
        Rgba::from_hex(0xC28A38),
    );
    // Box top flap highlight
    c.fill_rounded_rect(
        0.64,
        0.50,
        0.23,
        0.06,
        0.02,
        Rgba::from_hex(0xF8DFB0),
        Rgba::from_hex(0xE0B060),
    );
    c.stroke_rounded_rect(
        0.64,
        0.66,
        0.23,
        0.21,
        0.03,
        0.014,
        Rgba::from_hex(0x8C5E1A),
    );
    // Blue software badge on front of box
    c.fill_rounded_rect(
        0.64,
        0.69,
        0.14,
        0.08,
        0.02,
        Rgba::from_hex(0x2196F3),
        Rgba::from_hex(0x1565C0),
    );
}

/// 5. User Accounts: dual user silhouette badges (green back + blue front).
fn draw_user_accounts(c: &mut IconCanvas<'_>) {
    // Back-right user (green/teal)
    let bx = 0.65;
    c.fill_sdf(
        |u, v| sd_ellipse(u, v, bx, 0.77, 0.24, 0.20).max(v - 0.86),
        |_, v| {
            let t = ((v - 0.57) / 0.29).clamp(0.0, 1.0);
            lerp_rgba(Rgba::from_hex(0x48BB78), Rgba::from_hex(0x226E47), t)
        },
    );
    c.fill_circle_vgrad(
        bx,
        0.37,
        0.15,
        Rgba::from_hex(0x68D391),
        Rgba::from_hex(0x276749),
    );

    // Subtle white halo separating front user
    let fx = 0.37;
    c.fill_sdf(
        |u, v| sd_ellipse(u, v, fx, 0.81, 0.30, 0.24).max(v - 0.90),
        |_, _| Rgba::new(255, 255, 255, 220),
    );
    c.fill_circle(fx, 0.37, 0.195, Rgba::new(255, 255, 255, 220));

    // Front-left user (Windows blue)
    c.fill_sdf(
        |u, v| sd_ellipse(u, v, fx, 0.82, 0.27, 0.22).max(v - 0.89),
        |_, v| {
            let t = ((v - 0.60) / 0.29).clamp(0.0, 1.0);
            lerp_rgba(Rgba::from_hex(0x42A5F5), Rgba::from_hex(0x1565C0), t)
        },
    );
    c.fill_circle_vgrad(
        fx,
        0.37,
        0.165,
        Rgba::from_hex(0x64B5F6),
        Rgba::from_hex(0x1565C0),
    );
}

/// 6. Appearance and Personalization: monitor display + paintbrush/palette.
fn draw_appearance_and_personalization(c: &mut IconCanvas<'_>) {
    // Monitor bezel
    c.fill_rounded_rect(
        0.44,
        0.41,
        0.35,
        0.27,
        0.05,
        Rgba::from_hex(0x4A5568),
        Rgba::from_hex(0x1E293B),
    );
    // Wallpaper screen gradient
    c.fill_rounded_rect(
        0.44,
        0.40,
        0.29,
        0.20,
        0.02,
        Rgba::from_hex(0x4FC3F7),
        Rgba::from_hex(0x1565C0),
    );
    // Mini taskbar strip at bottom of screen
    c.fill_rounded_rect(
        0.44,
        0.57,
        0.29,
        0.03,
        0.005,
        Rgba::from_hex(0x1E3A8A),
        Rgba::from_hex(0x1E3A8A),
    );
    // Mini window preview inside screen
    c.fill_rounded_rect(
        0.41,
        0.38,
        0.15,
        0.10,
        0.015,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xE2E8F0),
    );
    c.fill_rounded_rect(
        0.41,
        0.30,
        0.15,
        0.025,
        0.01,
        Rgba::from_hex(0x2563EB),
        Rgba::from_hex(0x1D4ED8),
    );
    // Monitor stand & base
    c.fill_rounded_rect(
        0.44,
        0.73,
        0.08,
        0.07,
        0.02,
        Rgba::from_hex(0x94A3B8),
        Rgba::from_hex(0x475569),
    );
    c.fill_rounded_rect(
        0.44,
        0.81,
        0.21,
        0.04,
        0.02,
        Rgba::from_hex(0xCBD5E1),
        Rgba::from_hex(0x64748B),
    );

    // Paintbrush + color dots at lower-right
    // Wooden handle
    c.stroke_segment(0.86, 0.34, 0.67, 0.62, 0.036, Rgba::from_hex(0xC47B35));
    // Silver ferrule
    c.stroke_segment(0.68, 0.61, 0.62, 0.70, 0.042, Rgba::from_hex(0xCBD5E1));
    // Paint-dipped bristles
    c.fill_circle(0.58, 0.76, 0.065, Rgba::from_hex(0xE91E63));
    c.fill_circle(0.54, 0.81, 0.045, Rgba::from_hex(0xF06292));
    // Color palette swatches at bottom-right
    c.fill_circle(0.75, 0.81, 0.055, Rgba::from_hex(0xFACC15));
    c.fill_circle(0.86, 0.76, 0.055, Rgba::from_hex(0x22C55E));
}

/// 7. Clock and Region: blue globe + white/blue analog clock face.
fn draw_clock_and_region(c: &mut IconCanvas<'_>) {
    draw_globe(c, 0.37, 0.42, 0.30);
    draw_analog_clock(c, 0.64, 0.62, 0.29);
}

/// 8. Ease of Access: blue circular accessibility wheel / universal symbol.
fn draw_ease_of_access(c: &mut IconCanvas<'_>) {
    // Drop shadow
    c.fill_circle(0.52, 0.53, 0.42, Rgba::new(15, 35, 80, 50));
    // Outer blue circular badge
    c.fill_circle_vgrad(
        0.50,
        0.50,
        0.42,
        Rgba::from_hex(0x2196F3),
        Rgba::from_hex(0x0D47A1),
    );
    // Crisp white inner ring
    c.stroke_circle(0.50, 0.50, 0.36, 0.025, Rgba::from_hex(0xFFFFFF));
    // Universal accessibility figure in crisp white
    let white = Rgba::from_hex(0xFFFFFF);
    // Head
    c.fill_circle(0.50, 0.29, 0.068, white);
    // Outstretched arms
    c.stroke_segment(0.28, 0.43, 0.72, 0.43, 0.036, white);
    // Torso
    c.stroke_segment(0.50, 0.40, 0.50, 0.58, 0.042, white);
    // Angled legs
    c.stroke_segment(0.50, 0.57, 0.37, 0.76, 0.036, white);
    c.stroke_segment(0.50, 0.57, 0.63, 0.76, 0.036, white);
}

/// System / Device Manager applet: desktop monitor + blue Windows screen + silver stand.
fn draw_system_monitor(c: &mut IconCanvas<'_>) {
    c.fill_rounded_rect(
        0.50,
        0.42,
        0.38,
        0.29,
        0.05,
        Rgba::from_hex(0x52606D),
        Rgba::from_hex(0x1F2933),
    );
    c.fill_rounded_rect(
        0.50,
        0.41,
        0.31,
        0.22,
        0.02,
        Rgba::from_hex(0x63B3ED),
        Rgba::from_hex(0x1E4E8C),
    );
    // Subtle Windows four-pane emblem inside screen
    c.fill_rounded_rect(0.42, 0.35, 0.06, 0.05, 0.01, Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xE2E8F0));
    c.fill_rounded_rect(0.58, 0.35, 0.06, 0.05, 0.01, Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xE2E8F0));
    c.fill_rounded_rect(0.42, 0.47, 0.06, 0.05, 0.01, Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xE2E8F0));
    c.fill_rounded_rect(0.58, 0.47, 0.06, 0.05, 0.01, Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xE2E8F0));
    // Stand
    c.fill_rounded_rect(0.50, 0.76, 0.09, 0.07, 0.02, Rgba::from_hex(0x94A3B8), Rgba::from_hex(0x475569));
    c.fill_rounded_rect(0.50, 0.84, 0.24, 0.04, 0.02, Rgba::from_hex(0xCBD5E1), Rgba::from_hex(0x64748B));
}

/// Windows Firewall: brick wall + blue globe.
fn draw_firewall(c: &mut IconCanvas<'_>) {
    draw_globe(c, 0.38, 0.38, 0.28);
    // Brick wall in lower-right
    c.fill_rounded_rect(
        0.60,
        0.67,
        0.28,
        0.20,
        0.02,
        Rgba::from_hex(0xE05A47),
        Rgba::from_hex(0xA83224),
    );
    let mortar = Rgba::from_hex(0xF1F5F9);
    c.stroke_segment(0.32, 0.60, 0.88, 0.60, 0.014, mortar);
    c.stroke_segment(0.32, 0.73, 0.88, 0.73, 0.014, mortar);
    c.stroke_segment(0.52, 0.47, 0.52, 0.60, 0.014, mortar);
    c.stroke_segment(0.72, 0.47, 0.72, 0.60, 0.014, mortar);
    c.stroke_segment(0.60, 0.60, 0.60, 0.73, 0.014, mortar);
    c.stroke_segment(0.46, 0.73, 0.46, 0.87, 0.014, mortar);
    c.stroke_segment(0.72, 0.73, 0.72, 0.87, 0.014, mortar);
}

/// Windows Update: blue circular badge with curved refresh arrows.
fn draw_windows_update(c: &mut IconCanvas<'_>) {
    c.fill_circle_vgrad(
        0.50,
        0.50,
        0.40,
        Rgba::from_hex(0x38BDF8),
        Rgba::from_hex(0x0369A1),
    );
    let white = Rgba::from_hex(0xFFFFFF);
    c.stroke_arc(0.50, 0.50, 0.23, 0.038, -2.5, -0.35, white);
    c.stroke_arc(0.50, 0.50, 0.23, 0.038, 0.65, 2.8, white);
    c.fill_triangle(0.74, 0.36, 0.60, 0.34, 0.71, 0.49, white);
    c.fill_triangle(0.26, 0.64, 0.40, 0.66, 0.29, 0.51, white);
}

/// Power Options: battery + golden lightning bolt.
fn draw_power_options(c: &mut IconCanvas<'_>) {
    // Battery terminal cap
    c.fill_rounded_rect(0.46, 0.16, 0.10, 0.04, 0.015, Rgba::from_hex(0xCBD5E1), Rgba::from_hex(0x64748B));
    // Battery body
    c.fill_rounded_rect(0.46, 0.53, 0.22, 0.34, 0.04, Rgba::from_hex(0xE2E8F0), Rgba::from_hex(0x94A3B8));
    // Green charge level
    c.fill_rounded_rect(0.46, 0.64, 0.17, 0.19, 0.02, Rgba::from_hex(0x4ADE80), Rgba::from_hex(0x16A34A));
    c.stroke_rounded_rect(0.46, 0.53, 0.22, 0.34, 0.04, 0.015, Rgba::from_hex(0x334155));
    // Lightning bolt
    let bolt = Rgba::from_hex(0xFACC15);
    c.fill_triangle(0.70, 0.28, 0.54, 0.56, 0.68, 0.56, bolt);
    c.fill_triangle(0.60, 0.52, 0.76, 0.52, 0.58, 0.84, bolt);
}

/// Keyboard applet: crisp silver/slate keyboard with key rows.
fn draw_keyboard(c: &mut IconCanvas<'_>) {
    c.fill_rounded_rect(
        0.50,
        0.54,
        0.41,
        0.24,
        0.05,
        Rgba::from_hex(0xE2E8F0),
        Rgba::from_hex(0x94A3B8),
    );
    c.stroke_rounded_rect(0.50, 0.54, 0.41, 0.24, 0.05, 0.016, Rgba::from_hex(0x475569));
    let key_top = Rgba::from_hex(0xFFFFFF);
    let key_bot = Rgba::from_hex(0xCBD5E1);
    for row in 0..3 {
        let ky = 0.40 + (row as f32) * 0.11;
        for col in 0..5 {
            let kx = 0.22 + (col as f32) * 0.14;
            c.fill_rounded_rect(kx, ky, 0.045, 0.032, 0.01, key_top, key_bot);
        }
    }
    // Space bar
    c.fill_rounded_rect(0.50, 0.70, 0.22, 0.032, 0.01, key_top, key_bot);
}

/// Mouse applet: sculpted mouse silhouette with scroll wheel and cord.
fn draw_mouse(c: &mut IconCanvas<'_>) {
    c.stroke_arc(0.58, 0.20, 0.12, 0.02, 2.2, 3.6, Rgba::from_hex(0x475569));
    c.fill_sdf(
        |u, v| sd_ellipse(u, v, 0.50, 0.56, 0.24, 0.34),
        |_, v| lerp_rgba(Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xB8C4D4), ((v - 0.22) / 0.68).clamp(0.0, 1.0)),
    );
    c.fill_sdf(
        |u, v| sd_ellipse(u, v, 0.50, 0.56, 0.24, 0.34).abs() - 0.016,
        |_, _| Rgba::from_hex(0x475569),
    );
    // Button divider + scroll wheel
    c.stroke_segment(0.28, 0.48, 0.72, 0.48, 0.012, Rgba::from_hex(0x64748B));
    c.stroke_segment(0.50, 0.24, 0.50, 0.48, 0.012, Rgba::from_hex(0x64748B));
    c.fill_rounded_rect(0.50, 0.37, 0.032, 0.065, 0.02, Rgba::from_hex(0x3B82F6), Rgba::from_hex(0x1D4ED8));
}

/// Fonts applet: document page with crisp blue "A".
fn draw_fonts(c: &mut IconCanvas<'_>) {
    c.fill_rounded_rect(0.50, 0.50, 0.32, 0.38, 0.03, Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xE2E8F0));
    c.stroke_rounded_rect(0.50, 0.50, 0.32, 0.38, 0.03, 0.016, Rgba::from_hex(0x64748B));
    let blue = Rgba::from_hex(0x1D4ED8);
    c.stroke_segment(0.50, 0.24, 0.30, 0.74, 0.042, blue);
    c.stroke_segment(0.50, 0.24, 0.70, 0.74, 0.042, blue);
    c.stroke_segment(0.37, 0.58, 0.63, 0.58, 0.036, blue);
}

/// Folder Options: golden Windows folder + subtle blue badge.
fn draw_folder_options(c: &mut IconCanvas<'_>) {
    // Folder back tab
    c.fill_rounded_rect(0.32, 0.29, 0.18, 0.08, 0.03, Rgba::from_hex(0xF6C844), Rgba::from_hex(0xD99B16));
    // Folder body
    c.fill_rounded_rect(0.50, 0.56, 0.38, 0.26, 0.04, Rgba::from_hex(0xFDE047), Rgba::from_hex(0xD99316));
    c.stroke_rounded_rect(0.50, 0.56, 0.38, 0.26, 0.04, 0.015, Rgba::from_hex(0x9A6700));
    // Mini checkmark badge
    c.fill_circle(0.73, 0.72, 0.14, Rgba::from_hex(0x2563EB));
    c.stroke_segment(0.67, 0.72, 0.71, 0.77, 0.022, Rgba::from_hex(0xFFFFFF));
    c.stroke_segment(0.71, 0.77, 0.80, 0.66, 0.022, Rgba::from_hex(0xFFFFFF));
}

/// Taskbar and Start Menu: desktop frame with blue taskbar and green Start button.
fn draw_taskbar(c: &mut IconCanvas<'_>) {
    c.fill_rounded_rect(0.50, 0.48, 0.40, 0.32, 0.04, Rgba::from_hex(0x93C5FD), Rgba::from_hex(0x3B82F6));
    c.stroke_rounded_rect(0.50, 0.48, 0.40, 0.32, 0.04, 0.016, Rgba::from_hex(0x1E3A8A));
    // Taskbar strip
    c.fill_rounded_rect(0.50, 0.72, 0.39, 0.08, 0.02, Rgba::from_hex(0x1D4ED8), Rgba::from_hex(0x1E3A8A));
    // Start button
    c.fill_rounded_rect(0.22, 0.72, 0.11, 0.075, 0.025, Rgba::from_hex(0x4ADE80), Rgba::from_hex(0x16A34A));
}

/// Administrative Tools / Services: interlocking steel and gold gears.
fn draw_admin_gears(c: &mut IconCanvas<'_>) {
    draw_gear(
        c,
        0.38,
        0.42,
        0.27,
        Rgba::from_hex(0xCBD5E1),
        Rgba::from_hex(0x64748B),
    );
    draw_gear(
        c,
        0.67,
        0.65,
        0.22,
        Rgba::from_hex(0xF6C844),
        Rgba::from_hex(0xC07B10),
    );
}

/// Game Controllers / Joystick: classic gamepad silhouette.
fn draw_gamepad(c: &mut IconCanvas<'_>) {
    c.fill_rounded_rect(0.50, 0.50, 0.36, 0.20, 0.12, Rgba::from_hex(0x64748B), Rgba::from_hex(0x334155));
    // D-pad
    c.stroke_segment(0.28, 0.50, 0.42, 0.50, 0.032, Rgba::from_hex(0xE2E8F0));
    c.stroke_segment(0.35, 0.43, 0.35, 0.57, 0.032, Rgba::from_hex(0xE2E8F0));
    // Action buttons
    c.fill_circle(0.65, 0.45, 0.045, Rgba::from_hex(0xEF4444));
    c.fill_circle(0.73, 0.53, 0.045, Rgba::from_hex(0x22C55E));
}

/// Phone and Modem: classic external modem box with status LEDs.
fn draw_modem(c: &mut IconCanvas<'_>) {
    c.fill_rounded_rect(0.50, 0.56, 0.40, 0.16, 0.04, Rgba::from_hex(0xE2E8F0), Rgba::from_hex(0x94A3B8));
    c.stroke_rounded_rect(0.50, 0.56, 0.40, 0.16, 0.04, 0.015, Rgba::from_hex(0x475569));
    c.fill_circle(0.26, 0.56, 0.036, Rgba::from_hex(0x22C55E));
    c.fill_circle(0.38, 0.56, 0.036, Rgba::from_hex(0x22C55E));
    c.fill_circle(0.50, 0.56, 0.036, Rgba::from_hex(0xFACC15));
    // Antenna
    c.stroke_segment(0.76, 0.40, 0.76, 0.22, 0.022, Rgba::from_hex(0x475569));
    c.fill_circle(0.76, 0.20, 0.036, Rgba::from_hex(0x3B82F6));
}
