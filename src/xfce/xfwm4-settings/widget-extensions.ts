// Shared vgtk/libxfce4ui facilities still pending. No local DOM substitutes.
import type { GtkWidget } from '../../vgtk/index.ts';
export interface TitlebarLayout extends GtkWidget {
	setLayout(active: string[], hidden: string[]): void;
}
export interface SettingsWidgetExtensions {
	// Implements GTK drag source/destination and Cairo insertion indicator.
	titlebarLayout(onChanged: (layout: string) => void): TitlebarLayout;
	// Guest-backed font chooser, never browser or host font enumeration.
	chooseFont(current: string): Promise<string | undefined>;
	// XfceShortcutDialog and conflict confirmation, including keyboard grab.
	captureShortcut(action: string): Promise<string | undefined>;
	confirmShortcutConflict(shortcut: string, command: string): Promise<boolean>;
	confirmShortcutReset(): Promise<boolean>;
}
