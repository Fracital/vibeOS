//! Cross-era Program Manager (`progman.exe`) behavioral parity, MDI dragging,
//! caption metric, and uniform minimized group icon test suite across all 6 eras:
//! Win 3.0, Win 3.1/3.11, Win NT 3.1, Win NT 3.51, Win 95/NT 4.0, and Win 2000/XP.

#![forbid(unsafe_code)]

use super::{nt31, nt351, win2k_xp, win30, win31, win95_nt4};

#[test]
fn all_six_progman_eras_have_18px_caption_and_multiple_groups() {
    // 1. Windows 3.0
    let p30 = win30::ProgmanWin30::new(win30::ProgmanWin30Rect::new(0, 0, 640, 440));
    assert_eq!(p30.metrics().caption_interior_height, 18);
    assert!(p30.groups().count() >= 5, "win30 must have >= 5 MDI groups");

    // 2. Windows 3.1 / 3.11
    let p31 = win31::ProgmanWin31State::new(win31::ProgmanWin31Rect::new(0, 0, 640, 440));
    assert_eq!(win31::PROGMAN_WIN31_CAPTION_INTERIOR_PX, 18);
    assert!(p31.groups().count() >= 5, "win31 must have >= 5 MDI groups");

    // 3. Windows NT 3.1
    let pnt31 = nt31::ProgmanNt31Shell::new(nt31::ProgmanNt31Rect::new(0, 0, 640, 440));
    assert_eq!(pnt31.metrics().caption_height, 18);
    assert!(pnt31.groups().len() >= 5, "nt31 must have >= 5 MDI groups");
    assert!(!pnt31.common_groups().is_empty(), "nt31 must have Common groups");
    assert!(!pnt31.personal_groups().is_empty(), "nt31 must have Personal groups");

    // 4. Windows NT 3.51
    let pnt351 = nt351::ProgmanNt351State::new(nt351::ProgmanNt351Rect::new(0, 0, 640, 440));
    assert_eq!(pnt351.metrics().caption_height, 18);
    assert!(pnt351.groups().len() >= 6, "nt351 must have >= 6 MDI groups");
    assert!(!pnt351.common_groups().is_empty(), "nt351 must have Common groups");
    assert!(!pnt351.personal_groups().is_empty(), "nt351 must have Personal groups");

    // 5. Windows 95 / NT 4.0
    let p95 = win95_nt4::Win95Nt4Progman::new(win95_nt4::Progman95Rect::new(0, 0, 640, 440));
    assert_eq!(p95.frame_metrics().caption_height, 18);
    assert_eq!(p95.frame_metrics().button_width, 16);
    assert_eq!(p95.frame_metrics().button_height, 14);
    assert!(p95.groups_by_z_order().len() >= 5, "win95_nt4 must have >= 5 MDI groups");

    // 6. Windows 2000 / XP
    let p2k = win2k_xp::ProgmanWin2kXp::new(
        win2k_xp::ProgmanWin2kXpTheme::Win2000Classic,
        win2k_xp::MdiRect::new(0, 0, 640, 440),
    );
    assert_eq!(p2k.metrics().caption_height, 18);
    assert!(p2k.groups.len() >= 5, "win2k_xp must have >= 5 MDI groups");
}

