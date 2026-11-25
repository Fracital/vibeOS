// View-side port of xfce4-notifyd/xfce-notify-window.c, 9031cd94.
// Copyright (c) 2008-2009 Brian Tarricone, 2009 Jerome Guelfucci,
// 2015 Ali Abdallah; GPL-2.0-only, see COPYING.
// GTK construction uses the shared toolkit, not a second widget implementation.

import * as vgtk from '../../vgtk/index.ts';
import { childVisibility, type BubbleData } from './xfce-notify-window.ts';
import type { ViewContext, ViewProgram, ProgramMessage } from '../../vgtk/shell.ts';

// These are the documented widget APIs while their shared implementations
// land. The factory fails explicitly if a required vgtk class is absent.
type Props = Record<string, unknown>;
interface Widget {
	element: HTMLElement;
	setProperty(name: string, value: unknown): void;
	setVisible(visible: boolean): void;
	setSizeRequest(width: number, height: number): void;
	addCssClass(name: string): void;
	connect(name: string, callback: (...args: unknown[]) => unknown): number;
	destroy(): void;
}
interface Container extends Widget {
	add(child: Widget): void;
	getChildren(): Widget[];
}
interface Box extends Container {
	packStart(child: Widget, expand?: boolean, fill?: boolean, padding?: number): void;
	packEnd(child: Widget, expand?: boolean, fill?: boolean, padding?: number): void;
}
interface Label extends Widget {
	setText(value: string): void;
	setMarkup(value: string): void;
}
interface Image extends Widget {
	setFromFile(url: string): void;
}
interface Gauge extends Widget {
	setFraction(value: number): void;
}
type Constructor<T> = new (props?: Props) => T;
export interface NotifyWidgets {
	GtkBox: Constructor<Box>;
	GtkLabel: Constructor<Label>;
	GtkImage: Constructor<Image>;
	GtkButton: Constructor<Container>;
	GtkProgressBar: Constructor<Gauge>;
}

const requiredWidgets = ['GtkBox', 'GtkLabel', 'GtkImage', 'GtkButton', 'GtkProgressBar'] as const;
function sharedWidgets(): NotifyWidgets {
	const toolkit = vgtk as unknown as Partial<NotifyWidgets>;
	for (const name of requiredWidgets) if (typeof toolkit[name] !== 'function') throw new Error('notifyd requires vgtk ' + name);
	return toolkit as NotifyWidgets;
}

const escapeMarkup = (text: string) => text.replace(/[&<>"']/g, c => ({
	'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
}[c]!));

