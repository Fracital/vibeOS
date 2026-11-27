// upstream xfce4-notifyd/xfce-notify-types.c and .h, xfce4-notifyd 9031cd94
// Copyright (c) 2023 Brian Tarricone; GPL-2.0-only, see COPYING.
// xfce_notification_actions_free is replaced by garbage collection.

export interface NotificationAction {
	id: string;
	label: string;
}

export interface NotificationActions {
	idsAreIconNames: boolean;
	actions: NotificationAction[];
}
