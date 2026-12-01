// View-side port of xfce4-notifyd/xfce-notify-window.c, 9031cd94.
// Copyright (c) 2008-2009 Brian Tarricone, 2009 Jerome Guelfucci,
// 2015 Ali Abdallah; GPL-2.0-only, see COPYING.
// GTK construction uses the shared toolkit, not a second widget implementation.

import * as vgtk from '../../vgtk/index.ts';
import { isNotificationLink, positions } from './xfce-notify-common.ts';
import {
	actionTooltip, childVisibility, gaugeWidthRequest, iconImageProperties, nextIconOnlyState, slideDirection,
	type BubbleData, type IconOnlyState,
} from './xfce-notify-window.ts';
import type { ViewContext, ViewProgram, ProgramMessage } from '../../vgtk/shell.ts';

// Use the landed vgtk widget classes directly. Injection is for component
// fixtures only, not a replacement toolkit.
export type NotifyWidgets = Pick<typeof vgtk, 'GtkWindow' | 'GtkBox' | 'GtkLabel' | 'GtkImage' | 'GtkButton' | 'GtkProgressBar'>;
type Box = vgtk.GtkBox;
type Label = vgtk.GtkLabel;
type Image = vgtk.GtkImage;
type Gauge = vgtk.GtkProgressBar;

const escapeMarkup = (text: string) => text.replace(/[&<>"']/g, c => ({
	'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
}[c]!));

// common/xfce-notify-common.c: xfce_notify_sanitize_markup.
// Use the browser XML parser in place of GMarkupParseContext. Emit only
// the four supported tags, and escape attribute values before setMarkup.
// Links are sent as explicit worker intents; no untrusted browser navigation.
export function sanitizeMarkup(markup: string): string {
	// the fallback skips only space, tab, newline and carriage return.
	const trimmed = markup.replace(/^[ \t\n\r]+/, '');
	if (/<!DOCTYPE|<!ENTITY/i.test(markup)) return escapeMarkup(trimmed);
	const xml = new DOMParser().parseFromString(trimmed.startsWith('<markup>') ? markup : '<markup>' + markup + '</markup>', 'application/xml');
	if (xml.documentElement.nodeName !== 'markup' || xml.querySelector('parsererror')) return escapeMarkup(trimmed);
	function walk(node: Node): string {
		if (node.nodeType === 3 || node.nodeType === 4) return escapeMarkup(node.nodeValue ?? '');
		if (node.nodeType !== 1) return '';
		const element = node as Element;
		const inner = Array.from(element.childNodes, walk).join('');
		const name = element.tagName;
		if (name === 'b' || name === 'i' || name === 'u') return '<' + name + '>' + inner + '</' + name + '>';
		if (name === 'a') {
			const href = element.getAttribute('href');
			if (href && isNotificationLink(href)) return '<a href="' + escapeMarkup(href) + '">' + inner + '</a>';
		} else if (name === 'img' && element.hasAttribute('alt')) {
			return ' [' + escapeMarkup(element.getAttribute('alt')!) + '] ' + inner;
		}
		return inner;
	}
	return walk(xml.documentElement);
}

// The upstream Default theme only sets these declarations; the remaining
// colors and fonts come from the shared GTK theme, not a private palette.
const componentCss = `
.xfce-notifyd-bubble { position: absolute; pointer-events: auto; width: max-content; box-sizing: border-box; }
:where(.xfce-notifyd-bubble.keycap) { border-radius: 6px; border-width: 1px; border-color: #ffffff; }
:where(.xfce-notifyd-bubble.keycap .notifyd-summary) { font-weight: bold; }
.xfce-notifyd-bubble.xfce4-notifyd { font-size: initial; }
.xfce-notifyd-bubble .notifyd-label > span { overflow-wrap: anywhere; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; }
.xfce-notifyd-bubble .notifyd-summary > span { -webkit-line-clamp: 1; }
.xfce-notifyd-bubble .notifyd-body > span { -webkit-line-clamp: 6; }
`;