// common/xfce-notify-common.c: xfce_notify_sanitize_markup.
// Use the browser XML parser in place of GMarkupParseContext. Emit only
// the four supported tags, and escape attribute values before setMarkup.
// Links are sent as explicit worker intents; no untrusted browser navigation.
export function sanitizeMarkup(markup: string): string {
	const trimmed = markup.trimStart();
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
			if (href && /^(https?:|mailto:)/i.test(href)) return '<a href="' + escapeMarkup(href) + '">' + inner + '</a>';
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
:where(.xfce-notifyd-bubble) { border-radius: 6px; border-width: 1px; border-color: #ffffff; border-style: solid; }
.xfce-notifyd-bubble .notifyd-summary { font-weight: bold; }
.xfce-notifyd-bubble .notifyd-label:not([hidden]) { overflow-wrap: anywhere; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; }
.xfce-notifyd-bubble .notifyd-summary { -webkit-line-clamp: 1; }
.xfce-notifyd-bubble .notifyd-body { -webkit-line-clamp: 6; }
`;

class Bubble {
	private data: BubbleData;
	private readonly root: Box;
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
	private hovered = false;

	constructor(context: ViewContext, widgets: NotifyWidgets, data: BubbleData) {
		this.context = context;
		this.widgets = widgets;
		this.data = data;
		const display = context.display;
		if (!display) throw new Error('notifyd requires the vgtk popup display host');
		// xfce_notify_window_ensure_widgets
		const padding = 14;
		this.root = new widgets.GtkBox({ orientation: 'vertical', homogeneous: false, spacing: 0, name: 'XfceNotifyWindow' });
		this.root.addCssClass('xfce-notifyd-bubble');
		this.root.addCssClass('g-window');
		this.root.element.style.visibility = 'hidden';
		this.root.element.style.padding = padding + 'px';
		const topHBox = new widgets.GtkBox({ orientation: 'horizontal', homogeneous: false, spacing: 0 });
		this.root.add(topHBox);
		this.iconBox = new widgets.GtkBox({ orientation: 'vertical', 'margin-end': padding });
		topHBox.packStart(this.iconBox, false, true, 0);
		this.icon = new widgets.GtkImage({ 'pixel-size': 48 });
		this.iconBox.add(this.icon);
		this.content = new widgets.GtkBox({ orientation: 'vertical', homogeneous: false });
		topHBox.packStart(this.content, true, true, 0);
		const labelProps = { wrap: true, ellipsize: 'end', halign: 'fill', xalign: 0, valign: 'baseline' };
		this.summary = new widgets.GtkLabel({ ...labelProps, name: 'summary' });
		this.summary.addCssClass('notifyd-label');
		this.summary.addCssClass('notifyd-summary');
		this.content.packStart(this.summary, true, true, 0);
		this.body = new widgets.GtkLabel({ ...labelProps, name: 'body' });
		this.body.addCssClass('notifyd-label');
		this.body.addCssClass('notifyd-body');
		this.content.packStart(this.body, true, true, 0);
		this.gaugeBox = new widgets.GtkBox({ orientation: 'vertical', valign: 'center' });
		this.gauge = new widgets.GtkProgressBar({ fraction: 0 });
		this.gaugeBox.add(this.gauge);
		this.content.packStart(this.gaugeBox, true, true, 0);
		this.buttons = new widgets.GtkBox({ orientation: 'horizontal', spacing: padding / 2, halign: 'end' });
		this.root.packEnd(this.buttons, false, false, 0);

		this.root.element.addEventListener('pointermove', () => {
			if (this.hovered) return;
			this.hovered = true;
			this.intent('motion');
		});
		this.root.element.addEventListener('pointerleave', () => {
			this.hovered = false;
			this.intent('leave');
		});
		this.root.element.addEventListener('pointerup', event => {
			if (!(event.target instanceof Element) || event.target.closest('button,a,.g-button')) return;
			this.intent('dismiss');
		});
		this.root.element.addEventListener('click', event => {
			const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
			if (!anchor) return;
			event.preventDefault();
			event.stopPropagation();
			this.intent('link', { uri: anchor.getAttribute('href') ?? '' });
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
		if (rect.width > 0 && rect.height > 0) this.context.send('measure', {
			id: this.data.id, monitorId: this.data.monitorId, version: this.data.version,
			width: Math.ceil(rect.width), height: Math.ceil(rect.height),
			ltr: getComputedStyle(this.root.element).direction !== 'rtl',
		});
	}

	// xfce_notify_window_set_actions
	private setActions(): void {
		for (const child of this.buttons.getChildren()) child.destroy();
		for (const action of this.data.actions) {
			if (!action.id) break;
			const button = new this.widgets.GtkButton({ 'margin-top': 7, 'tooltip-text': action.label || 'Default Action' });
			if (action.iconUrl) {
				const image = new this.widgets.GtkImage({ 'pixel-size': 16 });
				image.setFromFile(action.iconUrl);
				button.add(image);
			} else {
				const label = new this.widgets.GtkLabel();
				label.setMarkup('<span size="small">' + escapeMarkup(action.label) + '</span>');
				button.add(label);
			}
			button.element.setAttribute('aria-label', action.label || 'Default Action');
			button.connect('clicked', () => this.intent('action', { action: action.id }));
			this.buttons.add(button);
		}
	}

	update(data: BubbleData): void {
		if (data.version < this.data.version) return;
		const versionChanged = data.version !== this.data.version;
		this.data = data;
		if (versionChanged && this.hovered) this.intent('motion');
		this.root.element.style.minWidth = data.minWidth > 0 ? data.minWidth + 'px' : '';
		const monitor = this.context.display?.monitors().find(monitor => monitor.id === data.monitorId);
		const maxChars = monitor ? Math.floor(monitor.width / 30) : 0;
		for (const label of [this.summary, this.body]) label.element.style.maxWidth = maxChars ? maxChars + 'ch' : '';
		this.summary.setText(data.summary);
		this.body.setMarkup(sanitizeMarkup(data.body ?? ''));
		if (data.iconUrl) this.icon.setFromFile(data.iconUrl);
		this.iconBox.setSizeRequest(data.iconOnly && data.iconUrl ? 48 * 4 : -1, -1);
		this.iconBox.setProperty('halign', data.iconOnly ? 'center' : 'start');
		this.gauge.setSizeRequest(data.iconUrl ? 48 * 4 : 120, -1);
		if (data.gaugeValue <= 100) this.gauge.setFraction(data.gaugeValue / 100);
		this.setActions();
		// xfce_notify_window_update_child_visibility
		const visible = childVisibility(data);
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

	position(x: number, y: number): void {
		this.root.element.style.left = x + 'px';
		this.root.element.style.top = y + 'px';
		this.root.element.style.visibility = 'visible';
	}

	opacity(value: number): void {
		this.root.element.style.opacity = String(value);
	}

	slide(pixels: number): void {
		if (this.lastSlide === pixels) return;
		this.lastSlide = pixels;
		const direction = this.data.location === 0 || this.data.location === 1 ? -1 : 1;
		this.root.element.style.transform = 'translateX(' + direction * pixels + 'px)';
	}

	dispose(): void {
		this.observer.disconnect();
		this.unmount();
		this.root.destroy();
	}
}

export function createView(context: ViewContext): ViewProgram {
	return createViewWithWidgets(context, sharedWidgets());
}

export function createViewWithWidgets(context: ViewContext, widgets: NotifyWidgets): ViewProgram {
	if (!context.display) throw new Error('notifyd requires the vgtk popup display host');
	const style = context.root.ownerDocument.createElement('style');
	style.textContent = componentCss;
	context.root.append(style);
	const bubbles = new Map<string, { id: number; monitorId: string; bubble: Bubble }>();
	return {
		receive(message: ProgramMessage) {
			if (!message.payload || typeof message.payload !== 'object' || Array.isArray(message.payload)) return;
			const data = message.payload as Record<string, unknown>;
			if (message.type === 'theme' && typeof data.theme === 'string') {
				// ThemeEngine component sheet integration is pending; no I/O in view.
				context.root.dataset.notifydTheme = data.theme;
				return;
			}
			if (typeof data.id !== 'number') return;
			const key = data.id + ':' + data.monitorId;
			if (message.type === 'bubble' && typeof data.monitorId === 'string') {
				const snapshot = data as unknown as BubbleData;
				const previous = bubbles.get(key);
				if (previous) previous.bubble.update(snapshot);
				else bubbles.set(key, { id: data.id, monitorId: data.monitorId, bubble: new Bubble(context, widgets, snapshot) });
			} else if (message.type === 'position' && typeof data.x === 'number' && typeof data.y === 'number') {
				bubbles.get(key)?.bubble.position(data.x, data.y);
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
			for (const { bubble } of bubbles.values()) bubble.dispose();
			bubbles.clear();
			style.remove();
			delete context.root.dataset.notifydTheme;
		},
	};
}
