// xfce4-panel e801d6e2, panel/panel-window.c and panel-base-window.c.
// The PanelWindowHost of panel-window.ts on vgtk: the toplevel is a dock
// mounted through DisplayHost, the Broadway seat grab is pointer capture, the
// struts are DisplayHost.setStrut, and the handle dots are drawn on a canvas
// below the itembar.
import {
	GtkContainer, GtkWidget, GtkMenu, GtkMenuItem, GtkImageMenuItem, GtkCheckMenuItem, GtkSeparator, dragDestSet,
	type DisplayHost, type MonitorInfo,
} from '../../vgtk/index.ts';
import {
	PanelWindow, PanelBorders, nStruts, Strut, shiftMask, controlMask, mod1Mask, superMask,
	type PanelWindowHost, type AutohideWindowHost, type XfwMonitor, type XfwWindow, type Rectangle,
	type PanelButtonEvent, type PanelMenuEntry, type PanelMenuAction, type PanelPluginProvider,
	type PanelWindowProperty, type PanelWindowValue, type PropertyOrigin,
} from './panel-window.ts';
import { rgbaToString, type PanelBackgroundCss, type PanelBaseWindowHost, type PanelPluginExternal, type Rgba, type TimerHandle } from './panel-base-window.ts';
import { PanelItembar, ChildOption } from './panel-itembar.ts';

