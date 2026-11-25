// Required vgtk/libxfce4ui widget contracts not yet exported by vgtk.
// No local DOM substitutes: the integration must supply real shared widgets.
import type { GtkTreeView, GtkWidget } from '../../vgtk/index.ts';
export interface SpinButton extends GtkWidget {
	getValue(): number;
	setValue(value: number): void;
	setRange(min: number, max: number): void;
}
export interface FontButton extends GtkWidget {
	getFontName(): string;
	setFontName(value: string): void;
}
export interface TitlebarLayout extends GtkWidget {
	setLayout(active: string[], hidden: string[]): void;
}
export interface SettingsWidgetExtensions {
	spinButton(min: number, max: number, step: number): SpinButton;
	fontButton(): FontButton;
	// Implements GTK drag source/destination and Cairo insertion indicator.
	titlebarLayout(onChanged: (layout: string) => void): TitlebarLayout;
	editTreeText(tree: GtkTreeView, column: number, edited: (path: number[], text: string) => void): void;
	// XfceShortcutDialog and conflict confirmation, including keyboard grab.
	captureShortcut(action: string): Promise<string | undefined>;
	confirmShortcutConflict(shortcut: string, command: string): Promise<boolean>;
	confirmShortcutReset(): Promise<boolean>;
	monitorImage(): GtkWidget;
}
