//! 1:1 port of Microsoft NT 5.1 ListView Report (Details) view (`shell/comctl32/v6/lvrept.c`)
//! and `SysHeader32` draw emission (`shell/comctl32/v6/header.c`).

use alloc::string::String;
use alloc::vec::Vec;

use super::header::{
    HdItem, Rect, TextAlign, DEFAULT_CX_EDGE, DEFAULT_CX_LABEL_MARGIN, HDF_IMAGE, HDF_SORTDOWN,
    HDF_SORTUP, HDI_FORMAT, HDI_IMAGE, HDI_LPARAM, HDI_ORDER, HDI_TEXT, HDI_WIDTH, HDS_FULLDRAG,
    HDS_HIDDEN, HHT_ONDIVIDER, HHT_ONDIVOPEN, HHT_ONHEADER,
};
use super::listview::{
    ListViewDrawCall, LvColumn, LvHitTestInfo, SysListView32, LVCFMT_LEFT, LVCF_FMT, LVCF_IMAGE,
    LVCF_ORDER, LVCF_SUBITEM, LVCF_TEXT, LVCF_WIDTH, LVHT_NOWHERE, LVHT_ONITEM, LVHT_ONITEMICON,
    LVHT_ONITEMLABEL, LVIS_FOCUSED, LVIS_SELECTED, LVSCW_AUTOSIZE, LVSCW_AUTOSIZE_USEHEADER,
    LVS_NOCOLUMNHEADER, LV_ICONINDENT,
};

impl SysListView32 {
    // PORT-REF: comctl32.dll:lvrept.c:ListView_OnInsertColumn
    pub fn insert_column(&mut self, i_col: i32, pcol: &LvColumn) -> i32 {
        if i_col < 0 {
            return -1;
        }

        let mut hdi = HdItem {
            mask: HDI_WIDTH | HDI_FORMAT | HDI_LPARAM,
            width: if (pcol.mask & LVCF_WIDTH) != 0 {
                pcol.cx
            } else {
                10
            },
            // NT 5.1 forces column 0 to LVCFMT_LEFT (lvrept.c:649).
            fmt: if (pcol.mask & LVCF_FMT) != 0 && i_col > 0 {
                pcol.fmt
            } else {
                LVCFMT_LEFT
            },
            l_param: if (pcol.mask & LVCF_SUBITEM) != 0 {
                pcol.i_sub_item as isize
            } else {
                0
            },
            ..HdItem::default()
        };

        if (pcol.mask & LVCF_IMAGE) != 0 {
            hdi.i_image = pcol.i_image;
            hdi.mask |= HDI_IMAGE;
        }
        if (pcol.mask & LVCF_TEXT) != 0 {
            hdi.text = pcol.text.clone();
            hdi.mask |= HDI_TEXT;
        }
        if (pcol.mask & LVCF_ORDER) != 0 {
            hdi.i_order = pcol.i_order;
            hdi.mask |= HDI_ORDER;
        }

        let inserted = self.header.insert_item(i_col, &hdi);
        if inserted < 0 {
            return -1;
        }

        let col_idx = inserted as usize;
        if self.header.item_count() > 1 {
            for item in &mut self.items {
                if col_idx <= item.subitems.len() {
                    item.subitems.insert(col_idx, String::new());
                } else {
                    item.subitems.resize(col_idx + 1, String::new());
                }
            }
        }

        self.x_total_column_width = self.header.total_width();
        inserted
    }