// panel-base-window.c:PANEL_BASE_CSS, GTK_STYLE_PROVIDER_PRIORITY_APPLICATION.
// gtk_style_context_add_provider affects only the associated widget, not descendants.
// The window provider therefore does not suppress the theme backgrounds on buttons.
// Button providers are installed by the corresponding libxfce4panel constructors.
const panelStyles = new WeakSet<Document>();
function installPanelBaseCss(document: Document): void {
	if (panelStyles.has(document)) return;
	const style = document.createElement('style');
	style.textContent = `
.xfce4-panel.background[data-vgtk-theme-scope] { border-style: solid; border-width: 0; }
.xfce4-panel.background[data-vgtk-theme-scope] .g-button {
	box-sizing: border-box;
}
.xfce4-panel.background[data-vgtk-theme-scope] .g-button.panel-arrow-button {
	padding: 0;
	min-width: 0;
	min-height: 0;
}
/* libxfce4panel/xfce-panel-convenience.c, widget-local application provider. */
.xfce4-panel.background[data-vgtk-theme-scope] .g-button.panel-convenience-button {
	padding: 1px;
	min-width: 16px;
	min-height: 16px;
}
/* Class-based horizontal padding so GtkWidget.measure() requisition clones
   (which strip id attributes) measure the exact rendered button width. */
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-applicationsmenu-button,
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-clock-button,
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-actions-button {
	padding: 0 6px;
	border-radius: 0;
}
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-applicationsmenu-button:hover,
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-clock-button:hover,
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-actions-button:hover {
	background-color: rgba(0, 0, 0, 0.17);
	background-image: none;
}
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-applicationsmenu-button.checked,
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-clock-button.checked,
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-actions-button.checked,
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-mouse-lock-button.checked,
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-mouse-lock-button.active {
	background-color: var(--vgtk-color-theme_selected_bg_color, #5294e2);
	background-image: none;
	color: var(--vgtk-color-theme_selected_fg_color, #ffffff);
}
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-mouse-lock-button {
	padding: 0;
	border-radius: 0;
	display: inline-flex;
	align-items: center;
	justify-content: center;
}
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-mouse-lock-button:hover {
	background-color: rgba(0, 0, 0, 0.17);
	background-image: none;
}
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button#applicationmenu-button > .g-box > .g-label,
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button#applicationmenu-button > .g-box > .g-image,
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button#clock-button > .g-label,
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button#clock-button > .g-image,
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button#actions-button > .g-label,
.xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button#actions-button > .g-image {
	padding-left: 0;
	padding-right: 0;
}
/* Keep workspace pager buttons subtle inside dark panels instead of solid accent blue. */
.xfce4-panel.panel.background[data-vgtk-theme-scope] .pager .g-button {
	padding: 0 6px;
	border-radius: 0;
}
.xfce4-panel.panel.background[data-vgtk-theme-scope] .pager .g-button.checked {
	background-color: rgba(0, 0, 0, 0.28);
	color: #d8dde4;
	box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
}
.xfce4-panel.panel.background[data-vgtk-theme-scope] .pager .g-button.checked:hover {
	background-color: rgba(0, 0, 0, 0.35);
	color: #ffffff;
}
/* Real XFCE tasklist toggle buttons: flat recessed background when active, no blue underline bar. */
.xfce4-panel.panel.background[data-vgtk-theme-scope] .tasklist > .g-button.tasklist-button {
	border-radius: 0;
	padding: 0 4px;
	box-shadow: none;
	border: 1px solid transparent;
}
.xfce4-panel.panel.background[data-vgtk-theme-scope] .tasklist > .g-button.tasklist-button.checked {
	border-radius: 0;
	background-color: rgba(0, 0, 0, 0.30);
	border-color: rgba(0, 0, 0, 0.45);
	box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.28);
}
.xfce4-panel.background[data-vgtk-theme-scope].marching-ants-dashed { border: 1px dashed #ff0000 !important; }
.xfce4-panel.background[data-vgtk-theme-scope].marching-ants-dotted { border: 1px dotted #ff0000 !important; }

/* Windows XP Luna (RedmondXP) authentic taskbar: blue glossy bar, green Start pill,
   blue glossy task buttons, etched vertical grooves, and sky-blue systray/clock tray. */
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] {
	background: linear-gradient(
		to bottom,
		#3168d5 0%,
		#4993e6 8%,
		#2157d7 18%,
		#2663e0 48%,
		#1941a5 92%,
		#15378e 100%
	) !important;
	box-shadow: inset 0 1px 0 #5fa4f4;
	color: #ffffff;
	font-family: Tahoma, "MS Sans Serif", "Open Sans", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	-moz-osx-font-smoothing: unset;
	font-smooth: never;
	text-rendering: optimizeSpeed;
}
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-applicationsmenu-button {
	padding: 0 14px 0 8px;
	border: 1px solid #1e5f1e;
	border-left-width: 0;
	border-radius: 0 10px 10px 0;
	background: linear-gradient(
		to bottom,
		#70c96f 0%,
		#41a841 12%,
		#389c38 50%,
		#298229 88%,
		#1e6e1e 100%
	);
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45), 1px 0 2px rgba(0, 0, 0, 0.3);
	color: #ffffff;
	font-family: "Trebuchet MS", Tahoma, sans-serif;
	font-size: 13px;
	font-weight: 700;
	font-style: italic;
	text-shadow: 1px 1px 1px rgba(0, 0, 0, 0.45);
}
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-applicationsmenu-button:hover {
	background: linear-gradient(
		to bottom,
		#84d682 0%,
		#52ba52 12%,
		#44ac44 50%,
		#349434 88%,
		#267c26 100%
	);
	color: #ffffff;
}
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-applicationsmenu-button:active,
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-applicationsmenu-button.checked {
	background: linear-gradient(
		to bottom,
		#1e6e1e 0%,
		#2b822b 15%,
		#2f8b2f 55%,
		#247224 100%
	);
	box-shadow: inset 1px 1px 2px rgba(0, 0, 0, 0.45);
	color: #ffffff;
}
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .tasklist > .g-button.tasklist-button,
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.group {
	margin: 2px 1px;
	padding: 0 6px;
	border: 1px solid #1a47a8;
	border-radius: 3px;
	background: linear-gradient(
		to bottom,
		#5298f8 0%,
		#3d82f0 15%,
		#377ae8 50%,
		#2b67d4 90%,
		#2457bd 100%
	);
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35);
	color: #ffffff;
	text-shadow: 0 1px 0 rgba(0, 0, 0, 0.25);
}
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .tasklist > .g-button.tasklist-button:hover,
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.group:hover,
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.group.hover_group {
	background: linear-gradient(
		to bottom,
		#68a8ff 0%,
		#5093f8 15%,
		#4688f0 50%,
		#3474df 90%,
		#2b63c8 100%
	);
	color: #ffffff;
}
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .tasklist > .g-button.tasklist-button.checked,
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.group.active_group {
	background: linear-gradient(
		to bottom,
		#18429b 0%,
		#1e52b7 20%,
		#1a49a6 85%,
		#163d8e 100%
	);
	border-color: #0f3078;
	box-shadow: inset 1px 1px 2px rgba(0, 0, 0, 0.45);
	color: #ffffff;
}
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .separator {
	color: transparent;
	background: linear-gradient(
		to right,
		rgba(12, 42, 118, 0.75) 0 1px,
		rgba(110, 175, 255, 0.55) 1px 2px
	) center / 2px 72% no-repeat;
}
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-separator {
	border-left: 1px solid rgba(12, 42, 118, 0.75);
	border-right: 1px solid rgba(110, 175, 255, 0.55);
	background: transparent;
}
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] [id^="systray-"],
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-box:has(> .vo-xfce-systray-external) {
	background: linear-gradient(
		to bottom,
		#16adf0 0%,
		#19b9f3 10%,
		#0e90e6 50%,
		#0d85dc 90%,
		#0a6dc4 100%
	);
	border-left: 1px solid #095bc9;
	box-shadow: inset 1px 0 0 #42c2f7;
}
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-clock-button,
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-actions-button {
	background: linear-gradient(
		to bottom,
		#16adf0 0%,
		#19b9f3 10%,
		#0e90e6 50%,
		#0d85dc 90%,
		#0a6dc4 100%
	);
	border-left: 1px solid #095bc9;
	box-shadow: inset 1px 0 0 #42c2f7;
	color: #ffffff;
	font-family: Tahoma, "MS Sans Serif", sans-serif;
	font-size: 11px;
	text-shadow: 0 1px 0 rgba(0, 0, 0, 0.25);
}
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-clock-button:hover,
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-actions-button:hover {
	background: linear-gradient(
		to bottom,
		#29bcf7 0%,
		#2bc4fa 10%,
		#189ef0 50%,
		#1492e8 90%,
		#0f7cd4 100%
	);
	color: #ffffff;
}
html[data-gtk-theme='RedmondXP'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .pager .g-button {
	color: #ffffff;
}

/* Windows 9x Classic (Redmond) taskbar: classic #c0c0c0 face and beveled buttons. */
html[data-gtk-theme='Redmond'] .xfce4-panel.panel.background[data-vgtk-theme-scope] {
	background: #c0c0c0 !important;
	color: #000000;
	border-top: 1px solid #ffffff;
	font-family: Tahoma, "MS Sans Serif", "Open Sans", sans-serif;
	font-size: 11px;
	-webkit-font-smoothing: none;
	-moz-osx-font-smoothing: unset;
	font-smooth: never;
	text-rendering: optimizeSpeed;
}
html[data-gtk-theme='Redmond'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-applicationsmenu-button {
	padding: 0 8px 0 6px;
	background: #c0c0c0;
	color: #000000;
	font-weight: 700;
	border: 1px solid #404040;
	border-top-color: #ffffff;
	border-left-color: #ffffff;
	box-shadow: inset -1px -1px 0 #808080;
}
html[data-gtk-theme='Redmond'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-applicationsmenu-button.checked,
html[data-gtk-theme='Redmond'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-applicationsmenu-button:active {
	background: #c0c0c0;
	color: #000000;
	border-color: #ffffff;
	border-top-color: #404040;
	border-left-color: #404040;
	box-shadow: inset 1px 1px 0 #808080;
}
html[data-gtk-theme='Redmond'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .tasklist > .g-button.tasklist-button {
	margin: 2px 1px;
	background: #c0c0c0;
	color: #000000;
	border: 1px solid #404040;
	border-top-color: #ffffff;
	border-left-color: #ffffff;
	box-shadow: inset -1px -1px 0 #808080;
}
html[data-gtk-theme='Redmond'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .tasklist > .g-button.tasklist-button.checked {
	background: #dfdfdf;
	color: #000000;
	font-weight: 700;
	border-color: #ffffff;
	border-top-color: #404040;
	border-left-color: #404040;
	box-shadow: inset 1px 1px 0 #808080;
}
html[data-gtk-theme='Redmond'] .xfce4-panel.panel.background[data-vgtk-theme-scope] .g-button.panel-clock-button {
	background: #c0c0c0;
	color: #000000;
	border: 1px solid #ffffff;
	border-top-color: #808080;
	border-left-color: #808080;
}
`;
	document.head.append(style);
	panelStyles.add(document);
}

