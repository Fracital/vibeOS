//! 1:1 port of Microsoft NT 5.1 `SysListView32` and `SysHeader32`
//! (`shell/comctl32/v6/header.c`, `listview.c`, `lvrept.c`, `lvicon.c`, `lvlist.c`).
#![forbid(unsafe_code)]

pub mod header;
pub mod listview;
pub mod report;

pub use header::{
    HdHitTestInfo, HdItem, HdLayout, HdNotify, Hdi, Point, Rect, SysHeader32, TextAlign, WindowPos,
    HDF_CENTER, HDF_JUSTIFYMASK, HDF_LEFT, HDF_RIGHT, HDF_SORTDOWN, HDF_SORTUP, HDF_STRING,
    HDI_FORMAT, HDI_IMAGE, HDI_LPARAM, HDI_ORDER, HDI_TEXT, HDI_WIDTH, HDM_DELETEITEM, HDM_FIRST,
    HDM_GETITEM, HDM_GETITEMCOUNT, HDM_GETITEMRECT, HDM_HITTEST, HDM_INSERTITEM, HDM_LAYOUT,
    HDM_ORDERTOINDEX, HDM_SETITEM, HDN_BEGINTRACK, HDN_ENDTRACK, HDN_ITEMCHANGED, HDN_ITEMCHANGING,
    HDN_ITEMCLICK, HDN_TRACK, HDS_BUTTONS, HDS_FULLDRAG, HDS_HIDDEN, HDS_HORZ, HDS_HOTTRACK,
    HHT_NOWHERE, HHT_ONDIVIDER, HHT_ONDIVOPEN, HHT_ONHEADER,
};
pub use listview::{
    render_draw_calls_rgba32, ListItem, ListViewDrawCall, ListViewMode, LvColumn, LvHitTestInfo,
    LvItem, RgbaSurface, SysListView32, LVCFMT_CENTER, LVCFMT_LEFT, LVCFMT_RIGHT, LVCF_FMT,
    LVCF_IMAGE, LVCF_ORDER, LVCF_SUBITEM, LVCF_TEXT, LVCF_WIDTH, LVHT_NOWHERE, LVHT_ONITEM,
    LVHT_ONITEMICON, LVHT_ONITEMLABEL, LVIF_COLUMNS, LVIF_IMAGE, LVIF_INDENT, LVIF_PARAM,
    LVIF_STATE, LVIF_TEXT, LVIS_FOCUSED, LVIS_SELECTED, LVM_DELETEALLITEMS, LVM_DELETECOLUMN,
    LVM_DELETEITEM, LVM_ENSUREVISIBLE, LVM_FIRST, LVM_GETCOLUMNWIDTH, LVM_GETITEMCOUNT,
    LVM_GETITEMSTATE, LVM_GETITEMTEXT, LVM_GETVIEW, LVM_HITTEST, LVM_INSERTCOLUMN, LVM_INSERTITEM,
    LVM_SETCOLUMNWIDTH, LVM_SETITEMSTATE, LVM_SETITEMTEXT, LVM_SETVIEW, LVM_SORTITEMS,
    LVSCW_AUTOSIZE, LVSCW_AUTOSIZE_USEHEADER, LVS_EX_FULLROWSELECT, LVS_ICON, LVS_LIST,
    LVS_NOCOLUMNHEADER, LVS_REPORT, LVS_SINGLESEL, LVS_SMALLICON, LV_VIEW_DETAILS, LV_VIEW_ICON,
    LV_VIEW_LIST, LV_VIEW_SMALLICON, LV_VIEW_TILE,
};

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec::Vec;

    fn build_explorer_details_view() -> SysListView32 {
        let mut lv = SysListView32::new(LVS_REPORT, LVS_EX_FULLROWSELECT, 560, 240);
        lv.insert_column(0, &LvColumn::new("Name", 160, LVCFMT_LEFT));
        lv.insert_column(1, &LvColumn::new("Date modified", 140, LVCFMT_LEFT));
        lv.insert_column(2, &LvColumn::new("Type", 140, LVCFMT_LEFT));
        lv.insert_column(3, &LvColumn::new("Size", 100, LVCFMT_RIGHT));

        let rows = [
            (
                "ntoskrnl.exe",
                "2001-08-23 12:00",
                "Application",
                "2,145 KB",
                100isize,
            ),
            (
                "very_long_filename_that_must_not_bleed_into_date_column.txt",
                "2026-12-14 03:00",
                "Text Document",
                "14 KB",
                200isize,
            ),
            (
                "System32",
                "2001-08-23 12:00",
                "File Folder",
                "",
                300isize,
            ),
        ];

        for (idx, (name, date, kind, size, lparam)) in rows.iter().enumerate() {
            let row = lv.insert_item(&LvItem::new(idx as i32, *name, 0, *lparam));
            lv.set_item_text(row, 1, *date);
            lv.set_item_text(row, 2, *kind);
            lv.set_item_text(row, 3, *size);
        }
        lv
    }

    #[test]
    fn header_crud_layout_hittest_resize_and_sort() {
        let mut hdr = SysHeader32::new(HDS_HORZ | HDS_BUTTONS | HDS_FULLDRAG);
        let lay = hdr.layout(Rect::new(0, 0, 500, 300));
        assert_eq!(lay.window_pos.cy, 18);
        assert_eq!(lay.rect.top, 18);

        assert_eq!(hdr.insert_item(0, &HdItem::new_text("Name", 150, HDF_LEFT)), 0);
        assert_eq!(hdr.insert_item(1, &HdItem::new_text("Size", 90, HDF_RIGHT)), 1);
        assert_eq!(hdr.insert_item(2, &HdItem::new_text("Type", 120, HDF_CENTER)), 2);
        assert_eq!(hdr.item_count(), 3);

        assert_eq!(hdr.get_item_rect(0), Some(Rect::new(0, 0, 150, 18)));
        assert_eq!(hdr.get_item_rect(1), Some(Rect::new(150, 0, 240, 18)));
        assert_eq!(hdr.get_item_rect(2), Some(Rect::new(240, 0, 360, 18)));

        let got = hdr.get_item(1, HDI_TEXT | HDI_WIDTH | HDI_FORMAT).unwrap();
        assert_eq!(got.text, "Size");
        assert_eq!(got.width, 90);
        assert_eq!(got.fmt & HDF_JUSTIFYMASK, HDF_RIGHT);

        // Hit-test inside header body and on divider.
        let mut ht = HdHitTestInfo {
            pt: Point { x: 60, y: 8 },
            ..Default::default()
        };
        assert_eq!(hdr.hit_test(&mut ht), 0);
        assert_eq!(ht.flags, HHT_ONHEADER);

        let mut ht_div = HdHitTestInfo {
            pt: Point { x: 149, y: 8 },
            ..Default::default()
        };
        assert_eq!(hdr.hit_test(&mut ht_div), 0);
        assert_eq!(ht_div.flags, HHT_ONDIVIDER);

        // Divider drag-resize: grow column 0 from 150 to 200.
        hdr.take_notifications();
        hdr.on_lbutton_down(false, 149, 8);
        hdr.on_mouse_move(199, 8);
        hdr.on_lbutton_up(199, 8);
        let notes = hdr.take_notifications();
        assert!(notes.iter().any(|n| n.code == HDN_BEGINTRACK && n.i_item == 0));
        assert!(notes.iter().any(|n| n.code == HDN_TRACK && n.i_item == 0));
        assert!(notes.iter().any(|n| n.code == HDN_ENDTRACK && n.i_item == 0));
        assert_eq!(hdr.get_item_rect(0), Some(Rect::new(0, 0, 200, 18)));
        assert_eq!(hdr.get_item_rect(1), Some(Rect::new(200, 0, 290, 18)));

        // Column click emits HDN_ITEMCLICK, and toggle_sort_column flips HDF_SORTUP/HDF_SORTDOWN.
        hdr.on_lbutton_down(false, 220, 8);
        hdr.on_lbutton_up(220, 8);
        let click_notes = hdr.take_notifications();
        assert!(click_notes.iter().any(|n| n.code == HDN_ITEMCLICK && n.i_item == 1));

        assert_eq!(hdr.toggle_sort_column(1), Some(true));
        assert_ne!(hdr.get_item(1, HDI_FORMAT).unwrap().fmt & HDF_SORTUP, 0);
        assert_eq!(hdr.toggle_sort_column(1), Some(false));
        assert_ne!(hdr.get_item(1, HDI_FORMAT).unwrap().fmt & HDF_SORTDOWN, 0);

        assert!(hdr.delete_item(1));
        assert_eq!(hdr.item_count(), 2);
        assert_eq!(hdr.get_item_rect(1), Some(Rect::new(200, 0, 320, 18)));
    }

    #[test]
    fn icon_smallicon_and_list_views_render_only_name_subitem_zero() {
        let mut lv = build_explorer_details_view();

        let forbidden_fragments = [
            "2001-08-23",
            "2026-12-14",
            "Application",
            "Text Document",
            "File Folder",
            "2,145 KB",
            "14 KB",
        ];

        for mode in [ListViewMode::Icon, ListViewMode::SmallIcon, ListViewMode::List] {
            lv.set_view(mode);
            let calls = lv.emit_draw_calls();

            // Header cells must never be emitted outside Report view.
            assert!(
                !calls.iter().any(|c| matches!(c, ListViewDrawCall::HeaderCell { .. })),
                "HeaderCell emitted in non-report mode {:?}",
                mode
            );

            let text_calls: Vec<_> = calls
                .iter()
                .filter_map(|c| match c {
                    ListViewDrawCall::ClippedText {
                        item,
                        subitem,
                        text,
                        ..
                    } => Some((*item, *subitem, text.as_str())),
                    _ => None,
                })
                .collect();

            assert_eq!(text_calls.len(), 3, "expected 3 item labels in {:?}", mode);
            for (item_idx, subitem, text) in &text_calls {
                assert!(item_idx.is_some());
                assert_eq!(
                    *subitem, 0,
                    "non-zero subitem {} emitted in {:?}",
                    subitem, mode
                );
                for forbidden in &forbidden_fragments {
                    assert!(
                        !text.contains(forbidden),
                        "metadata {:?} leaked into item name {:?} in {:?}",
                        forbidden,
                        text,
                        mode
                    );
                }
            }
        }
    }

    #[test]
    fn report_view_strictly_clips_columns_and_has_zero_rgba32_bleed() {
        let mut lv = build_explorer_details_view();
        lv.set_item_state(0, LVIS_SELECTED | LVIS_FOCUSED, LVIS_SELECTED | LVIS_FOCUSED);
        lv.header.toggle_sort_column(0);

        let calls = lv.emit_draw_calls();

        // Verify header row renders Name | Date modified | Type | Size.
        let header_names: Vec<&str> = calls
            .iter()
            .filter_map(|c| match c {
                ListViewDrawCall::HeaderCell { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(header_names, vec!["Name", "Date modified", "Type", "Size"]);
        assert!(calls.iter().any(|c| matches!(
            c,
            ListViewDrawCall::SortArrow {
                column: 0,
                ascending: true,
                ..
            }
        )));

        // Verify every subitem draw call is strictly bounded inside [col.x .. col.x + col.width]
        // and carries the header column's alignment.
        for call in &calls {
            if let ListViewDrawCall::ClippedText {
                item: Some(_),
                subitem,
                rect,
                clip_rect,
                align,
                ..
            } = call
            {
                let col_rc = lv.header.get_item_rect(*subitem as i32).unwrap();
                assert!(
                    clip_rect.left >= col_rc.left && clip_rect.right <= col_rc.right,
                    "subitem {} clip_rect {:?} escaped column {:?}",
                    subitem,
                    clip_rect,
                    col_rc
                );
                assert!(
                    rect.left >= col_rc.left && rect.right <= col_rc.right,
                    "subitem {} text rect {:?} escaped column {:?}",
                    subitem,
                    rect,
                    col_rc
                );
                if *subitem == 3 {
                    assert_eq!(*align, TextAlign::Right);
                } else {
                    assert_eq!(*align, TextAlign::Left);
                }
            }
        }

        // Software RGBA32 column-bleed test:
        // Put an extremely long filename in row 1 col 0 and leave row 1 col 1 empty,
        // then verify col 1 has zero foreground text pixels on row 1.
        lv.set_item_text(1, 1, "");
        let bleed_calls = lv.emit_draw_calls();
        let surface = render_draw_calls_rgba32(560, 240, &bleed_calls, lv.cx_label_char);

        let (_, _, row1_bounds, _) = lv.report_get_rects(1).unwrap();
        let col1_rc = lv.header.get_item_rect(1).unwrap();
        for y in row1_bounds.top..row1_bounds.bottom {
            for x in col1_rc.left..col1_rc.right {
                assert_eq!(
                    surface.get_pixel(x, y),
                    0xFFFF_FFFF,
                    "pixel bleed detected into empty col 1 at ({}, {})",
                    x,
                    y
                );
            }
        }
    }

    #[test]
    fn listview_messages_columns_sort_hittest_ensure_visible_and_tile() {
        let mut lv = build_explorer_details_view();

        // LVM_SETCOLUMNWIDTH with LVSCW_AUTOSIZE and LVSCW_AUTOSIZE_USEHEADER.
        assert!(lv.set_column_width(3, LVSCW_AUTOSIZE));
        let auto_w = lv.get_column_width(3);
        assert!(auto_w >= lv.measure_text_width("2,145 KB"));

        assert!(lv.set_column_width(3, LVSCW_AUTOSIZE_USEHEADER));
        let fill_w = lv.get_column_width(3);
        assert!(fill_w >= auto_w);

        // LVM_HITTEST in Report view identifies row and subitem.
        let mut ht = LvHitTestInfo {
            pt: Point { x: 180, y: lv.y_top + 5 },
            ..Default::default()
        };
        assert_eq!(lv.hit_test(&mut ht), 0);
        assert_eq!(ht.i_sub_item, 1);

        // LVM_SORTITEMS by lParam descending.
        assert!(lv.sort_items(|a, b| b.cmp(&a)));
        assert_eq!(lv.get_item_text(0, 0), Some("System32"));
        assert_eq!(lv.get_item_text(2, 0), Some("ntoskrnl.exe"));

        // Header click sorts via HDN_ITEMCLICK.
        lv.handle_header_lbutton_down(false, 20, 8);
        lv.handle_header_lbutton_up(20, 8);
        assert_eq!(lv.get_item_text(0, 0), Some("ntoskrnl.exe"));

        // LVM_DELETECOLUMN(0) promotes subitem 1 into column 0 (matching lvrept.c:711-737).
        assert!(lv.delete_column(0));
        assert_eq!(lv.column_count(), 3);
        assert_eq!(lv.get_item_text(0, 0), Some("2001-08-23 12:00"));

        // LVM_ENSUREVISIBLE scrolls vertically when item is below viewport.
        for i in 0..30 {
            lv.insert_item(&LvItem::new(
                lv.item_count() as i32,
                alloc::format!("item_{}", i),
                0,
                i as isize,
            ));
        }
        assert_eq!(lv.ptl_rpt_origin.y, 0);
        assert!(lv.ensure_visible(25, false));
        assert!(lv.ptl_rpt_origin.y > 0);

        // LV_VIEW_TILE renders primary name plus tile subitem lines.
        lv.set_view(ListViewMode::Tile);
        assert_eq!(lv.get_view().to_view_id(), LV_VIEW_TILE);
        let tile_calls = lv.emit_draw_calls();
        assert!(tile_calls
            .iter()
            .any(|c| matches!(c, ListViewDrawCall::ClippedText { subitem: 0, .. })));

        // LVM_DELETEALLITEMS clears all items.
        assert!(lv.delete_all_items());
        assert_eq!(lv.item_count(), 0);
    }
}