    // PORT-REF: comctl32.dll:lvrept.c:ListView_OnDeleteColumn
    pub fn delete_column(&mut self, i_col: i32) -> bool {
        let c_col = self.header.item_count();
        if i_col < 0 || (i_col as usize) >= c_col {
            return false;
        }
        let col_idx = i_col as usize;

        // Matches lvrept.c:711-737: deleting column 0 promotes subitem 1 into column 0.
        if col_idx == 0 && c_col >= 2 {
            for item in &mut self.items {
                let next_name = item.subitems.get(1).cloned().unwrap_or_default();
                if item.subitems.is_empty() {
                    item.subitems.push(next_name);
                } else {
                    item.subitems[0] = next_name;
                    if item.subitems.len() > 1 {
                        item.subitems.remove(1);
                    }
                }
            }
        } else if col_idx > 0 {
            for item in &mut self.items {
                if col_idx < item.subitems.len() {
                    item.subitems.remove(col_idx);
                }
            }
        }

        if !self.header.delete_item(i_col) {
            return false;
        }

        self.x_total_column_width = self.header.total_width();
        true
    }

    // PORT-REF: comctl32.dll:lvrept.c:ListView_RGetColumnWidth
    pub fn get_column_width(&self, i_col: i32) -> i32 {
        self.header
            .get_item(i_col, HDI_WIDTH)
            .map(|h| h.width)
            .unwrap_or(0)
    }

    // PORT-REF: comctl32.dll:lvrept.c:ListView_RSetColumnWidth
    pub fn set_column_width(&mut self, i_col: i32, cx: i32) -> bool {
        let c_col = self.header.item_count();
        if i_col < 0 || (i_col as usize) >= c_col {
            return false;
        }
        let col_idx = i_col as usize;

        let resolved_cx = if cx <= LVSCW_AUTOSIZE {
            let mut header_width = 0i32;

            if cx == LVSCW_AUTOSIZE_USEHEADER {
                if c_col == 1 {
                    header_width = self.client_width;
                } else if col_idx == c_col - 1 {
                    let prev_right = self
                        .header
                        .get_item_rect((c_col - 2) as i32)
                        .map(|r| r.right)
                        .unwrap_or(0);
                    if prev_right < self.client_width {
                        header_width = self.client_width - prev_right;
                    }
                }

                if let Some(col_item) = self.header.get_item(i_col, HDI_TEXT | HDI_FORMAT) {
                    let mut text_w =
                        self.measure_text_width(&col_item.text) + 2 * self.header.i_text_margin;
                    if (col_item.fmt & HDF_IMAGE) != 0 {
                        text_w += self.cx_sm_icon + 2 * self.header.i_bm_margin;
                    }
                    header_width = header_width.max(text_w);
                }
            }

            let mut item_width = 0i32;
            for item in &self.items {
                let text = item.subitem_text(col_idx);
                let mut w = self.measure_text_width(text);
                if col_idx == 0 {
                    w += self.cx_sm_icon
                        + (item.i_indent * self.cx_sm_icon)
                        + DEFAULT_CX_EDGE
                        + LV_ICONINDENT
                        + DEFAULT_CX_LABEL_MARGIN * 4;
                } else {
                    w += DEFAULT_CX_LABEL_MARGIN * 6;
                }
                if w > item_width {
                    item_width = w;
                }
            }

            header_width.max(item_width)
        } else {
            cx.max(0)
        };

        let hdi = HdItem {
            mask: HDI_WIDTH,
            width: resolved_cx,
            ..HdItem::default()
        };
        let ok = self.header.set_item(i_col, &hdi);
        self.x_total_column_width = self.header.total_width();
        ok
    }

    // PORT-REF: comctl32.dll:lvrept.c:ListView_RGetTotalColumnWidth
    pub fn get_total_column_width(&self) -> i32 {
        self.header.total_width()
    }

