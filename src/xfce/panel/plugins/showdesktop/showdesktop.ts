// xfce4-panel e801d6e2, plugins/showdesktop/showdesktop.c.
// Copyright (c) 2005-2007 Jasper Huijsmans <jasper@xfce.org>.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. X11-only shading omitted. Worker-side toggle,
// hover and drag timers, listening to actual WM state.

export interface ShowDesktopWindowList {
	getShowingDesktop(): boolean;
	showDesktop(show: boolean): Promise<void>;
}

export class ShowDesktopPlugin {
	showOnHover = false;
	showTooltip = true;
	shownOnHover = false;
	active: boolean;
	private enterTimeout: ReturnType<typeof setTimeout> | undefined;
	private dragTimeout: ReturnType<typeof setTimeout> | undefined;
	constructor(private readonly windows: ShowDesktopWindowList, private readonly changed: () => void) {
		this.active = windows.getShowingDesktop();
	}

	updateTooltip(): string | undefined {
		if (!this.showTooltip) return undefined;
		return this.active ? 'Restore the minimized windows' : 'Minimize all open windows and show the desktop';
	}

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

	showDesktopChanged(): void {
		if (this.shownOnHover) return;
		this.active = this.windows.getShowingDesktop();
		this.changed();
	}

	dragLeave(): void {
		clearTimeout(this.dragTimeout);
		this.dragTimeout = undefined;
	}

	dragMotion(): void {
		if (this.dragTimeout === undefined) {
			this.dragTimeout = setTimeout(() => {
				this.dragTimeout = undefined;
				void this.toggled(!this.active).catch((error) => console.error(error));
			}, 500);
		}
	}

	enter(): void {
		if (!this.showOnHover) return;
		if (this.enterTimeout === undefined && !this.active) {
			this.enterTimeout = setTimeout(() => {
				this.enterTimeout = undefined;
				if (!this.active) {
					this.shownOnHover = true;
					void this.windows.showDesktop(true).catch((error) => {
						this.shownOnHover = false;
						this.showDesktopChanged();
						console.error(error);
					});
				}
			}, 500);
		}
	}

	async leave(): Promise<void> {
		if (!this.showOnHover) return;
		clearTimeout(this.enterTimeout);
		this.enterTimeout = undefined;
		if (this.shownOnHover) {
			this.shownOnHover = false;
			await this.windows.showDesktop(false);
		}
	}

	dispose(): void {
		clearTimeout(this.enterTimeout);
		this.dragLeave();
	}
}