// gtkcssshade: _gtk_hls_from_rgb, scale lightness and saturation, back to rgb
export function shade(color: Rgba, factor: number): Rgba {
	const { red, green, blue } = color;
	const max = Math.max(red, green, blue), min = Math.min(red, green, blue);
	let h = 0, s = 0, l = (max + min) / 2;
	if (max !== min) {
		const delta = max - min;
		s = l <= 0.5 ? delta / (max + min) : delta / (2 - max - min);
		if (red === max) h = (green - blue) / delta;
		else if (green === max) h = 2 + (blue - red) / delta;
		else h = 4 + (red - green) / delta;
		h *= 60;
		if (h < 0) h += 360;
	}
	l = Math.min(1, Math.max(0, l * factor));
	s = Math.min(1, Math.max(0, s * factor));
	if (s === 0) return { red: l, green: l, blue: l, alpha: color.alpha };
	const m2 = l <= 0.5 ? l * (1 + s) : l + s - l * s, m1 = 2 * l - m2;
	const value = (hue: number): number => {
		while (hue > 360) hue -= 360;
		while (hue < 0) hue += 360;
		if (hue < 60) return m1 + (m2 - m1) * hue / 60;
		if (hue < 180) return m2;
		if (hue < 240) return m1 + (m2 - m1) * (240 - hue) / 60;
		return m1;
	};
	return { red: value(h + 120), green: value(h), blue: value(h - 120), alpha: color.alpha };
}

export function parseCssColor(text: string): Rgba {
	const match = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/.exec(text);
	if (!match) return { red: 0, green: 0, blue: 0, alpha: 0 };
	const alpha = match[4] === undefined ? 1 : match[4].endsWith('%') ? parseFloat(match[4]) / 100 : parseFloat(match[4]);
	return { red: Number(match[1]) / 255, green: Number(match[2]) / 255, blue: Number(match[3]) / 255, alpha };
}

// gtk_css_provider_load_from_data () for the strings of panel-base-window.c,
// as inline style on the toplevel element
function applyBackgroundCss(element: HTMLElement, css: PanelBackgroundCss | undefined, resolveImage: (uri: string) => string | undefined): void {
	const style = element.style;
	for (const name of ['background', 'border-color', 'border-style', 'border-width'])
		style.removeProperty(name);
	if (!css) return;
	switch (css.kind) {
		case 'base':
			break;
		case 'borders': {
			const side = (on: boolean) => on ? 'solid' : 'none';
			style.setProperty('border-style', side(css.top) + ' ' + side(css.right) + ' ' + side(css.bottom) + ' ' + side(css.left));
			style.setProperty('border-width', '1px');
			style.setProperty('border-color', rgbaToString(shade(css.color, 0.7)));
			break;
		}
		case 'color':
			style.setProperty('background', rgbaToString(css.color));
			style.setProperty('border-color', 'transparent');
			break;
		case 'image': {
			// -gtk-scaled (url, url@2x...) with the same file at every scale: the
			// image is drawn at its pixel size divided by the scale
			const url = resolveImage(css.uri);
			if (url) {
				style.setProperty('background', 'url("' + url.replace(/"/g, '%22') + '")');
				if (css.scale > 1) style.setProperty('background-size', 'calc(100% / ' + css.scale + ')');
			}
			style.setProperty('border-color', 'transparent');
			break;
		}
	}
}

export class PanelItembarView extends GtkContainer {
	readonly model = new PanelItembar();
	private readonly items = new Map<number, { widget: GtkWidget; option: ChildOption }>();

	constructor() {
		super({ visible: true }, 'box');
		this.addCssClass('panel-itembar');
		this.element.style.position = 'relative';
	}

	insert(id: number, widget: GtkWidget, option: ChildOption): void {
		if (this.items.has(id)) throw new Error('Duplicate panel plugin ' + id);
		this.items.set(id, { widget, option });
		this.add(widget);
	}

	getWidget(id: number): GtkWidget | undefined { return this.items.get(id)?.widget; }

	// panel_itembar_set_child_expand / _shrink / _small from the provider signals
	setChildOption(id: number, property: 'expand' | 'shrink' | 'small', enable: boolean): void {
		const item = this.items.get(id);
		if (!item) return;
		const option = property === 'expand' ? ChildOption.Expand : property === 'shrink' ? ChildOption.Shrink : ChildOption.Small;
		if ((!enable && item.option === ChildOption.None) || (enable && item.option === option)) return;
		item.option = enable ? option : ChildOption.None;
		this.queueResize();
	}

	// remove every plugin widget before a configuration snapshot re-adds them
	clear(): void {
		for (const { widget } of this.items.values()) widget.destroy();
		this.items.clear();
	}

	measureChildren(): void {
		this.model.children = Array.from(this.items, ([id, { widget, option }]) => {
			const length = this.model.horizontal ? widget.getPreferredWidth() : widget.getPreferredHeight();
			let minimumLength = length.minimum;
			let naturalLength = length.natural;
			if (this.model.horizontal && option === ChildOption.None && widget.element.isConnected) {
				const style = getComputedStyle(widget.element);
				const borderX = (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.borderRightWidth) || 0);
				const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
				const firstChild = widget.element.firstElementChild as HTMLElement | null;
				const contentW = firstChild ? Math.ceil(firstChild.scrollWidth + padX + borderX) : Math.ceil(widget.element.scrollWidth + borderX);
				if (contentW > naturalLength) {
					naturalLength = contentW;
					minimumLength = Math.max(minimumLength, contentW);
				}
			}
			return { id, option, visible: widget.getProperty<boolean>('visible'), minimumLength, naturalLength, row: 0 };
		});
	}

	override getPreferredWidth() { return this.model.getPreferredWidth(); }
	override getPreferredHeight() { return this.model.getPreferredHeight(); }
	override sizeAllocate(rect: { x: number; y: number; width: number; height: number }): void {
		super.sizeAllocate(rect);
		const result = this.model.sizeAllocate({ ...rect, x: 0, y: 0 });
		for (const child of result.children) this.items.get(child.id)?.widget.sizeAllocate(child.rect);
	}
}