#[test]
fn all_six_progman_eras_support_multi_group_mdi_dragging_and_z_order() {
    // 1. Win 3.0
    {
        let mut pm = win30::ProgmanWin30::new(win30::ProgmanWin30Rect::new(0, 0, 640, 440));
        let ids: Vec<u32> = pm.groups().map(|g| g.group_id).collect();
        let before = pm.group(ids[0]).unwrap().rect;
        let moved = pm.drag_group_titlebar(ids[0], 60, 40).expect("win30 drag");
        assert!(moved.x != before.x || moved.y != before.y);
        assert!(pm.focus_group(ids[1]));
    }

    // 2. Win 3.1
    {
        let mut pm = win31::ProgmanWin31State::new(win31::ProgmanWin31Rect::new(0, 0, 640, 440));
        let ids: Vec<u32> = pm.groups().map(|g| g.id).collect();
        let r = pm.group(ids[0]).unwrap().rect;
        let drag_start_x = r.x + 30;
        let drag_start_y = r.y + 8;
        assert!(pm.begin_group_drag(drag_start_x, drag_start_y).is_some());
        let moved = pm.update_group_drag(drag_start_x + 50, drag_start_y + 35).expect("win31 drag");
        pm.end_group_drag();
        assert!(moved.x > r.x && moved.y > r.y);
        assert!(pm.restore_group(ids[1]).is_some());
        assert!(pm.focus_group(ids[1]));
    }

    // 3. NT 3.1
    {
        let mut pm = nt31::ProgmanNt31Shell::new(nt31::ProgmanNt31Rect::new(0, 0, 640, 440));
        let id0 = pm.groups()[0].group_id;
        let id1 = pm.groups()[1].group_id;
        let before = pm.group(id0).unwrap().rect;
        assert!(pm.begin_group_drag(id0, before.x + 20, before.y + 8));
        let moved = pm.update_group_drag(before.x + 80, before.y + 48).expect("nt31 drag");
        pm.end_group_drag(true);
        assert!(moved.x > before.x && moved.y > before.y);
        assert!(pm.focus_group(id1));
    }

    // 4. NT 3.51
    {
        let mut pm = nt351::ProgmanNt351State::new(nt351::ProgmanNt351Rect::new(0, 0, 640, 440));
        let id0 = pm.groups()[0].id;
        let id1 = pm.groups()[1].id;
        let before = pm.group(id0).unwrap().rect;
        assert!(pm.drag_group_to(id0, before.x + 55, before.y + 35).is_some());
        let after = pm.group(id0).unwrap().rect;
        assert!(after.x > before.x && after.y > before.y);
        assert!(pm.focus_group(id1));
    }

    // 5. Win95 / NT 4.0
    {
        let mut pm = win95_nt4::Win95Nt4Progman::new(win95_nt4::Progman95Rect::new(0, 0, 640, 440));
        let ids: Vec<u32> = pm.groups_by_z_order().iter().map(|g| g.id).collect();
        let before = pm.group(ids[0]).unwrap().rect;
        assert!(pm.begin_group_drag(ids[0], before.x + 20, before.y + 8));
        let moved = pm.update_group_drag(before.x + 70, before.y + 42).expect("win95 drag");
        pm.end_group_drag();
        assert!(moved.x > before.x && moved.y > before.y);
        assert!(pm.focus_group(ids[1]));
    }

    // 6. Win2000 / XP
    {
        let mut pm = win2k_xp::ProgmanWin2kXp::new(
            win2k_xp::ProgmanWin2kXpTheme::WinXpLunaBlue,
            win2k_xp::MdiRect::new(0, 0, 640, 440),
        );
        let id0 = pm.groups[0].id;
        let id1 = pm.groups[1].id;
        let before = pm.group(id0).unwrap().rect;
        assert!(pm.begin_group_drag(id0, before.x + 20, before.y + 8));
        assert!(pm.update_group_drag(before.x + 65, before.y + 35));
        let after = pm.group(id0).unwrap().rect;
        assert!(after.x > before.x && after.y > before.y);
        assert!(pm.focus_group(id1));
    }
}