class Bubble {
	private data: BubbleData;
	private readonly root: vgtk.GtkWindow;
	private readonly iconBox: Box;
	private readonly icon: Image;
	private readonly content: Box;
	private readonly summary: Label;
	private readonly body: Label;
	private readonly buttons: Box;
	private readonly gaugeBox: Box;
	private readonly gauge: Gauge;
	private readonly widgets: NotifyWidgets;
	private readonly context: ViewContext;
	private readonly unmount: () => void;
	private readonly observer: ResizeObserver;
	private lastSlide = 0;
	private positionX: number | undefined;
	private positionedWidth = 0;
	// The size last sent to the worker, whose placement answers it.
	private measured: { width: number; height: number } | undefined;
	// xfce_notify_daemon_notify allocates the window at its preferred size
	// before notify_show_windows maps it, so a GTK popup never shows at an
	// interim size. Here the first layout can still grow (an icon decoding,
	// a theme stylesheet or web font arriving), so the bubble stays hidden
	// until its rectangle is stable and placed for that size.
	private mapped = false;
	private mapping = 0;
	private remeasures = 0;
	// the size the worker placed the bubble for (its last position message)
	private placed: { width: number; height: number } | undefined;
	private disposed = false;
	// motion_notify cancels expiry on every pointer motion. An update restarts
	// the timer, so the next motion after a new version must be sent again.
	private motionSent = false;
	private iconOnly: IconOnlyState | undefined;

	constructor(context: ViewContext, widgets: NotifyWidgets, data: BubbleData, theme: string) {
		this.context = context;
		this.widgets = widgets;
		this.data = data;
		const display = context.display;
		if (!display) throw new Error('notifyd requires the vgtk popup display host');
		// xfce_notify_window_ensure_widgets
		const padding = 14;
		this.root = new widgets.GtkWindow({ visible: true, decorated: false, resizable: false, 'keep-above': true, name: 'XfceNotifyWindow' });
		this.root.addCssClass('xfce-notifyd-bubble');
		this.root.addCssClass('xfce4-notifyd');
		this.root.addCssClass(positions[data.location] ?? 'top-right');
		this.root.element.setAttribute('role', 'status');
		this.root.element.style.visibility = 'hidden';
		this.setTheme(theme);
		const topVBox = new widgets.GtkBox({ visible: true, orientation: 'vertical', homogeneous: false, spacing: 0 });
		topVBox.element.style.padding = padding + 'px';
		this.root.add(topVBox);
		const topHBox = new widgets.GtkBox({ visible: true, orientation: 'horizontal', homogeneous: false, spacing: 0 });
		topVBox.add(topHBox);
		this.iconBox = new widgets.GtkBox({ visible: true, orientation: 'vertical', 'margin-end': padding });
		topHBox.packStart(this.iconBox, false, true, 0);
		this.icon = new widgets.GtkImage({ visible: true, 'pixel-size': 48 });
		this.iconBox.add(this.icon);
		this.content = new widgets.GtkBox({ visible: true, orientation: 'vertical', homogeneous: false });
		topHBox.packStart(this.content, true, true, 0);
		const labelProps = { visible: true, wrap: true, ellipsize: 'end', halign: 'fill', xalign: 0, valign: 'baseline' };
		this.summary = new widgets.GtkLabel({ ...labelProps, name: 'summary' });
		this.summary.addCssClass('notifyd-label');
		this.summary.addCssClass('notifyd-summary');
		this.content.packStart(this.summary, true, true, 0);
		this.body = new widgets.GtkLabel({ ...labelProps, name: 'body' });
		this.body.addCssClass('notifyd-label');
		this.body.addCssClass('notifyd-body');
		this.content.packStart(this.body, true, true, 0);
		this.gaugeBox = new widgets.GtkBox({ visible: true, orientation: 'vertical', valign: 'center' });
		this.gauge = new widgets.GtkProgressBar({ visible: true, fraction: 0 });
		this.gaugeBox.add(this.gauge);
		this.content.packStart(this.gaugeBox, true, true, 0);
		this.buttons = new widgets.GtkBox({ visible: true, orientation: 'horizontal', spacing: padding / 2, halign: 'end' });
		topVBox.packEnd(this.buttons, false, false, 0);

		this.root.element.addEventListener('pointermove', () => {
			if (this.motionSent) return;
			this.motionSent = true;
			this.intent('motion');
		});
		this.root.element.addEventListener('pointerleave', () => {
			this.motionSent = false;
			this.intent('leave');
		});
		this.root.element.addEventListener('pointerup', event => {
			if (!(event.target instanceof Element) || event.target.closest('button,a,.g-button')) return;
			this.intent('dismiss');
		});
		this.body.connect('activate-link', (_, uri) => {
			if (typeof uri === 'string' && isNotificationLink(uri)) this.intent('link', { uri });
			return true;
		});
		this.update(data);
		this.unmount = display.mountPopup('notifyd:' + data.id + ':' + data.monitorId, this.root.element, data.monitorId);
		this.observer = new ResizeObserver(() => this.measure());
		this.observer.observe(this.root.element);
		this.measure();
	}