    // PORT-REF: comctl32.dll:lvrept.c:ListView_RGetRects
    pub fn report_get_rects(&self, i_item: usize) -> Option<(Rect, Rect, Rect, Rect)> {
        let item = self.items.get(i_item)?;
        let y = (i_item as i32) * self.cy_item - self.ptl_rpt_origin.y + self.y_top;
        let x = -self.ptl_rpt_origin.x;

        let mut rc_icon = Rect::new(
            x + (item.i_indent * self.cx_sm_icon) + DEFAULT_CX_EDGE + LV_ICONINDENT,
            y,
            0,
            y + self.cy_item,
        );
        rc_icon.right = rc_icon.left + self.cx_sm_icon;

        let mut rc_label = Rect::new(rc_icon.right + LV_ICONINDENT, y, x, y + self.cy_item);

        if self.header.item_count() > 0 {
            if let Some(rc_col0) = self.header.get_item_rect(0) {
                rc_label.right = x + rc_col0.right;
                rc_label.left += rc_col0.left;
                rc_icon.left += rc_col0.left;
                rc_icon.right += rc_col0.left;
            }
        } else {
            rc_label.right = x + self.client_width;
        }

        let total_w = self.get_total_column_width();
        let rc_bounds = Rect::new(x, y, x + total_w, y + self.cy_item);

        let rc_select = if self.full_row_select() {
            rc_bounds
        } else {
            let label_w = self.measure_text_width(item.name()) + DEFAULT_CX_LABEL_MARGIN * 2;
            Rect::new(
                rc_icon.left,
                y,
                (rc_label.left + label_w).min(rc_label.right),
                y + self.cy_item,
            )
        };

        Some((rc_icon, rc_label, rc_bounds, rc_select))
    }

    // PORT-REF: comctl32.dll:lvrept.c:ListView_RGetRectsEx
    pub fn report_get_subitem_rects(&self, i_item: usize, i_sub_item: usize) -> Option<(Rect, Rect)> {
        if i_sub_item == 0 {
            let (rc_icon, rc_label, _, _) = self.report_get_rects(i_item)?;
            return Some((rc_icon, rc_label));
        }
        if i_item >= self.items.len() || i_sub_item >= self.header.item_count() {
            return None;
        }

        let y = (i_item as i32) * self.cy_item - self.ptl_rpt_origin.y + self.y_top;
        let x = -self.ptl_rpt_origin.x;
        let rc_header = self.header.get_item_rect(i_sub_item as i32)?;

        let rc_label = Rect::new(
            x + rc_header.left,
            y,
            x + rc_header.right,
            y + self.cy_item,
        );
        let rc_icon = Rect::new(rc_label.left, y, rc_label.left + self.cx_sm_icon, y + self.cy_item);
        Some((rc_icon, rc_label))
    }

    // PORT-REF: comctl32.dll:lvrept.c:ListView_RYHitTest
    pub fn report_y_hit_test(&self, cy: i32) -> i32 {
        if cy < self.y_top || self.cy_item <= 0 {
            return -1;
        }
        (cy + self.ptl_rpt_origin.y - self.y_top) / self.cy_item
    }

    // PORT-REF: comctl32.dll:lvrept.c:ListView_RXHitTest
    pub fn report_x_hit_test(&self, x: i32) -> i32 {
        let c_col = self.header.item_count();
        for sub in (0..c_col).rev() {
            if let Some(mut rc) = self.header.get_item_rect(sub as i32) {
                rc.offset(-self.ptl_rpt_origin.x, 0);
                if rc.left <= x && x < rc.right {
                    return sub as i32;
                }
            }
        }
        -1
    }

    // PORT-REF: comctl32.dll:lvrept.c:ListView_RItemHitTest
    pub(crate) fn hit_test_report(&self, info: &mut LvHitTestInfo) -> i32 {
        let i = self.report_y_hit_test(info.pt.y);
        if i < 0 || (i as usize) >= self.items.len() {
            info.flags = LVHT_NOWHERE;
            info.i_item = -1;
            info.i_sub_item = 0;
            return -1;
        }

        let Some((rc_icon, rc_label, _, rc_select)) = self.report_get_rects(i as usize) else {
            return -1;
        };

        let x = info.pt.x;
        let sub = self.report_x_hit_test(x);
        if sub >= 0 {
            info.i_sub_item = sub;
        }

        if x >= rc_icon.left && x < rc_icon.right {
            info.i_item = i;
            info.flags = LVHT_ONITEMICON;
            return i;
        }

        if x >= rc_label.left && x < rc_label.right {
            info.i_item = i;
            info.flags = LVHT_ONITEMLABEL;
            return i;
        }

        if self.full_row_select() && x >= rc_select.left && x < rc_select.right {
            info.i_item = i;
            info.flags = LVHT_ONITEM;
            return i;
        }

        if sub >= 0 {
            info.i_item = i;
            info.flags = LVHT_NOWHERE;
            return i;
        }

        info.flags = LVHT_NOWHERE;
        info.i_item = -1;
        -1
    }

