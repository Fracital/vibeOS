// upstream xfce4-notifyd/xfce-notification.c, xfce4-notifyd 9031cd94
// Copyright (c) 2023 Brian Tarricone; GPL-2.0-only, see COPYING.
// GObject boilerplate and reference counting replaced by JS object ownership.
// GTK property bindings, create_windows and realize deferred to the view stage.
// Sound hooks deferred pending a platform audio service.

import type { NotificationActions } from './xfce-notify-types.ts';
import type { ImageDataHint } from './xfce-notify-log-util.ts';
import type { Urgency } from './xfce-notify-common.ts';

export interface NotificationProperties {
	summary: string;
	body: string | null;
	iconOnly: boolean;
	iconName: string | null;
	iconPixmap: ImageDataHint | null;
	iconId: string | null;
	gaugeValue: number;
	gaugeValueSet: boolean;
	actions: NotificationActions;
	expireTimeout: number;
	urgency: Urgency;
}

export class XfceNotification {
	readonly id: number;
	readonly logId: string | null;
	properties: NotificationProperties;
	doFadeout: boolean;
	doSlideout: boolean;

	constructor(
		id: number,
		logId: string | null,
		properties: NotificationProperties,
		doFadeout: boolean,
		doSlideout: boolean,
	) {
		if (id <= 0) throw new RangeError('notification id must be positive');
		this.id = id;
		this.logId = logId;
		this.properties = properties;
		this.doFadeout = doFadeout;
		this.doSlideout = doSlideout;
	}

	update(properties: NotificationProperties): void {
		// g_object_freeze_notify / thaw_notify: publish all properties as one snapshot.
		this.properties = properties;
	}

	setDoFadeout(value: boolean): void {
		this.doFadeout = value;
	}

	setDoSlideout(value: boolean): void {
		this.doSlideout = value;
	}

	getSummary(): string {
		return this.properties.summary;
	}

	getBody(): string | null {
		return this.properties.body;
	}

	getIconId(): string | null {
		return this.properties.iconId;
	}

	getUrgency(): Urgency {
		return this.properties.urgency;
	}
}