	private intent(type: string, extra: Record<string, string> = {}): void {
		this.context.send(type, { id: this.data.id, monitorId: this.data.monitorId, version: this.data.version, ...extra });
	}

	private measure(): void {
		const rect = this.root.element.getBoundingClientRect();
		if (rect.width > 0 && rect.height > 0) {
			this.measured = { width: Math.ceil(rect.width), height: Math.ceil(rect.height) };
			this.context.send('measure', {
				id: this.data.id, monitorId: this.data.monitorId, version: this.data.version,
				...this.measured, ltr: getComputedStyle(this.root.element).direction !== 'rtl',
			});
		}
	}

	// Resolves once every image in the bubble has loaded or failed, or after
	// LIMIT ms: a missing icon must not keep the popup hidden.
	private imagesReady(limit = 1000): Promise<void> {
		const pending = [...this.root.element.querySelectorAll('img')].filter(img => img.getAttribute('src') && !img.complete);
		if (!pending.length) return Promise.resolve();
		return new Promise(resolve => {
			const timer = setTimeout(resolve, limit);
			let left = pending.length;
			const done = () => { if (--left === 0) { clearTimeout(timer); resolve(); } };
			for (const img of pending) {
				img.addEventListener('load', done, { once: true });
				img.addEventListener('error', done, { once: true });
			}
		});
	}

	private frame(): Promise<void> {
		const view = this.root.element.ownerDocument.defaultView;
		return new Promise(resolve => view?.requestAnimationFrame ? view.requestAnimationFrame(() => resolve()) : setTimeout(resolve, 16));
	}

	// Maps the bubble at the position the worker gave, when that position
	// was computed for the bubble's current, settled size. A size that moved
	// since the last measure is measured again, and the worker's new position
	// maps it.
	private async mapWhenSettled(): Promise<void> {
		const token = ++this.mapping;
		await this.imagesReady();
		const fonts = this.root.element.ownerDocument.fonts;
		if (fonts && fonts.status !== 'loaded') await Promise.race([fonts.ready, new Promise(resolve => setTimeout(resolve, 1000))]);
		await this.frame();
		await this.frame();
		if (token !== this.mapping || this.disposed || this.mapped) return;
		const rect = this.root.element.getBoundingClientRect();
		const width = Math.ceil(rect.width), height = Math.ceil(rect.height);
		const stale = (size: { width: number; height: number } | undefined) => !size || size.width !== width || size.height !== height;
		// Up to five rounds: a placement the worker clamps to a small work
		// area never equals the measured size, and must still map.
		if ((stale(this.measured) || stale(this.placed)) && this.remeasures < 5) {
			this.remeasures++;
			if (stale(this.measured)) this.measure();
			// the worker's answer maps it; if none comes, look again
			setTimeout(() => { if (!this.mapped && !this.disposed) void this.mapWhenSettled(); }, 100);
			return;
		}
		this.mapped = true;
		this.root.element.style.visibility = 'visible';
	}