    // PORT-REF: comctl32.dll:lvrept.c:ListView_ROnEnsureVisible
    pub(crate) fn ensure_visible_report(&mut self, i_item: usize, _partial_ok: bool) -> bool {
        let y_top = self.y_top;
        let ly_top = (i_item as i32) * self.cy_item - self.ptl_rpt_origin.y + y_top;

        if ly_top >= y_top && (ly_top + self.cy_item) <= self.client_height {
            return true;
        }

        let mut dy = ly_top - y_top;
        if dy >= 0 {
            dy = ly_top + self.cy_item - self.client_height;
            if dy < 0 {
                dy = 0;
            }
        }

        if dy != 0 {
            let cy = self.cy_item.max(1);
            let round = if dy > 0 { cy - 1 } else { -(cy - 1) };
            let rows = (dy + round) / cy;
            self.ptl_rpt_origin.y = (self.ptl_rpt_origin.y + rows * cy).max(0);
        }

        true
    }

    // PORT-REF: comctl32.dll:header.c:Header_Draw
    // PORT-REF: comctl32.dll:header.c:Header_DrawItem
    fn emit_header_draw_calls(&self, calls: &mut Vec<ListViewDrawCall>) {
        if (self.style & LVS_NOCOLUMNHEADER) != 0 || (self.header.style & HDS_HIDDEN) != 0 {
            return;
        }

        let c_items = self.header.item_count();
        let x_scroll = self.ptl_rpt_origin.x;
        let is_tracking = self.header.is_tracking();

        for ord in 0..c_items {
            let Some(col_idx) = self.header.order_to_index(ord) else {
                continue;
            };
            let Some(mut rc) = self.header.get_item_rect(col_idx as i32) else {
                continue;
            };
            rc.offset(-x_scroll, 0);
            if rc.right <= 0 || rc.left >= self.client_width {
                continue;
            }

            let hdi = &self.header.items[col_idx];
            let align = TextAlign::from_fmt(hdi.fmt);
            let pressed = is_tracking
                && (self.header.flags_track & HHT_ONHEADER) != 0
                && self.header.i_track == col_idx as i32
                && self.header.b_track_press;
            let hot = self.header.i_hot == col_idx as i32;

            calls.push(ListViewDrawCall::HeaderCell {
                column: col_idx,
                rect: rc,
                text: hdi.text.clone(),
                align,
                pressed,
                hot,
            });

            let has_sort = (hdi.fmt & (HDF_SORTUP | HDF_SORTDOWN)) != 0;
            let arrow_w = if has_sort {
                self.header.cy_char + 2 * DEFAULT_CX_EDGE
            } else {
                0
            };

            let text_left = rc.left + self.header.i_text_margin;
            let text_right = (rc.right - self.header.i_text_margin - arrow_w).max(text_left);
            let text_rc = Rect::new(text_left, rc.top, text_right, rc.bottom);
            let fitted = self.fit_text_with_ellipsis(&hdi.text, text_rc.width());

            calls.push(ListViewDrawCall::ClippedText {
                item: None,
                subitem: col_idx,
                text: fitted,
                rect: text_rc,
                clip_rect: rc,
                align,
                selected: false,
            });

            if has_sort {
                let arrow_rc = Rect::new(
                    (rc.right - arrow_w).max(rc.left),
                    rc.top,
                    rc.right,
                    rc.bottom,
                );
                calls.push(ListViewDrawCall::SortArrow {
                    column: col_idx,
                    rect: arrow_rc,
                    ascending: (hdi.fmt & HDF_SORTUP) != 0,
                });
            }

            calls.push(ListViewDrawCall::HeaderDivider {
                x: rc.right - 1,
                top: rc.top,
                bottom: rc.bottom,
                tracking: false,
            });
        }

        if (self.header.style & HDS_FULLDRAG) == 0
            && is_tracking
            && (self.header.flags_track & (HHT_ONDIVIDER | HHT_ONDIVOPEN)) != 0
        {
            calls.push(ListViewDrawCall::HeaderDivider {
                x: self.header.x_track - x_scroll,
                top: 0,
                bottom: self.client_height,
                tracking: true,
            });
        }
    }

