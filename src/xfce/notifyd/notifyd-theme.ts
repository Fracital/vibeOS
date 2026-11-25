// xfce_notify_daemon_set_theme and notify_update_theme_for_window,
// xfce4-notifyd 9031cd94. GTK CSS conversion and asset loading belong to
// the shared vgtk ThemeEngine, not the notification component.

import type { PlatformServices } from '../../vgtk/platform/index.ts';

export interface NotifydThemeEngine {
	loadComponent(theme: string, relativePath: string, scope: string): Promise<string>;
}

// Structural bridge until port-vgtk lands the agreed service interface.
export function getNotifydThemeEngine(services: PlatformServices): NotifydThemeEngine | undefined {
	return (services as PlatformServices & { theme?: NotifydThemeEngine }).theme;
}

export class NotifydTheme {
	private generation = 0;
	private stopped = false;
	private pending: Promise<void> = Promise.resolve();
	private readonly engine: NotifydThemeEngine | undefined;
	private readonly publish: (theme: string, css: string | undefined) => void;
	private readonly reportError: (error: unknown) => void;

	constructor(engine: NotifydThemeEngine | undefined, publish: (theme: string, css: string | undefined) => void, reportError: (error: unknown) => void) {
		this.engine = engine;
		this.publish = publish;
		this.reportError = reportError;
	}

	change(theme: string): Promise<void> {
		const generation = ++this.generation;
		const valid = () => !this.stopped && generation === this.generation;
		this.pending = (async () => {
			if (!this.engine) {
				// Isolated model fixture only. The native descriptor requires
				// an actual ThemeEngine before it can own the bus.
				if (valid()) this.publish(theme, undefined);
				return;
			}
			if (!theme || theme.includes('/') || theme === '.' || theme === '..') {
				if (valid()) this.reportError(Error('Invalid notifyd theme name'));
				return;
			}
			try {
				const css = await this.engine.loadComponent(theme, 'xfce-notify-4.0/gtk.css', 'xfce-notifyd-bubble');
				if (valid()) this.publish(theme, css);
			} catch (error) {
				// Upstream preserves the previously loaded provider on a
				// missing or invalid stylesheet.
				if (valid()) this.reportError(error);
			}
		})();
		return this.pending;
	}

	async ready(): Promise<void> {
		for (;;) {
			const pending = this.pending;
			await pending;
			if (pending === this.pending) return;
		}
	}

	dispose(): void {
		this.stopped = true;
		this.generation++;
	}
}