#[test]
fn all_six_progman_eras_support_minimize_restore_cascade_and_tile() {
    // 1. Win 3.0
    {
        let mut pm = win30::ProgmanWin30::new(win30::ProgmanWin30Rect::new(0, 0, 640, 440));
        let ids: Vec<u32> = pm.groups().map(|g| g.group_id).collect();
        assert!(pm.minimize_group(ids[0]).is_some());
        assert!(pm.restore_group(ids[0]).is_some());
        assert!(!pm.window_cascade().is_empty());
        assert!(!pm.window_tile().is_empty());
    }

    // 2. Win 3.1
    {
        let mut pm = win31::ProgmanWin31State::new(win31::ProgmanWin31Rect::new(0, 0, 640, 440));
        let ids: Vec<u32> = pm.groups().map(|g| g.id).collect();
        assert!(pm.restore_group(ids[1]).is_some());
        assert!(pm.minimize_group(ids[0]));
        assert!(pm.restore_group(ids[0]).is_some());
        assert!(pm.cascade_groups() >= 2);
        assert!(pm.tile_groups() >= 2);
    }

    // 3. NT 3.1
    {
        let mut pm = nt31::ProgmanNt31Shell::new(nt31::ProgmanNt31Rect::new(0, 0, 640, 440));
        let id0 = pm.groups()[0].group_id;
        let id1 = pm.groups()[1].group_id;
        assert!(pm.restore_group(id1));
        assert!(pm.minimize_group(id0));
        assert!(pm.restore_group(id0));
        assert!(pm.cascade_groups() >= 2);
        assert!(pm.tile_groups() >= 2);
    }

    // 4. NT 3.51
    {
        let mut pm = nt351::ProgmanNt351State::new(nt351::ProgmanNt351Rect::new(0, 0, 640, 440));
        let id0 = pm.groups()[0].id;
        let id1 = pm.groups()[1].id;
        assert!(pm.restore_group(id1));
        assert!(pm.minimize_group(id0));
        assert!(pm.restore_group(id0));
        pm.cascade_groups();
        pm.tile_groups();
    }

    // 5. Win95 / NT 4.0
    {
        let mut pm = win95_nt4::Win95Nt4Progman::new(win95_nt4::Progman95Rect::new(0, 0, 640, 440));
        let ids: Vec<u32> = pm.groups_by_z_order().iter().map(|g| g.id).collect();
        assert!(pm.restore_group(ids[1]));
        assert!(pm.minimize_group(ids[0]));
        assert!(pm.restore_group(ids[0]));
        assert!(pm.cascade_groups() >= 2);
        assert!(pm.tile_groups(false) >= 2);
    }

    // 6. Win2000 / XP
    {
        let mut pm = win2k_xp::ProgmanWin2kXp::new(
            win2k_xp::ProgmanWin2kXpTheme::Win2000Classic,
            win2k_xp::MdiRect::new(0, 0, 640, 440),
        );
        let id0 = pm.groups[0].id;
        let id1 = pm.groups[1].id;
        assert!(pm.restore_group(id1));
        assert!(pm.minimize_group(id0));
        assert!(pm.restore_group(id0));
        assert!(pm.window_cascade() >= 2);
        assert!(pm.window_tile() >= 2);
    }
}