export interface PanelWindowCallbacks {
	propertyNotify(property: PanelWindowProperty, value: PanelWindowValue, origin: PropertyOrigin): void;
	menuAction(action: Exclude<PanelMenuAction, 'lock'>): void;
	setPreferDarkTheme(dark: boolean): void;
	// a browser URL for a background-image URI, undefined until it is loaded
	resolveImage?(uri: string): string | undefined;
	// a local drag ("xfce-panel/plugin-name" or "xfce-panel/plugin-widget")
	// dropped on the window at window coordinates x, y
	drop?(type: string, value: string, x: number, y: number): boolean;
	themeScope?: string;
}

const eventState = (event: MouseEvent): number =>
	(event.shiftKey ? shiftMask : 0) | (event.ctrlKey ? controlMask : 0) | (event.altKey ? mod1Mask : 0) | (event.metaKey ? superMask : 0);

// a PanelBaseWindowHost on one dock element
class BaseHost implements PanelBaseWindowHost {
	css: PanelBackgroundCss | undefined;
	constructor(readonly widget: GtkWidget, private readonly scale: () => number, private readonly resolveImage: (uri: string) => string | undefined,
		readonly queueResize: () => void, readonly queueDraw: () => void) {}
	setOpacity(opacity: number): void { this.widget.element.style.opacity = String(opacity); }
	getOpacity(): number { const value = parseFloat(this.widget.element.style.opacity); return Number.isFinite(value) ? value : 1; }
	setStyleClass(name: string, enabled: boolean): void { if (enabled) this.widget.addCssClass(name); else this.widget.removeCssClass(name); }
	hasStyleClass(name: string): boolean { return this.widget.element.classList.contains(name); }
	setBackgroundCss(css: PanelBackgroundCss | undefined): void { this.css = css; this.reapply(); }
	reapply(): void { applyBackgroundCss(this.widget.element, this.css, this.resolveImage); }
	themeBackgroundColor(): Rgba {
		// read without the provider, like gtk_style_context_get after remove_provider
		const element = this.widget.element, saved = element.style.getPropertyValue('background');
		element.style.removeProperty('background');
		const color = parseCssColor(getComputedStyle(element).backgroundColor);
		if (saved) element.style.setProperty('background', saved);
		return color;
	}
	// gdkscreen-broadway.c: an rgba visual and gdk_broadway_screen_is_composited () == TRUE
	hasRgbaVisual(): boolean { return true; }
	screenIsComposited(): boolean { return true; }
	scaleFactor(): number { return this.scale(); }
	realTime(): number { return Date.now() * 1000; }
	schedule(callback: () => void, delay: number): TimerHandle { return setTimeout(callback, delay); }
	cancel(handle: TimerHandle): void { clearTimeout(handle); }
	// the JS port runs every plugin internal; there is no PanelPluginExternal
	externalPlugins(): Iterable<PanelPluginExternal> { return []; }
}

// the XfcePanelWindowHidden toplevel of panel_window_set_autohide_behavior
class AutohideHost extends BaseHost implements AutohideWindowHost {
	private position = { x: 0, y: 0 };
	private size = { width: 1, height: 1 };
	private visible = false;
	constructor(widget: GtkWidget, scale: () => number, resolveImage: (uri: string) => string | undefined, readonly destroy: () => void) {
		super(widget, scale, resolveImage, () => {}, () => {});
	}
	private place(): void { this.widget.sizeAllocate({ ...this.position, ...this.size }); }
	show(): void { this.visible = true; this.widget.setVisible(true); this.place(); }
	hide(): void { this.visible = false; this.widget.setVisible(false); }
	isVisible(): boolean { return this.visible; }
	resize(width: number, height: number): void { this.size = { width, height }; this.place(); }
	move(x: number, y: number): void { this.position = { x, y }; this.place(); }
}

