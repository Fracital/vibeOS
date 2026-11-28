// xfce4-panel e801d6e2, plugins/showdesktop/showdesktop.c.
// Copyright (c) 2005-2007 Jasper Huijsmans <jasper@xfce.org>.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. Worker side of the toggle button: the hover and drag
// timers and the WM show-desktop state. The view mirrors `active`.

export interface ShowDesktopWindowList {
	getShowingDesktop(): boolean;
	showDesktop(show: boolean): Promise<void>;
}

// DRAG_ACTIVATE_TIMEOUT and HOVER_ACTIVATE_TIMEOUT
export const DRAG_ACTIVATE_TIMEOUT = 500;
export const HOVER_ACTIVATE_TIMEOUT = 500;

export class ShowDesktopPlugin {
	// show_desktop_plugin_init and the G_PARAM_CONSTRUCT defaults
	showOnHover = false;
	showTooltip = true;
	shownOnHover = false;
	// gtk_toggle_button_get_active (plugin->button)
	active: boolean;
	private enterTimeout: ReturnType<typeof setTimeout> | undefined;
	private dragTimeout: ReturnType<typeof setTimeout> | undefined;

	// show_desktop_plugin_screen_changed: the button starts at the WM state,
	// which also sets the tooltip.
	constructor(private readonly windows: ShowDesktopWindowList, private readonly changed: () => void) {
		this.active = windows.getShowingDesktop();
	}

	// show_desktop_plugin_set_property
	setProperty(name: string, value: unknown): void {
		if (name === 'show-on-hover') this.showOnHover = value === true;
		else if (name === 'show-tooltip') {
			this.showTooltip = value !== false;
			this.changed();
		}
	}

	// show_desktop_plugin_get_property
	getProperty(name: string): boolean | undefined {
		if (name === 'show-on-hover') return this.showOnHover;
		if (name === 'show-tooltip') return this.showTooltip;
		return undefined;
	}

	// show_desktop_plugin_construct: panel_properties_bind of the two
	// booleans (an absent property keeps its default)
	construct(properties: Record<string, unknown>): void {
		for (const key of ['show-on-hover', 'show-tooltip'])
			if (typeof properties[key] === 'boolean') this.setProperty(key, properties[key]);
	}

	// show_desktop_plugin_update_tooltip: without a tooltip the atk name
	// stays "Show Desktop" with no description.
	updateTooltip(): string | undefined {
		if (!this.showTooltip) return undefined;
		return this.active ? 'Restore the minimized windows' : 'Minimize all open windows and show the desktop';
	}

	// show_desktop_plugin_toggled
	async toggled(active: boolean): Promise<void> {
		this.shownOnHover = false;
		this.active = active;
		if (active !== this.windows.getShowingDesktop()) {
			try {
				await this.windows.showDesktop(active);
			} catch (error) {
				this.active = this.windows.getShowingDesktop();
				this.changed();
				throw error;
			}
		}
		this.changed();
	}

	// show_desktop_plugin_show_desktop_changed
	showDesktopChanged(): void {
		if (this.shownOnHover) return;
		const showing = this.windows.getShowingDesktop();
		// gtk_toggle_button_set_active emits toggled only on a change, and
		// the toggled handler then finds the WM already in that state.
		if (showing === this.active) return;
		this.active = showing;
		this.changed();
	}

	// show_desktop_plugin_drag_timeout emits clicked on the button
	private dragTimeoutFired(): void {
		this.dragTimeout = undefined;
		void this.toggled(!this.active).catch((error) => console.error(error));
	}

	// show_desktop_plugin_drag_leave
	dragLeave(): void {
		clearTimeout(this.dragTimeout);
		this.dragTimeout = undefined;
	}

	// show_desktop_plugin_drag_motion
	dragMotion(): void {
		if (this.dragTimeout === undefined)
			this.dragTimeout = setTimeout(() => this.dragTimeoutFired(), DRAG_ACTIVATE_TIMEOUT);
	}

	// show_desktop_plugin_enter_timeout
	private enterTimeoutFired(): void {
		if (!this.active) {
			this.shownOnHover = true;
			void this.windows.showDesktop(true).catch((error) => {
				this.shownOnHover = false;
				this.showDesktopChanged();
				console.error(error);
			});
		}
		this.enterTimeout = undefined;
	}

	// show_desktop_plugin_enter
	enter(): void {
		if (!this.showOnHover) return;
		if (this.enterTimeout === undefined && !this.active)
			this.enterTimeout = setTimeout(() => this.enterTimeoutFired(), HOVER_ACTIVATE_TIMEOUT);
	}

	// show_desktop_plugin_leave
	async leave(): Promise<void> {
		if (!this.showOnHover) return;
		const restore = this.shownOnHover;
		this.shownOnHover = false;
		clearTimeout(this.enterTimeout);
		this.enterTimeout = undefined;
		if (restore) await this.windows.showDesktop(false);
	}

	// show_desktop_plugin_remote_event: a boolean sets the WM state
	// directly, anything else clicks the button.
	async remoteEvent(name: string, value: unknown): Promise<boolean> {
		if (name !== 'show') return false;
		if (typeof value === 'boolean') await this.windows.showDesktop(value);
		else await this.toggled(!this.active);
		return true;
	}

	// show_desktop_plugin_free_data
	dispose(): void {
		clearTimeout(this.enterTimeout);
		this.enterTimeout = undefined;
		this.dragLeave();
	}
}
