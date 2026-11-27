// upstream common/xfce-notify-log-types.c and .h, xfce4-notifyd 9031cd94
// Copyright (c) 2023 Brian Tarricone; GPL-2.0-only, see COPYING.
// reference-counted allocation/free replaced by JS object ownership.

import type { LogEntry } from './xfce-notify-daemon.ts';

export interface StoredLogEntry extends LogEntry {
	id: string;
	timestamp: bigint;
	timezone: string;
	appName: string | null;
	isRead: boolean;
}