export class PanelWindowView extends GtkContainer implements PanelWindowHost {
	readonly model: PanelWindow;
	readonly itembar = new PanelItembarView();
	// the XfcePanelPluginProvider of each itembar child, keyed by plugin id
	readonly pluginProviders = new Map<number, PanelPluginProvider>();
	private readonly handles = document.createElement('canvas');
	private readonly base: BaseHost;
	private unmount: (() => void) | undefined;
	private monitor: MonitorInfo;
	private position = { x: 0, y: 0 };
	private size = { width: 0, height: 0 };
	private shown = false;
	private hovered = false;
	private pointer: number | null = null;
	private pendingEvent: PointerEvent | undefined;
	private resizeFrame?: number;
	private drawFrame?: number;
	private inRelayout = false;
	private handlesDrawn = false;
	private readonly afterDrawCallbacks: (() => void)[] = [];
	private strutId: string;
	// the itembar allocation in toplevel coordinates, as GTK gives it
	private childRect: Rectangle = { x: 0, y: 0, width: 0, height: 0 };
	private strutSet = false;
	private active: XfwWindow | null = null;
	private readonly requisitionNodes = new Map<Element, string>();
	private readonly requisitionObserver = new ResizeObserver(entries => {
		let changed = false;
		for (const entry of entries) {
			const size = Math.round(entry.contentRect.width) + 'x' + Math.round(entry.contentRect.height);
			const prev = this.requisitionNodes.get(entry.target);
			this.requisitionNodes.set(entry.target, size);
			// First observation after observe() records the baseline size without
			// queueing a redundant relayout immediately after prepareItembar().
			if (prev !== undefined && prev !== '' && prev !== size) changed = true;
		}
		if (changed) this.queueResize();
	});
	private readonly hiddenWindows = new Set<{ widget: GtkWidget; unmount: () => void }>();
	private readonly themeChanged = () => { this.model.styleUpdated(); this.base.reapply(); this.queueResize(); this.queueDraw(); };
	private readonly unsubscribe: () => void;
	private readonly releaseDrop: () => void;

