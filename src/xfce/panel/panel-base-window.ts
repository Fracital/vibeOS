// xfce4-panel e801d6e2, panel/panel-base-window.c and panel-base-window.h.
// Copyright (C) 2009-2010 Nick Schermer <nick@xfce.org>; GPL-2.0-or-later.
// GObject boilerplate (class_init, get/set_property, finalize) maps to the
// PanelBaseWindow fields, getBaseProperty/setBaseProperty and disposeBase. The
// GtkCssProvider becomes a PanelBackgroundCss description the view applies.

export enum PanelBorders {
	None = 0, Left = 1 << 0, Right = 1 << 1, Top = 1 << 2, Bottom = 1 << 3,
}

export enum PanelBgStyle {
	None, Color, Image,
}

export interface Rgba {
	red: number;
	green: number;
	blue: number;
	alpha: number;
}

export const marchingAntsDashed = 'marching-ants-dashed';
export const marchingAntsDotted = 'marching-ants-dotted';

// the provider contents of panel_base_window_set_background_css: 'base' is
// PANEL_BASE_CSS alone, the other kinds are the rule placed in front of it.
export type PanelBackgroundCss =
	| { kind: 'base' }
	| { kind: 'borders'; top: boolean; right: boolean; bottom: boolean; left: boolean; color: Rgba }
	| { kind: 'color'; color: Rgba }
	| { kind: 'image'; uri: string; scale: number };

export type TimerHandle = ReturnType<typeof setTimeout>;

// external plugins are the only providers panel_base_window_set_plugin_*
// talks to (PANEL_IS_PLUGIN_EXTERNAL); internal plugins are skipped.
export interface PanelPluginExternal {
	setOpacity(opacity: number): void;
	setBackgroundColor(color: Rgba | null): void;
	setBackgroundImage(uri: string | null): void;
}

export interface PanelBaseWindowHost {
	setOpacity(opacity: number): void;
	getOpacity(): number;
	setStyleClass(name: string, enabled: boolean): void;
	hasStyleClass(name: string): boolean;
	// undefined removes the provider (gtk_style_context_remove_provider)
	setBackgroundCss(css: PanelBackgroundCss | undefined): void;
	// gtk_style_context_get (GTK_STYLE_PROPERTY_BACKGROUND_COLOR) without the provider
	themeBackgroundColor(): Rgba;
	queueResize(): void;
	queueDraw(): void;
	// gdk_screen_get_rgba_visual () != NULL and gdk_screen_is_composited ()
	hasRgbaVisual(): boolean;
	screenIsComposited(): boolean;
	scaleFactor(): number;
	// g_get_real_time () in microseconds
	realTime(): number;
	schedule(callback: () => void, delay: number): TimerHandle;
	cancel(handle: TimerHandle): void;
	// gtk_container_foreach over the itembar; undefined when there is no child
	externalPlugins(): Iterable<PanelPluginExternal> | undefined;
	// gtk_layer_is_supported () && panel_window_pointer_is_outside (); absent
	// on Broadway, where gtk_layer_is_supported () is FALSE
	layerPointerIsOutside?(): boolean;
}

export const rgbaEqual = (a: Rgba | undefined, b: Rgba | undefined): boolean =>
	a === b || (a !== undefined && b !== undefined && a.red === b.red && a.green === b.green && a.blue === b.blue && a.alpha === b.alpha);

const clamp = (value: number, low: number, high: number): number =>
	value > high ? high : value < low ? low : value;

// g_ascii_formatd with "%g": six significant digits, trailing zeros removed
export function formatG(value: number): string {
	if (value === 0) return '0';
	const exponent = Math.floor(Math.log10(Math.abs(value)));
	if (exponent < -4 || exponent >= 6) {
		const [mantissa, exp] = value.toExponential(5).split('e');
		const trimmed = mantissa.includes('.') ? mantissa.replace(/\.?0+$/, '') : mantissa;
		const n = Number(exp);
		return trimmed + 'e' + (n < 0 ? '-' : '+') + String(Math.abs(n)).padStart(2, '0');
	}
	const fixed = value.toFixed(Math.max(0, 5 - exponent));
	return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
}

// gdk_rgba_to_string
export function rgbaToString(rgba: Rgba): string {
	const channel = (value: number) => Math.trunc(0.5 + clamp(value, 0, 1) * 255);
	if (rgba.alpha > 0.999) return 'rgb(' + channel(rgba.red) + ',' + channel(rgba.green) + ',' + channel(rgba.blue) + ')';
	return 'rgba(' + channel(rgba.red) + ',' + channel(rgba.green) + ',' + channel(rgba.blue) + ',' + formatG(clamp(rgba.alpha, 0, 1)) + ')';
}