	// xfce_notify_window_set_actions
	private setActions(): void {
		for (const child of this.buttons.getChildren()) child.destroy();
		for (const action of this.data.actions) {
			if (!action.id) break;
			const tooltip = actionTooltip(action);
			const button = new this.widgets.GtkButton({ visible: true, 'margin-top': 7, ...(tooltip === null ? {} : { 'tooltip-text': tooltip }) });
			if (action.iconUrl) {
				const image = new this.widgets.GtkImage({ visible: true, 'pixel-size': 16 });
				image.setFromFile(action.iconUrl);
				button.add(image);
			} else {
				const label = new this.widgets.GtkLabel({ visible: true });
				label.setMarkup('<small>' + escapeMarkup(action.label) + '</small>');
				button.add(label);
			}
			button.element.setAttribute('aria-label', action.label || 'Default Action');
			button.connect('clicked', () => this.intent('action', { action: action.id }));
			this.buttons.add(button);
		}
	}

	setTheme(theme: string): void {
		this.root.element.classList.toggle('keycap', theme === 'Default');
	}

	update(data: BubbleData): void {
		if (data.version < this.data.version) return;
		if (data.version !== this.data.version) this.motionSent = false;
		this.data = data;
		const scale = Math.max(1, Math.round(this.root.element.ownerDocument.defaultView?.devicePixelRatio ?? 1));
		this.iconOnly = nextIconOnlyState(this.iconOnly, data, scale);
		const iconOnlyLayout = this.iconOnly?.layout ?? false;
		this.root.element.style.minWidth = data.minWidth > 0 ? data.minWidth + 'px' : '';
		const monitor = this.context.display?.monitors().find(monitor => monitor.id === data.monitorId);
		const maxChars = monitor ? Math.floor(monitor.width / 30) : 0;
		for (const label of [this.summary, this.body]) label.element.style.maxWidth = maxChars ? maxChars + 'ch' : '';
		this.summary.setText(data.summary);
		this.body.setMarkup(sanitizeMarkup(data.body ?? ''));
		for (const [property, value] of Object.entries(iconImageProperties(data.iconPixbuf, scale))) this.icon.setProperty(property, value);
		this.icon.setFromFile(data.iconUrl ?? '');
		this.iconBox.setSizeRequest(this.iconOnly?.widthRequest ?? -1, -1);
		this.iconBox.setProperty('halign', iconOnlyLayout ? 'center' : 'start');
		this.gauge.setSizeRequest(gaugeWidthRequest, -1);
		if (data.gaugeValue <= 100) this.gauge.setFraction(data.gaugeValue / 100);
		this.setActions();
		// xfce_notify_window_update_child_visibility
		const visible = childVisibility(data, iconOnlyLayout);
		this.summary.setVisible(visible.summary);
		this.body.setVisible(visible.body);
		this.iconBox.setVisible(visible.icon);
		this.content.setVisible(visible.content);
		this.gaugeBox.setVisible(visible.gauge);
		this.buttons.setVisible(visible.actions);
		this.opacity(data.opacity);
		this.slide(data.slide);
		this.measure();
	}

	position(x: number, y: number, width?: number, height?: number): void {
		// a position without a size was placed for the last measure
		this.placed = width !== undefined && height !== undefined ? { width, height } : this.measured;
		this.positionX = x;
		this.positionedWidth = width ?? this.root.element.offsetWidth;
		this.root.element.style.left = x + 'px';
		this.root.element.style.top = y + 'px';
		this.applySlide();
		if (!this.mapped) void this.mapWhenSettled();
	}

	opacity(value: number): void {
		this.root.element.style.opacity = String(value);
	}

	slide(pixels: number): void {
		this.lastSlide = pixels;
		this.applySlide();
	}

	private applySlide(): void {
		const element = this.root.element;
		const direction = slideDirection(this.data.location, getComputedStyle(element).direction !== 'rtl');
		const offset = direction * this.lastSlide;
		element.style.transform = offset ? 'translateX(' + offset + 'px)' : '';
		const monitor = this.context.display?.monitors().find(monitor => monitor.id === this.data.monitorId);
		if (!offset || this.positionX === undefined || !monitor) {
			element.style.clipPath = '';
			return;
		}
		// The upstream window moves to the monitor edge and then draws the
		// content offset inside the original window. Clipping the translated
		// DOM root at the same physical edge produces that visible region.
		const left = Math.max(0, monitor.x - this.positionX - offset);
		const right = Math.max(0, this.positionX + offset + this.positionedWidth - monitor.x - monitor.width);
		element.style.clipPath = 'inset(0px ' + Math.min(right, this.positionedWidth) + 'px 0px ' + Math.min(left, this.positionedWidth) + 'px)';
	}