	constructor(
		readonly id: number,
		private readonly display: DisplayHost,
		autohideBlock: number,
		private readonly callbacks: PanelWindowCallbacks,
	) {
		super({ visible: false, name: 'XfcePanelWindow' }, 'window');
		installPanelBaseCss(this.element.ownerDocument);
		this.addCssClass('background');
		if (callbacks.themeScope) this.element.dataset.vgtkThemeScope = callbacks.themeScope;
		this.monitor = display.monitors().find(m => m.primary) ?? display.monitors()[0];
		this.strutId = 'native-panel-' + id;
		this.base = new BaseHost(this, () => this.monitor?.scale ?? 1, uri => callbacks.resolveImage?.(uri), () => this.queueResize(), () => this.queueDraw());
		Object.assign(this.handles.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none' });
		this.element.append(this.handles);
		this.add(this.itembar);
		this.unmount = display.mountDock(this.strutId, this.element, this.monitor.id);
		this.listenEvents();
		// gtk_drag_dest_set (window, drop_targets) of panel_application_new_window
		this.releaseDrop = dragDestSet(this, ['xfce-panel/plugin-name', 'xfce-panel/plugin-widget'],
			drop => callbacks.drop?.(drop.data.type, drop.data.value, Math.trunc(drop.x), Math.trunc(drop.y)) ?? false);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed', this.themeChanged);
		this.model = new PanelWindow(this, id, autohideBlock);
		this.model.styleUpdated();
		let scale = this.monitor.scale;
		this.unsubscribe = display.subscribe(monitors => {
			this.monitor = monitors.find(m => m.id === this.monitor.id) ?? monitors.find(m => m.primary) ?? monitors[0] ?? this.monitor;
			// monitors-changed of the XfwScreen
			if (this.model.screenConnected) this.model.screenLayoutChanged();
			if (this.monitor.scale !== scale) {
				scale = this.monitor.scale;
				this.model.scaleChanged();
			}
		});
	}

	// --- PanelBaseWindowHost
	setOpacity(opacity: number): void { this.base.setOpacity(opacity); }
	getOpacity(): number { return this.base.getOpacity(); }
	setStyleClass(name: string, enabled: boolean): void { this.base.setStyleClass(name, enabled); }
	hasStyleClass(name: string): boolean { return this.base.hasStyleClass(name); }
	setBackgroundCss(css: PanelBackgroundCss | undefined): void { this.base.setBackgroundCss(css); }
	themeBackgroundColor(): Rgba { return this.base.themeBackgroundColor(); }
	hasRgbaVisual(): boolean { return true; }
	screenIsComposited(): boolean { return true; }
	scaleFactor(): number { return this.monitor?.scale ?? 1; }
	realTime(): number { return this.base.realTime(); }
	schedule(callback: () => void, delay: number): TimerHandle { return setTimeout(callback, delay); }
	cancel(handle: TimerHandle): void { clearTimeout(handle); }
	externalPlugins(): Iterable<PanelPluginExternal> { return []; }

	override queueResize(): void {
		if (this.resizeFrame !== undefined) return;
		this.resizeFrame = requestAnimationFrame(() => {
			this.resizeFrame = undefined;
			if (this.element.isConnected) this.relayout();
		});
	}
	queueDraw(): void {
		if (this.drawFrame !== undefined) return;
		this.drawFrame = requestAnimationFrame(() => {
			this.drawFrame = undefined;
			this.drawHandles();
			for (const callback of this.afterDrawCallbacks.splice(0)) callback();
		});
	}

	// background-image URIs resolve asynchronously; re-apply once loaded
	backgroundImageLoaded(): void {
		this.base.reapply();
	}

	// --- PanelWindowHost
	monitors(): XfwMonitor[] {
		return this.display.monitors().map(m => ({ connector: m.id, x: m.x, y: m.y, width: m.width, height: m.height, primary: m.primary }));
	}
	monitorAtPoint(x: number, y: number): XfwMonitor | undefined {
		// gdk_display_get_monitor_at_point: the containing monitor, else the nearest
		const monitors = this.monitors();
		let best: XfwMonitor | undefined, distance = Infinity;
		for (const m of monitors) {
			const dx = x < m.x ? m.x - x : x >= m.x + m.width ? x - (m.x + m.width) + 1 : 0;
			const dy = y < m.y ? m.y - y : y >= m.y + m.height ? y - (m.y + m.height) + 1 : 0;
			const d = dx * dx + dy * dy;
			if (d < distance) { distance = d; best = m; }
		}
		return best;
	}
	screenWidth(): number { return Math.max(0, ...this.display.monitors().map(m => m.x + m.width)); }
	screenHeight(): number { return Math.max(0, ...this.display.monitors().map(m => m.y + m.height)); }
	activeWindow(): XfwWindow | null { return this.active; }
	childPreferredWidth() {
		if (!this.inRelayout) this.prepareItembar();
		return this.itembar.getPreferredWidth();
	}
	childPreferredHeight() {
		if (!this.inRelayout) this.prepareItembar();
		return this.itembar.getPreferredHeight();
	}
	private prepareItembar(): void {
		this.itembar.model.mode = this.model.mode;
		this.observeRequisitions();
		this.itembar.measureChildren();
	}
	allocateChild(rect: Rectangle): void {
		this.childRect = { ...rect };
		// GTK child coordinates are relative to the outer allocation; CSS absolute
		// positioning is relative to the padding box, after the border
		const borders = this.model.getBorders();
		this.itembar.sizeAllocate({ ...rect, x: rect.x - (borders & PanelBorders.Left ? 1 : 0), y: rect.y - (borders & PanelBorders.Top ? 1 : 0) });
	}
	private lastGeometryKey = '';

	setAllocation(width: number, height: number): void {
		if (this.size.width === width && this.size.height === height && this.lastGeometryKey !== '') return;
		this.size = { width, height };
		this.applyGeometry();
	}
	move(x: number, y: number): void {
		if (this.position.x === x && this.position.y === y && this.lastGeometryKey !== '') return;
		this.position = { x, y };
		this.applyGeometry();
	}
	private applyGeometry(): void {
		const borders = this.model?.getBorders() ?? PanelBorders.None;
		const key = `${this.position.x},${this.position.y},${this.size.width},${this.size.height},${borders}`;
		if (key === this.lastGeometryKey) return;
		this.lastGeometryKey = key;
		super.sizeAllocate({ ...this.position, ...this.size });
		// the border widths come from the provider; the getBorders () set is what
		// the size request reserved
		for (const [name, bit] of [['left', PanelBorders.Left], ['right', PanelBorders.Right], ['top', PanelBorders.Top], ['bottom', PanelBorders.Bottom]] as const) {
			const val = borders & bit ? '1px' : '0px';
			if (this.element.style.getPropertyValue('border-' + name + '-width') !== val)
				this.element.style.setProperty('border-' + name + '-width', val);
		}
		this.queueDraw();
	}
	getPosition(): { x: number; y: number } { return { ...this.position }; }
	getSize(): { width: number; height: number } { return { ...this.size }; }
	override show(): void { this.shown = true; super.show(); this.queueResize(); }
	override hide(): void { this.shown = false; super.hide(); }
	isVisible(): boolean { return this.shown; }
	isDrawable(): boolean { return this.shown && this.element.isConnected; }
	grabPointer(_event: PanelButtonEvent): boolean {
		const event = this.pendingEvent;
		if (!event) return false;
		try {
			this.element.setPointerCapture(event.pointerId);
		} catch {
			return false;
		}
		this.pointer = event.pointerId;
		this.element.style.cursor = 'move';
		return true;
	}
	ungrabPointer(): void {
		const pointer = this.pointer;
		this.pointer = null;
		this.element.style.cursor = '';
		if (pointer !== null && this.element.hasPointerCapture(pointer)) this.element.releasePointerCapture(pointer);
	}
	createAutohideWindow(styleClass: string): AutohideWindowHost {
		const widget = new GtkWidget({ visible: false, name: 'XfcePanelWindowHidden' }, 'window');
		for (const name of ['background', styleClass]) widget.addCssClass(name);
		if (this.callbacks.themeScope) widget.element.dataset.vgtkThemeScope = this.callbacks.themeScope;
		const unmount = this.display.mountDock(this.strutId + '-hidden', widget.element, this.monitor.id);
		const entry = { widget, unmount };
		this.hiddenWindows.add(entry);
		widget.element.addEventListener('pointerenter', () => this.model.autohideEvent(true));
		widget.element.addEventListener('pointerleave', () => this.model.autohideEvent(false));
		widget.element.addEventListener('dragover', () => this.model.autohideDragMotion());
		widget.element.addEventListener('dragleave', event => {
			if (!(event.relatedTarget instanceof Node && widget.element.contains(event.relatedTarget))) this.model.autohideDragLeave();
		});
		return new AutohideHost(widget, () => this.scaleFactor(), uri => this.callbacks.resolveImage?.(uri),
			() => { this.hiddenWindows.delete(entry); unmount(); widget.destroy(); });
	}
	setStruts(struts: readonly number[]): void {
		const scale = this.scaleFactor();
		const monitor = this.monitor;
		const v = (i: Strut) => (struts[i] ?? 0) / scale;
		let strut: import('../../vgtk/index.ts').DockStrut | undefined;
		if (struts.length === nStruts) {
			if (v(Strut.Top) > 0) strut = { monitorId: monitor.id, edge: 'top', size: v(Strut.Top) - monitor.y, start: v(Strut.TopStartX) - monitor.x, end: v(Strut.TopEndX) + 1 - monitor.x };
			else if (v(Strut.Bottom) > 0) strut = { monitorId: monitor.id, edge: 'bottom', size: v(Strut.Bottom) - (this.screenHeight() - monitor.y - monitor.height), start: v(Strut.BottomStartX) - monitor.x, end: v(Strut.BottomEndX) + 1 - monitor.x };
			else if (v(Strut.Left) > 0) strut = { monitorId: monitor.id, edge: 'left', size: v(Strut.Left) - monitor.x, start: v(Strut.LeftStartY) - monitor.y, end: v(Strut.LeftEndY) + 1 - monitor.y };
			else if (v(Strut.Right) > 0) strut = { monitorId: monitor.id, edge: 'right', size: v(Strut.Right) - (this.screenWidth() - monitor.x - monitor.width), start: v(Strut.RightStartY) - monitor.y, end: v(Strut.RightEndY) + 1 - monitor.y };
		}
		if (strut && strut.size > 0 && strut.end > Math.max(0, strut.start)) {
			this.display.setStrut(this.strutId, { ...strut, start: Math.max(0, strut.start) });
			this.strutSet = true;
		} else if (this.strutSet) {
			this.display.clearStrut(this.strutId);
			this.strutSet = false;
		}
	}
	providers(): Iterable<PanelPluginProvider> { return this.pluginProviders.values(); }
	propertyNotify(property: PanelWindowProperty, value: PanelWindowValue, origin: PropertyOrigin): void {
		if (property === 'mode') this.itembar.model.mode = Number(value);
		this.callbacks.propertyNotify(property, value, origin);
	}
	popupMenu(entries: PanelMenuEntry[], event: PanelButtonEvent, activate: (action: PanelMenuAction, active?: boolean) => void, deactivate: () => void): void {
		const menu = new GtkMenu({ 'theme-scope': this.callbacks.themeScope });
		// vgtk labels have no mnemonics; the underscores of the C strings are dropped
		const label = (text: string) => text.replace(/_/g, '');
		for (const entry of entries) {
			if (entry.kind === 'separator') menu.append(new GtkSeparator({ visible: true }));
			else if (entry.kind === 'title') menu.append(new GtkMenuItem({ label: entry.label, visible: true, sensitive: false }));
			else if (entry.kind === 'check') {
				const item = new GtkCheckMenuItem({ label: label(entry.label), visible: true, active: entry.active });
				item.connect('toggled', () => activate(entry.action, item.getActive()));
				menu.append(item);
			} else {
				const item = entry.icon ? new GtkImageMenuItem({ label: label(entry.label), 'icon-name': entry.icon, visible: true }) : new GtkMenuItem({ label: label(entry.label), visible: true });
				item.connect('activate', () => activate(entry.action));
				menu.append(item);
			}
		}
		menu.connect('deactivate', () => { deactivate(); queueMicrotask(() => menu.destroy()); });
		menu.popupAtPointer({ clientX: event.xRoot, clientY: event.yRoot, target: this.element });
	}
	menuAction(action: Exclude<PanelMenuAction, 'lock'>): void { this.callbacks.menuAction(action); }
	pointerIsOutside(): boolean { return !this.hovered; }
	// the vgtk theme engine has no GTK style properties, so the
	// -XfcePanelWindow-* values of a theme are not read
	styleProperty(_name: 'popup-delay' | 'popdown-delay' | 'autohide-size'): number | undefined { return undefined; }
	setPreferDarkTheme(dark: boolean): void { this.callbacks.setPreferDarkTheme(dark); }
	afterDraw(callback: () => void): void { this.afterDrawCallbacks.push(callback); this.queueDraw(); }
	idle(callback: () => void): void { setTimeout(callback, 0); }
	present(): void { this.grabFocus(); }

	// the xfw active window, from the worker's window list
	setActiveWindow(info: { id: string; x: number; y: number; width: number; height: number; maximized: boolean } | null): void {
		const geometry = info ? { x: info.x, y: info.y, width: info.width, height: info.height } : undefined;
		const state = info?.maximized ? 1 << 3 : 0;
		if (info === null) {
			if (this.active === null) return;
			this.active = null;
			this.model.activeWindowChanged();
			return;
		}
		if (this.active?.id !== info.id) {
			this.active = { id: info.id, geometry: geometry!, desktop: false, state, monitors: [this.monitor.id] };
			this.model.activeWindowChanged();
			return;
		}
		const previous = { geometry: this.active.geometry, state: this.active.state };
		this.active.geometry = geometry!;
		this.active.state = state;
		this.model.xfwWindowChanged(this.active, previous);
	}

	relayout(): void {
		this.prepareItembar();
		this.inRelayout = true;
		try {
			this.model.layout();
		} finally {
			this.inRelayout = false;
		}
	}

	// panel_window_freeze_autohide / panel_window_thaw_autohide for plugin popups
	freezeAutohide(): void { this.model.freezeAutohide(); }
	thawAutohide(): void { this.model.thawAutohide(); }

	// the itembar allocations panel_itembar_get_drop_index reads, in toplevel
	// coordinates: no-window children of a GtkWindow are allocated relative to it
	itembarLayout(): { allocation: Rectangle; children: { id: number; alloc: Rectangle; row: number }[] } {
		const { x, y } = this.childRect;
		const children = this.itembar.model.children.flatMap(child => child === null || !child.alloc ? []
			: [{ id: child.id, row: child.row, alloc: { ...child.alloc, x: child.alloc.x + x, y: child.alloc.y + y } }]);
		return { allocation: { ...this.childRect }, children };
	}

	// window coordinates of a pointer event, like a drag-motion x and y
	windowPoint(event: { clientX: number; clientY: number }): { x: number; y: number } {
		const rect = this.element.getBoundingClientRect();
		return { x: Math.trunc(event.clientX - rect.left), y: Math.trunc(event.clientY - rect.top) };
	}

	// panel_itembar_set_drop_highlight_item, from the application's drag-motion
	setDropHighlight(index: number): void {
		if (index === this.itembar.model.highlightIndex) return;
		this.itembar.model.setDropHighlightItem(index);
		this.queueResize();
	}

	private observeRequisitions(): void {
		// guest Pango installs natural text widths after the first allocation;
		// follow realized content changes, as GTK queues a new size negotiation
		const current = new Set(this.itembar.element.querySelectorAll('[data-vgtk-pango-text],img'));
		for (const node of [...this.requisitionNodes.keys()]) if (!current.has(node)) {
			this.requisitionObserver.unobserve(node); this.requisitionNodes.delete(node);
		}
		for (const node of current) if (!this.requisitionNodes.has(node)) {
			this.requisitionNodes.set(node, ''); this.requisitionObserver.observe(node);
		}
	}

	// panel_window_draw handles: CAIRO_OPERATOR_SOURCE replaces the pixels, so
	// each rectangle is cleared before it is filled
	private drawHandles(): void {
		const passes = this.model.draw();
		const highlight = this.itembar.model.draw();
		const canvas = this.handles;
		if (!passes.length && !highlight) {
			if (!this.handlesDrawn) return;
			const context = canvas.getContext('2d');
			if (context) {
				context.setTransform(1, 0, 0, 1, 0, 0);
				context.clearRect(0, 0, canvas.width, canvas.height);
			}
			this.handlesDrawn = false;
			return;
		}
		const { width, height } = this.size;
		const ratio = this.scaleFactor();
		const targetW = Math.max(1, Math.round(width * ratio));
		const targetH = Math.max(1, Math.round(height * ratio));
		canvas.style.width = width + 'px';
		canvas.style.height = height + 'px';
		if (canvas.width !== targetW) canvas.width = targetW;
		if (canvas.height !== targetH) canvas.height = targetH;
		const borders = this.model.getBorders();
		canvas.style.left = (borders & PanelBorders.Left ? -1 : 0) + 'px';
		canvas.style.top = (borders & PanelBorders.Top ? -1 : 0) + 'px';
		const context = canvas.getContext('2d');
		if (!context) return;
		context.setTransform(ratio, 0, 0, ratio, 0, 0);
		context.clearRect(0, 0, width, height);
		if (passes.length) {
			const fg = parseCssColor(getComputedStyle(this.element).color);
			for (const pass of passes) {
				context.fillStyle = rgbaToString({ ...fg, alpha: pass.alpha });
				for (const rect of pass.rects) {
					context.clearRect(rect.x, rect.y, rect.width, rect.height);
					context.fillRect(rect.x, rect.y, rect.width, rect.height);
				}
			}
		}
		// panel_itembar_draw: the drop highlight, in itembar coordinates
		if (highlight) {
			context.fillStyle = highlight.color;
			context.fillRect(this.childRect.x + highlight.x, this.childRect.y + highlight.y, highlight.width, highlight.height);
		}
		this.handlesDrawn = true;
	}

	// event->window == the toplevel GdkWindow: the itembar and the handle
	// canvas have no GdkWindow of their own, plugins do
	private onWindow(target: EventTarget | null): boolean {
		return target === this.element || target === this.itembar.element || target === this.handles;
	}

	private buttonEvent(event: PointerEvent): PanelButtonEvent {
		const rect = this.element.getBoundingClientRect();
		return {
			button: event.button === 0 ? 1 : event.button === 1 ? 2 : event.button === 2 ? 3 : event.button + 1,
			press: true, onWindow: this.onWindow(event.target), state: eventState(event), time: Math.trunc(event.timeStamp) || 1,
			x: Math.trunc(event.clientX - rect.left), y: Math.trunc(event.clientY - rect.top),
			xRoot: Math.trunc(event.clientX), yRoot: Math.trunc(event.clientY),
		};
	}

	private listenEvents(): void {
		const element = this.element;
		element.style.touchAction = 'none';
		element.addEventListener('pointerdown', event => {
			if (event.defaultPrevented) return;
			this.pendingEvent = event;
			const handled = this.model.buttonPressEvent(this.buttonEvent(event));
			this.pendingEvent = undefined;
			if (handled) event.preventDefault();
		});
		element.addEventListener('contextmenu', event => {
			if (this.onWindow(event.target)) event.preventDefault();
		});
		element.addEventListener('pointermove', event => {
			if (this.pointer !== null && event.pointerId !== this.pointer) return;
			if (this.pointer === null) {
				if (!this.model.getOpacityIsEnter()) {
					this.model.motionNotifyEvent({ x: 0, y: 0, xRoot: Math.trunc(event.clientX), yRoot: Math.trunc(event.clientY) });
				}
				return;
			}
			const rect = element.getBoundingClientRect();
			this.model.motionNotifyEvent({
				x: Math.trunc(event.clientX - rect.left), y: Math.trunc(event.clientY - rect.top),
				xRoot: Math.trunc(event.clientX), yRoot: Math.trunc(event.clientY),
			});
		});
		const release = (event: PointerEvent) => {
			if (this.pointer === null || event.pointerId !== this.pointer) return;
			this.model.buttonReleaseEvent();
		};
		element.addEventListener('pointerup', release);
		element.addEventListener('lostpointercapture', release);
		element.addEventListener('pointercancel', release);
		element.addEventListener('pointerenter', () => { this.hovered = true; this.model.enterNotifyEvent(); });
		element.addEventListener('pointerleave', () => { this.hovered = false; this.model.leaveNotifyEvent(); });
		element.addEventListener('dragover', () => this.model.dragMotion());
		element.addEventListener('dragleave', event => {
			if (!(event.relatedTarget instanceof Node && element.contains(event.relatedTarget))) this.model.dragLeave();
		});
	}

	override destroy(): void {
		this.requisitionObserver.disconnect(); this.requisitionNodes.clear();
		if (this.resizeFrame !== undefined) cancelAnimationFrame(this.resizeFrame);
		if (this.drawFrame !== undefined) cancelAnimationFrame(this.drawFrame);
		this.unsubscribe();
		this.releaseDrop();
		this.element.ownerDocument.removeEventListener('vgtk:theme-changed', this.themeChanged);
		this.model.dispose();
		for (const hidden of [...this.hiddenWindows]) { hidden.unmount(); hidden.widget.destroy(); }
		this.hiddenWindows.clear();
		if (this.strutSet) this.display.clearStrut(this.strutId);
		this.unmount?.();
		this.unmount = undefined;
		super.destroy();
	}
}