// g_file_new_for_commandline_arg () then g_file_get_uri (): a string with a
// URI scheme stays as it is, a path becomes a canonical file URI escaped like
// g_uri_escape_string with the reserved characters !$&'()*+,;=:@/ allowed.
export function commandlineArgUri(arg: string, cwd = '/'): string {
	if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(arg)) return arg;
	const absolute = arg.startsWith('/') ? arg : cwd.replace(/\/*$/, '/') + arg;
	const parts: string[] = [];
	for (const part of absolute.split('/')) {
		if (part === '' || part === '.') continue;
		if (part === '..') parts.pop();
		else parts.push(part);
	}
	const escape = (part: string) => encodeURIComponent(part)
		.replace(/%(24|26|2B|2C|3B|3D|3A|40)/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
	return 'file:///' + parts.map(escape).join('/');
}

export type PanelBaseProperty = 'enter-opacity' | 'leave-opacity' | 'borders' | 'active' | 'composited' |
	'background-style' | 'background-rgba' | 'background-image';

export class PanelBaseWindow {
	borders = PanelBorders.None;
	isComposited = false;
	enterOpacity = 1.0;
	leaveOpacity = 1.0;
	opacityIsEnter = false;
	backgroundStyle = PanelBgStyle.None;
	backgroundRgba: Rgba | undefined;
	backgroundImage: string | undefined;
	private activeTimeoutId: TimerHandle | undefined;
	private baseDisposed = false;

	// panel_base_window_init
	constructor(protected readonly base: PanelBaseWindowHost) {
		// gtk_window_stick () needs no counterpart: the vibeOS WM keeps DOCK
		// windows on every workspace.
		this.baseScreenChanged();
		base.setStyleClass('panel', true);
		base.setStyleClass('xfce4-panel', true);
	}

	// panel_base_window_scale_factor_changed, connected to notify::scale-factor
	scaleFactorChanged(): void {
		if (this.backgroundStyle === PanelBgStyle.Image && this.backgroundImage !== undefined)
			this.setBackgroundImageCss();
	}

	// panel_base_window_get_property
	getBaseProperty(name: PanelBaseProperty): number | boolean | string | Rgba | null {
		switch (name) {
			case 'enter-opacity': return Math.round(this.enterOpacity * 100.00);
			case 'leave-opacity': return Math.round(this.leaveOpacity * 100.00);
			case 'background-style': return this.backgroundStyle;
			case 'background-rgba': return this.backgroundRgba !== undefined ? { ...this.backgroundRgba } : this.base.themeBackgroundColor();
			case 'background-image': return this.backgroundImage ?? null;
			case 'borders': return this.borders;
			case 'active': return this.activeTimeoutId !== undefined;
			case 'composited': return this.isComposited;
		}
	}

	// panel_base_window_set_property
	setBaseProperty(name: PanelBaseProperty, value: unknown): void {
		switch (name) {
			case 'enter-opacity': {
				const opacity = clamp(Math.trunc(Number(value)), 0, 100) / 100.00;
				if (opacity !== this.enterOpacity) {
					this.enterOpacity = opacity;
					if (this.isComposited && this.opacityIsEnter) {
						this.base.setOpacity(this.enterOpacity);
						this.setPluginData(plugin => this.setPluginEnterOpacity(plugin));
					}
				}
				break;
			}
			case 'leave-opacity': {
				const opacity = clamp(Math.trunc(Number(value)), 0, 100) / 100.00;
				if (opacity !== this.leaveOpacity) {
					this.leaveOpacity = opacity;
					if (this.isComposited && !this.opacityIsEnter) {
						this.base.setOpacity(this.leaveOpacity);
						this.setPluginData(plugin => this.setPluginLeaveOpacity(plugin));
					}
				}
				break;
			}
			case 'background-style': {
				const style = clamp(Math.trunc(Number(value)), PanelBgStyle.None, PanelBgStyle.Image) as PanelBgStyle;
				if (this.backgroundStyle !== style) {
					this.backgroundStyle = style;

					// send information to external plugins
					if (this.backgroundStyle === PanelBgStyle.Image && this.backgroundImage !== undefined) {
						this.setBackgroundImageCss();
						this.setPluginData(plugin => this.setPluginBackgroundImage(plugin));
					} else if (this.backgroundStyle === PanelBgStyle.None) {
						this.resetBackgroundCss();
						this.setPluginData(plugin => this.setPluginBackgroundColor(plugin));
					} else if (this.backgroundStyle === PanelBgStyle.Color && this.backgroundRgba !== undefined) {
						this.setBackgroundColorCss();
						this.setPluginData(plugin => this.setPluginBackgroundColor(plugin));
					}

					// resize to update border size too
					this.base.queueResize();
				}
				break;
			}
			case 'background-rgba':
				this.backgroundRgba = value == null ? undefined : { ...(value as Rgba) };
				if (this.backgroundStyle === PanelBgStyle.Color) {
					this.setBackgroundColorCss();
					this.setPluginData(plugin => this.setPluginBackgroundColor(plugin));
				}
				break;
			case 'background-image':
				// store new uri, built and escaped through a GFile
				this.backgroundImage = typeof value === 'string' ? commandlineArgUri(value) : undefined;
				if (this.backgroundStyle === PanelBgStyle.Image) {
					this.setBackgroundImageCss();
					this.setPluginData(plugin => this.setPluginBackgroundImage(plugin));
				}
				break;
			case 'borders':
				// set new window borders and redraw the widget
				this.setBorders(Number(value) >>> 0);
				break;
			case 'active':
				if (value === true) {
					// start timeout for the marching ants selection
					if (this.activeTimeoutId === undefined) {
						const tick = () => {
							this.activeTimeout();
							this.activeTimeoutId = this.base.schedule(tick, 1000);
						};
						this.activeTimeoutId = this.base.schedule(tick, 1000);
					}
				} else if (this.activeTimeoutId !== undefined) {
					// stop timeout
					this.base.cancel(this.activeTimeoutId);
					this.activeTimeoutDestroyed();
				}

				// queue a draw for first second
				this.base.queueResize();
				break;
			case 'composited':
				// G_PARAM_READABLE only
				break;
		}
	}

	// panel_base_window_finalize
	disposeBase(): void {
		if (this.baseDisposed) return;
		this.baseDisposed = true;

		// stop running marching ants timeout
		if (this.activeTimeoutId !== undefined) {
			this.base.cancel(this.activeTimeoutId);
			this.activeTimeoutDestroyed();
		}

		// release bg colors data
		this.backgroundImage = undefined;
		this.backgroundRgba = undefined;
	}

	// panel_base_window_screen_changed: the rgba visual is set when the screen
	// has one; gdkscreen-broadway.c always has one and is always composited.
	baseScreenChanged(): void {
		if (this.base.hasRgbaVisual()) this.isComposited = this.base.screenIsComposited();
	}

	// panel_base_window_composited_changed. Broadway never emits
	// composited-changed (gdk_broadway_screen_is_composited returns TRUE), so
	// only a host whose compositing state changes reaches this.
	compositedChanged(): boolean {
		const wasComposited = this.isComposited;

		// set new compositing state
		this.isComposited = this.base.screenIsComposited();
		if (this.isComposited === wasComposited) return false;

		if (this.isComposited) {
			this.base.setOpacity(this.leaveOpacity);
			this.setPluginData(plugin => this.setPluginLeaveOpacity(plugin));
		} else {
			// make sure to always disable the leave opacity without compositing
			this.opacityIsEnter = false;
			this.base.setOpacity(1.0);
			this.setPluginData(plugin => this.setPluginLeaveOpacity(plugin));
		}

		// redraw the entire window and invalidate the geometry so the wm notices it
		this.base.queueDraw();
		this.base.queueResize();
		return true;
	}

	// panel_base_window_active_timeout: animate the border a la "marching ants"
	// by cycling between a dashed and dotted border every other second
	private activeTimeout(): boolean {
		if (Math.trunc(this.base.realTime() / 1000000) % 2 === 0) {
			if (this.base.hasStyleClass(marchingAntsDotted)) this.base.setStyleClass(marchingAntsDotted, false);
			this.base.setStyleClass(marchingAntsDashed, true);
		} else {
			if (this.base.hasStyleClass(marchingAntsDashed)) this.base.setStyleClass(marchingAntsDashed, false);
			this.base.setStyleClass(marchingAntsDotted, true);
		}
		this.base.queueDraw();
		return true;
	}

	// panel_base_window_active_timeout_destroyed
	private activeTimeoutDestroyed(): void {
		this.activeTimeoutId = undefined;

		// stop the marching ants
		if (this.base.hasStyleClass(marchingAntsDashed)) this.base.setStyleClass(marchingAntsDashed, false);
		if (this.base.hasStyleClass(marchingAntsDotted)) this.base.setStyleClass(marchingAntsDotted, false);
	}

	// panel_base_window_set_background_color_css
	private setBackgroundColorCss(): void {
		if (this.backgroundRgba === undefined) return;
		this.setBackgroundCss({ kind: 'color', color: { ...this.backgroundRgba } });
	}

	// panel_base_window_set_background_image_css: do not scale the background
	// image with the panel; -gtk-scaled () gets one url per scale step
	private setBackgroundImageCss(): void {
		if (this.backgroundImage === undefined) return;
		this.setBackgroundCss({ kind: 'image', uri: this.backgroundImage, scale: Math.max(1, this.base.scaleFactor()) });
	}

	// panel_base_window_set_background_css
	private setBackgroundCss(css: PanelBackgroundCss): void {
		this.base.setBackgroundCss(undefined);
		this.base.setBackgroundCss(css);
	}

	// panel_base_window_reset_background_css
	resetBackgroundCss(): void {
		this.base.setBackgroundCss(undefined);

		// get the background color of the panel to draw the border
		const background = this.base.themeBackgroundColor();

		// set correct border style depending on panel position and length
		if (this.borders !== PanelBorders.None) {
			this.base.setBackgroundCss({
				kind: 'borders',
				top: (this.borders & PanelBorders.Top) !== 0,
				right: (this.borders & PanelBorders.Right) !== 0,
				bottom: (this.borders & PanelBorders.Bottom) !== 0,
				left: (this.borders & PanelBorders.Left) !== 0,
				color: background,
			});
		} else this.base.setBackgroundCss({ kind: 'base' });
	}

	// panel_base_window_orientation_changed
	orientationChanged(mode: number): void {
		// reset all orientation-related style classes
		for (const name of ['horizontal', 'vertical', 'deskbar'])
			if (this.base.hasStyleClass(name)) this.base.setStyleClass(name, false);

		// apply the appropriate style class
		if (mode === 0) this.base.setStyleClass('horizontal', true);
		else if (mode === 1) this.base.setStyleClass('vertical', true);
		else if (mode === 2) this.base.setStyleClass('deskbar', true);
	}

	// panel_base_window_set_plugin_data
	private setPluginData(func: (plugin: PanelPluginExternal) => void): void {
		const plugins = this.base.externalPlugins();
		if (plugins !== undefined) for (const plugin of plugins) func(plugin);
	}

	// panel_base_window_set_plugin_enter_opacity
	private setPluginEnterOpacity(plugin: PanelPluginExternal): void {
		this.setPluginOpacity(plugin, this.enterOpacity);
	}

	// panel_base_window_set_plugin_leave_opacity
	private setPluginLeaveOpacity(plugin: PanelPluginExternal): void {
		this.setPluginOpacity(plugin, this.isComposited ? this.leaveOpacity : 1.0);
	}

	// panel_base_window_set_plugin_opacity
	private setPluginOpacity(plugin: PanelPluginExternal, opacity: number): void {
		plugin.setOpacity(opacity);
	}

	// panel_base_window_set_plugin_background_color: send null if the style is not a bg color
	private setPluginBackgroundColor(plugin: PanelPluginExternal): void {
		const color = this.backgroundStyle === PanelBgStyle.Color ? this.backgroundRgba ?? null : null;
		plugin.setBackgroundColor(color);
	}

	// panel_base_window_set_plugin_background_image
	private setPluginBackgroundImage(plugin: PanelPluginExternal): void {
		plugin.setBackgroundImage(this.backgroundImage ?? null);
	}

	// panel_base_window_set_borders
	setBorders(borders: PanelBorders): void {
		if (this.borders !== borders) {
			this.borders = borders;
			this.base.queueResize();

			// re-draw the borders if system colors are being used
			if (this.backgroundStyle === PanelBgStyle.None) this.resetBackgroundCss();
		}
	}

	// panel_base_window_get_borders
	getBorders(): PanelBorders {
		// show all borders for the marching ants
		if (this.activeTimeoutId !== undefined)
			return PanelBorders.Top | PanelBorders.Bottom | PanelBorders.Left | PanelBorders.Right;
		if (this.backgroundStyle !== PanelBgStyle.None) return PanelBorders.None;
		return this.borders;
	}

	// panel_base_window_opacity_enter
	opacityEnter(enter: boolean): void {
		if (!this.isComposited) return;

		this.opacityIsEnter = enter;
		if (this.leaveOpacity === this.enterOpacity) return;

		if (enter) {
			this.base.setOpacity(this.enterOpacity);
			this.setPluginData(plugin => this.setPluginEnterOpacity(plugin));
		} else {
			// needs a recheck when the timeout is over on Wayland, see panel_window_pointer_is_outside ()
			if (this.base.layerPointerIsOutside !== undefined && !this.base.layerPointerIsOutside()) return;

			this.base.setOpacity(this.leaveOpacity);
			this.setPluginData(plugin => this.setPluginLeaveOpacity(plugin));
		}
	}

	// panel_base_window_opacity_is_enter
	getOpacityIsEnter(): boolean {
		return this.opacityIsEnter;
	}

	// panel_base_window_is_composited
	getIsComposited(): boolean {
		return this.isComposited;
	}

	// panel_base_window_get_background_style
	getBackgroundStyle(): PanelBgStyle {
		return this.backgroundStyle;
	}

	// panel_base_window_get_background_rgba
	getBackgroundRgba(): Rgba | undefined {
		return this.backgroundRgba;
	}

	// panel_base_window_get_background_image
	getBackgroundImage(): string | undefined {
		return this.backgroundImage;
	}
}
