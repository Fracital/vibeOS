/*
 * Xfce panel and session algorithm proof for a browser WebAssembly host.
 *
 * Adapted from:
 * xfce4-panel/panel/panel-itembar.c: panel_itembar_size_allocate
 * Copyright (C) 2008-2011 Nick Schermer
 * Copyright (C) 2011 Andrzej
 *
 * xfce4-session/xfce4-session/xfsm-manager.c: state machine and
 * xfsm_manager_set_state
 * Copyright (c) 2003-2006 Benedikt Meurer
 * Copyright (c) 2008 Brian Tarricone
 * Copyright (c) 2010 Jannis Pohlmann
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 * This is a limited algorithm adaptation, not native GTK panel or session code.
 * See COPYING and docs/XFCE_WASM_BUILD.md.
 */
#include <stddef.h>
#include <stdint.h>

/* Upstream panel itembar packs SMALL children into columns of nrows. */
enum { XFCE_ITEM_NORMAL = 0, XFCE_ITEM_SMALL = 1 };

typedef struct {
	int32_t requested_length;
	int32_t small;
	int32_t x;
	int32_t y;
	int32_t width;
	int32_t height;
} XfcePanelItem;

static int32_t clamp_positive(int32_t value) {
	return value < 1 ? 1 : value;
}

/* Browser host supplies measured plugin lengths and a destination C array.
 * This function only implements the upstream packing order, not GTK sizing,
 * expandable/shrinkable plugin allocation, scrolling or mouse interaction.
 */
__attribute__((export_name("xfce_panel_pack")))
int32_t xfce_panel_pack(XfcePanelItem *items, int32_t count,
	int32_t panel_size, int32_t rows, int32_t horizontal) {
	if(items == NULL || count < 0 || count > 4096 ||
		panel_size < 1 || panel_size > 4096 || rows < 1 || rows > 16)
		return -1;
	int32_t major = 0;
	int32_t col = 0;
	int32_t max_length = 0;
	for(int32_t i = 0; i < count; i++){
		const int32_t length = clamp_positive(items[i].requested_length);
		if(items[i].small && rows > 1){
			if(length > max_length)max_length = length;
			items[i].x = horizontal ? major : col * panel_size;
			items[i].y = horizontal ? col * panel_size : major;
			items[i].width = horizontal ? length : panel_size;
			items[i].height = horizontal ? panel_size : length;
			if(++col >= rows){
				major += max_length;
				col = 0;
				max_length = 0;
			}
		}else{
			if(col > 0){
				major += max_length;
				col = 0;
				max_length = 0;
			}
			items[i].x = horizontal ? major : 0;
			items[i].y = horizontal ? 0 : major;
			items[i].width = horizontal ? length : panel_size * rows;
			items[i].height = horizontal ? panel_size * rows : length;
			major += length;
		}
	}
	if(col > 0)major += max_length;
	return major;
}

/* Values mirror the XfsmManagerState names in upstream xfsm-manager.h.
 * The browser host must perform session lifecycle side effects itself.
 */
enum {
	XFCE_SESSION_STARTUP = 0,
	XFCE_SESSION_IDLE = 1,
	XFCE_SESSION_CHECKPOINT = 2,
	XFCE_SESSION_SHUTDOWN = 3,
	XFCE_SESSION_SHUTDOWN_PHASE2 = 4
};

__attribute__((export_name("xfce_session_transition")))
int32_t xfce_session_transition(int32_t current, int32_t next) {
	if(current < XFCE_SESSION_STARTUP || current > XFCE_SESSION_SHUTDOWN_PHASE2 ||
		next < XFCE_SESSION_STARTUP || next > XFCE_SESSION_SHUTDOWN_PHASE2)
		return -1;
	if(current == next)return current;
	if(current == XFCE_SESSION_STARTUP && next == XFCE_SESSION_IDLE)return next;
	if(current == XFCE_SESSION_IDLE &&
		(next == XFCE_SESSION_CHECKPOINT || next == XFCE_SESSION_SHUTDOWN))return next;
	if(current == XFCE_SESSION_CHECKPOINT && next == XFCE_SESSION_IDLE)return next;
	if(current == XFCE_SESSION_SHUTDOWN &&
		(next == XFCE_SESSION_CHECKPOINT || next == XFCE_SESSION_SHUTDOWN_PHASE2))
		return next;
	return -1;
}

__attribute__((export_name("xfce_proof_api_version")))
int32_t xfce_proof_api_version(void) {
	return 1;
}