#[test]
fn all_six_progman_eras_have_uniform_non_overlapping_minimized_group_icons() {
    // Helper: verifies no two minimized group icons share the same (x, y) and
    // adjacent icons on the same row are evenly spaced (no inconsistent overlap).
    fn assert_uniform_row(era: &str, coords: &[(i32, i32)]) {
        assert!(coords.len() >= 3, "{era}: expected >= 3 minimized group icons");
        let mut sorted = coords.to_vec();
        sorted.sort_by_key(|&(x, y)| (y, x));
        for i in 0..sorted.len() {
            for j in (i + 1)..sorted.len() {
                assert_ne!(sorted[i], sorted[j], "{era}: minimized group icons must not overlap");
            }
        }
        // Check consistent horizontal spacing on same row
        let mut same_row_deltas = Vec::new();
        for w in sorted.windows(2) {
            if w[0].1 == w[1].1 {
                same_row_deltas.push((w[1].0 - w[0].0).abs());
            }
        }
        if let Some(&first_dx) = same_row_deltas.first() {
            assert!(first_dx >= 32, "{era}: minimized icon spacing ({first_dx}px) must be >= 32px");
            for &dx in &same_row_deltas {
                assert_eq!(dx, first_dx, "{era}: minimized icon row spacing must be uniform");
            }
        }
    }

    // 1. Win 3.0
    {
        let mut pm = win30::ProgmanWin30::new(win30::ProgmanWin30Rect::new(0, 0, 640, 440));
        let ids: Vec<u32> = pm.groups().map(|g| g.group_id).collect();
        for &id in &ids {
            pm.minimize_group(id);
        }
        pm.arrange_minimized_group_icons();
        let coords: Vec<(i32, i32)> = pm.groups().filter_map(|g| g.icon_pos).collect();
        assert_uniform_row("win30", &coords);
    }

    // 2. Win 3.1
    {
        let mut pm = win31::ProgmanWin31State::new(win31::ProgmanWin31Rect::new(0, 0, 640, 440));
        let ids: Vec<u32> = pm.groups().map(|g| g.id).collect();
        for &id in &ids {
            pm.minimize_group(id);
        }
        pm.arrange_minimized_group_icons();
        let coords: Vec<(i32, i32)> = pm
            .groups()
            .filter(|g| g.state == win31::ProgmanWin31GroupState::Minimized)
            .map(|g| (g.minimized_icon_rect.x, g.minimized_icon_rect.y))
            .collect();
        assert_uniform_row("win31", &coords);
    }

    // 3. NT 3.1
    {
        let mut pm = nt31::ProgmanNt31Shell::new(nt31::ProgmanNt31Rect::new(0, 0, 640, 440));
        let ids: Vec<u32> = pm.groups().iter().map(|g| g.group_id).collect();
        for &id in &ids {
            pm.minimize_group(id);
        }
        pm.arrange_minimized_icons();
        let coords: Vec<(i32, i32)> = pm
            .groups()
            .iter()
            .filter(|g| g.state == nt31::ProgmanNt31GroupState::Minimized)
            .map(|g| (g.icon_x, g.icon_y))
            .collect();
        assert_uniform_row("nt31", &coords);
    }

    // 4. NT 3.51
    {
        let mut pm = nt351::ProgmanNt351State::new(nt351::ProgmanNt351Rect::new(0, 0, 640, 440));
        let ids: Vec<u32> = pm.groups().iter().map(|g| g.id).collect();
        for &id in &ids {
            pm.minimize_group(id);
        }
        pm.arrange_icons();
        let coords: Vec<(i32, i32)> = pm
            .groups()
            .iter()
            .filter(|g| g.state == nt351::ProgmanNt351WindowState::Minimized)
            .map(|g| (g.icon_x, g.icon_y))
            .collect();
        assert_uniform_row("nt351", &coords);
    }

    // 5. Win95 / NT 4.0
    {
        let mut pm = win95_nt4::Win95Nt4Progman::new(win95_nt4::Progman95Rect::new(0, 0, 640, 440));
        let ids: Vec<u32> = pm.groups_by_z_order().iter().map(|g| g.id).collect();
        for &id in &ids {
            pm.minimize_group(id);
        }
        let tiles = pm.arrange_minimized_icons();
        let coords: Vec<(i32, i32)> = tiles.iter().map(|t| (t.icon_rect.x, t.icon_rect.y)).collect();
        assert_uniform_row("win95_nt4", &coords);
    }

    // 6. Win2000 / XP
    {
        let mut pm = win2k_xp::ProgmanWin2kXp::new(
            win2k_xp::ProgmanWin2kXpTheme::Win2000Classic,
            win2k_xp::MdiRect::new(0, 0, 640, 440),
        );
        let ids: Vec<u32> = pm.groups.iter().map(|g| g.id).collect();
        for &id in &ids {
            pm.minimize_group(id);
        }
        pm.window_arrange_icons();
        let coords: Vec<(i32, i32)> = pm
            .groups
            .iter()
            .filter(|g| g.minimized)
            .map(|g| (g.rect.x, g.rect.y))
            .collect();
        assert_uniform_row("win2k_xp", &coords);
    }
}