	dispose(): void {
		this.disposed = true;
		this.observer.disconnect();
		this.unmount();
		this.root.destroy();
	}
}

export function createView(context: ViewContext): ViewProgram {
	return createViewWithWidgets(context, vgtk);
}

export function createViewWithWidgets(context: ViewContext, widgets: NotifyWidgets): ViewProgram {
	if (!context.display) throw new Error('notifyd requires the vgtk popup display host');
	const style = context.root.ownerDocument.createElement('style');
	style.textContent = componentCss;
	context.root.append(style);
	const themeStyle = context.root.ownerDocument.createElement('style');
	context.root.append(themeStyle);
	let theme = 'Default';
	const bubbles = new Map<string, { id: number; monitorId: string; bubble: Bubble }>();
	const audio = new Map<number, HTMLAudioElement>();
	function stopSound(token: number, report?: string): void {
		const player = audio.get(token);
		if (!player) return;
		audio.delete(token);
		player.pause();
		player.removeAttribute('src');
		player.load();
		context.send('sound-ended', { token, error: report ?? null });
	}
	return {
		receive(message: ProgramMessage) {
			if (!message.payload || typeof message.payload !== 'object' || Array.isArray(message.payload)) return;
			const data = message.payload as Record<string, unknown>;
			if (message.type === 'sound' && typeof data.token === 'number' && typeof data.url === 'string') {
				const token = data.token;
				if (audio.has(token)) return;
				const player = new Audio(data.url);
				audio.set(token, player);
				player.addEventListener('ended', () => stopSound(token), { once: true });
				player.addEventListener('error', () => stopSound(token, player.error?.message ?? 'audio load failed'), { once: true });
				void player.play().catch(error => stopSound(token, String(error)));
				return;
			}
			if (message.type === 'sound-stop' && typeof data.token === 'number') {
				stopSound(data.token);
				return;
			}
			if (message.type === 'theme' && typeof data.theme === 'string') {
				theme = data.theme;
				context.root.dataset.notifydTheme = theme;
				themeStyle.textContent = typeof data.css === 'string' ? data.css : '';
				for (const { bubble } of bubbles.values()) bubble.setTheme(theme);
				return;
			}
			// a failed theme change: only popups created from now on follow it.
			if (message.type === 'theme-name' && typeof data.theme === 'string') {
				theme = data.theme;
				return;
			}
			if (typeof data.id !== 'number') return;
			const key = data.id + ':' + data.monitorId;
			if (message.type === 'bubble' && typeof data.monitorId === 'string') {
				const snapshot = data as unknown as BubbleData;
				const previous = bubbles.get(key);
				if (previous) previous.bubble.update(snapshot);
				else bubbles.set(key, { id: data.id, monitorId: data.monitorId, bubble: new Bubble(context, widgets, snapshot, theme) });
			} else if (message.type === 'position' && typeof data.x === 'number' && typeof data.y === 'number') {
				bubbles.get(key)?.bubble.position(data.x, data.y, typeof data.width === 'number' ? data.width : undefined, typeof data.height === 'number' ? data.height : undefined);
			} else {
				for (const [key, entry] of bubbles) {
					if (entry.id !== data.id || (data.monitorId !== undefined && entry.monitorId !== data.monitorId)) continue;
					if (message.type === 'remove') {
						entry.bubble.dispose();
						bubbles.delete(key);
					} else if (message.type === 'opacity' && typeof data.value === 'number') entry.bubble.opacity(data.value);
					else if (message.type === 'slide' && typeof data.pixels === 'number') entry.bubble.slide(data.pixels);
				}
			}
		},
		dispose() {
			for (const token of audio.keys()) stopSound(token);
			for (const { bubble } of bubbles.values()) bubble.dispose();
			bubbles.clear();
			style.remove();
			themeStyle.remove();
			delete context.root.dataset.notifydTheme;
		},
	};
}