    // PORT-REF: comctl32.dll:lvrept.c:ListView_RDrawItem
    pub(crate) fn emit_report_draw_calls(&self, calls: &mut Vec<ListViewDrawCall>) {
        self.emit_header_draw_calls(calls);

        let c_col = self.header.item_count();
        let x_scroll = self.ptl_rpt_origin.x;

        for (i, item) in self.items.iter().enumerate() {
            let Some((_, _, rc_bounds, rc_select)) = self.report_get_rects(i) else {
                continue;
            };
            if rc_bounds.bottom <= self.y_top {
                continue;
            }
            if rc_bounds.top >= self.client_height {
                break;
            }

            let selected = (item.state & LVIS_SELECTED) != 0;
            let focused = (item.state & LVIS_FOCUSED) != 0;

            if selected {
                calls.push(ListViewDrawCall::RowSelection {
                    item: i,
                    rect: rc_select,
                    focused,
                    active_focus: self.focused,
                });
            }

            for ord in 0..c_col {
                let Some(col_idx) = self.header.order_to_index(ord) else {
                    continue;
                };
                let Some(mut col_hdr_rc) = self.header.get_item_rect(col_idx as i32) else {
                    continue;
                };
                col_hdr_rc.offset(-x_scroll, 0);
                if col_hdr_rc.right <= 0 || col_hdr_rc.left >= self.client_width {
                    continue;
                }

                // Strict per-column clipping rect [col.x .. col.x + col.width].
                let col_clip = Rect::new(
                    col_hdr_rc.left,
                    rc_bounds.top,
                    col_hdr_rc.right,
                    rc_bounds.bottom,
                );
                let align = TextAlign::from_fmt(self.header.items[col_idx].fmt);

                let text_rc = if col_idx == 0 {
                    let Some((rc_icon, rc_label)) = self.report_get_subitem_rects(i, 0) else {
                        continue;
                    };
                    if item.i_image >= 0 {
                        calls.push(ListViewDrawCall::IconRect {
                            item: i,
                            subitem: 0,
                            image_index: item.i_image,
                            rect: rc_icon,
                            clip_rect: col_clip,
                        });
                    }
                    let left = rc_label.left.max(col_clip.left);
                    let right = rc_label.right.min(col_clip.right).max(left);
                    Rect::new(left, col_clip.top, right, col_clip.bottom)
                } else {
                    let margin = DEFAULT_CX_LABEL_MARGIN * 3;
                    let left = (col_clip.left + margin).min(col_clip.right);
                    let right = (col_clip.right - margin).max(left);
                    Rect::new(left, col_clip.top, right, col_clip.bottom)
                };

                let raw_text = item.subitem_text(col_idx);
                let fitted = self.fit_text_with_ellipsis(raw_text, text_rc.width());
                calls.push(ListViewDrawCall::ClippedText {
                    item: Some(i),
                    subitem: col_idx,
                    text: fitted,
                    rect: text_rc,
                    clip_rect: col_clip,
                    align,
                    selected: selected && (self.full_row_select() || col_idx == 0),
                });
            }

            if focused && self.focused {
                let focus_rc = if self.full_row_select() {
                    rc_bounds
                } else {
                    rc_select
                };
                calls.push(ListViewDrawCall::FocusRect {
                    item: i,
                    rect: focus_rc,
                });
            }
        }
    }
}
