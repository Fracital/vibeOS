// upstream xfce4-notifyd/xfce-notify-window.c, xfce4-notifyd 9031cd94
// Copyright (c) 2008-2009 Brian Tarricone, 2009 Jerome Guelfucci,
// 2015 Ali Abdallah; GPL-2.0-only, see COPYING.
// This step ports the timer state machine. Widget construction, size allocation,
// placement, GTK property bindings and animation drawing are deferred to view.
// X11 and Wayland move/realize paths are not ported.

import { CloseReason, Urgency } from './xfce-notify-common.ts';

import type { Rectangle } from './xfce-notify-daemon.ts';

const defaultExpireTimeout = 10000;
const fadeTime = 800;
const fadeChangeTimeout = 50;

export interface Clock {
	set(callback: () => void, delay: number): unknown;
	clear(handle: unknown): void;
}

const clock: Clock = {
	set: (callback, delay) => setTimeout(callback, delay),
	clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface WindowEvents {
	opacity(value: number): void;
	slide(pixels: number): void;
	closed(reason: CloseReason): void;
	actionInvoked(action: string): void;
}

export class XfceNotifyWindow {
	private expireId: unknown = null;
	private fadeId: unknown = null;
	private mouseHover = false;
	private opacity = 0;
	private slidePixels = 0;
	private realized = false;
	private closed = false;
	private expireTimeout = defaultExpireTimeout;
	private urgency: Urgency = Urgency.Normal;

	private readonly events: WindowEvents;
	private readonly normalOpacity: number;
	public doFadeout: boolean;
	public doSlideout: boolean;
	private readonly timer: Clock;
	private readonly width: () => number;

	constructor(
		events: WindowEvents,
		normalOpacity: number,
		doFadeout: boolean,
		doSlideout: boolean,
		timer: Clock = clock,
		width: () => number = () => 300,
	) {
		this.events = events;
		this.normalOpacity = normalOpacity;
		this.doFadeout = doFadeout;
		this.doSlideout = doSlideout;
		this.timer = timer;
		this.width = width;
	}

	startExpiration(): void {
		if (this.closed) return;
		if (this.expireId === null && this.expireTimeout > 0 && this.urgency !== Urgency.Critical) {
			// the browser is composited, so reserve the upstream fade interval.
			const timeout = this.expireTimeout > fadeTime ? this.expireTimeout - fadeTime : fadeTime;
			this.expireId = this.timer.set(() => this.expire(), timeout);
		}
		this.setOpacity(this.normalOpacity);
	}

	realize(): void {
		this.realized = true;
		this.startExpiration();
	}

	dispose(): void {
		this.closed = true;
		this.cancelExpiration();
		this.resetFadeAndSlide();
	}

	private cancelExpiration(): void {
		if (this.expireId !== null) this.timer.clear(this.expireId);
		this.expireId = null;
	}

	enterLeave(): void {
		if (this.closed) return;
		if (this.expireId === null) this.startExpiration();
		this.mouseHover = false;
	}

	motionNotify(): void {
		if (this.closed) return;
		if (this.expireTimeout !== 0) {
			this.cancelExpiration();
			this.resetFadeAndSlide();
		}
		if (!this.mouseHover) {
			this.setOpacity(1);
			this.mouseHover = true;
		}
	}

	buttonRelease(): void {
		this.close(CloseReason.Dismissed);
	}

	private expire(): void {
		this.expireId = null;
		if (this.doFadeout || this.doSlideout) {
			if (this.fadeId === null) this.scheduleFade();
		} else {
			this.close(CloseReason.Expired);
		}
	}

	private scheduleFade(): void {
		this.fadeId = this.timer.set(() => this.fadeTimeout(), this.doSlideout ? fadeChangeTimeout / 2 : fadeChangeTimeout);
	}

	private fadeTimeout(): void {
		this.fadeId = null;
		let done = !this.doFadeout && !this.doSlideout;
		if (this.doSlideout) {
			this.slidePixels += 10;
			this.events.slide(this.slidePixels);
			done = this.slidePixels >= this.width();
		}
		if (this.doFadeout) {
			this.setOpacity(Math.max(0, this.opacity - this.normalOpacity / (fadeTime / fadeChangeTimeout)));
			if (this.opacity <= 0.0001) done = true;
		}
		if (done) this.close(CloseReason.Expired);
		else this.scheduleFade();
	}

	private resetFadeAndSlide(): void {
		if (this.fadeId !== null) this.timer.clear(this.fadeId);
		this.fadeId = null;
		if (this.slidePixels !== 0) {
			this.slidePixels = 0;
			this.events.slide(0);
		}
	}

	buttonClicked(action: string): void {
		if (this.closed) return;
		this.events.actionInvoked(action);
		this.close(CloseReason.Dismissed);
	}

	setExpireTimeout(expireTimeout: number): void {
		this.expireTimeout = expireTimeout >= 0 ? expireTimeout : defaultExpireTimeout;
		if (this.realized) {
			this.cancelExpiration();
			this.resetFadeAndSlide();
			this.startExpiration();
		}
	}

	setUrgency(urgency: Urgency): void {
		if (this.urgency !== urgency) {
			const wasCritical = this.urgency === Urgency.Critical;
			this.urgency = urgency;
			if (wasCritical && this.expireId === null && this.fadeId === null && this.realized) {
				this.startExpiration();
			}
			if (urgency === Urgency.Critical) {
				this.cancelExpiration();
				this.resetFadeAndSlide();
			}
		}
	}

	private setOpacity(value: number): void {
		this.opacity = value;
		this.events.opacity(value);
	}

	close(reason: CloseReason): void {
		if (this.closed) return;
		this.dispose();
		this.events.closed(reason);
	}
}

export function translateGeometry(rectangle: Rectangle, workarea: Rectangle, location: number, ltr = true): Rectangle {
	const geom = { ...rectangle };
	switch (location) {
		case 0:
			geom.x = workarea.x + rectangle.x;
			geom.y = workarea.y + rectangle.y;
			break;
		case 2:
			geom.x = workarea.x + workarea.width - rectangle.x - rectangle.width;
			geom.y = workarea.y + rectangle.y;
			break;
		case 1:
			geom.x = workarea.x + rectangle.x;
			geom.y = workarea.y + workarea.height - rectangle.y - rectangle.height;
			break;
		case 3:
			geom.x = workarea.x + workarea.width - rectangle.x - rectangle.width;
			geom.y = workarea.y + workarea.height - rectangle.y - rectangle.height;
			break;
		case 4:
		case 5: {
			const halfWidth = Math.floor(workarea.width / 2);
			const isSecondHalf = rectangle.x >= halfWidth;
			if (!isSecondHalf) {
				geom.x = ltr ? workarea.x + halfWidth + rectangle.x :
					workarea.x + workarea.width - rectangle.x - rectangle.width - halfWidth;
			} else {
				geom.x = ltr ? workarea.x + workarea.width - rectangle.x - rectangle.width :
					workarea.x + rectangle.x;
			}
			geom.y = location === 4 ? workarea.y + rectangle.y :
				workarea.y + workarea.height - rectangle.y - rectangle.height;
			break;
		}
		default: throw new RangeError('unknown notification location');
	}
	return geom;
}

export interface BubbleData {
	id: number;
	monitorId: string;
	version: number;
	summary: string;
	body: string | null;
	iconOnly: boolean;
	iconUrl: string | null;
	actions: { id: string; label: string; iconUrl: string | null }[];
	gaugeValue: number;
	gaugeValueSet: boolean;
	urgency: number;
	showTextWithGauge: boolean;
	minWidth: number;
	opacity: number;
	slide: number;
	location: number;
}

export function childVisibility(data: BubbleData) {
	const showText = (!data.gaugeValueSet || data.showTextWithGauge) && !data.iconOnly;
	return {
		summary: !!data.summary && showText,
		body: !!data.body && showText,
		icon: !!data.iconUrl,
		content: !data.iconOnly,
		gauge: data.gaugeValueSet,
		actions: data.actions.length > 0 && !data.gaugeValueSet,
	};
}
