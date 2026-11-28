// xfce4-panel e801d6e2, libxfce4panel/xfce-panel-plugin-provider.c and .h.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. G_DEFINE_INTERFACE becomes a TypeScript interface; the
// interface vfunc dispatch wrappers keep their upstream names in camelCase.
import type { GObject } from '../../../vgtk/object.ts';
import type { XfcePanelPluginMode, XfceScreenPosition } from './libxfce4panel-enums.ts';

// signals send from the plugin to the panel (possibly through the wrapper)
export enum XfcePanelPluginProviderSignal {
	MovePlugin = 0,
	ExpandPlugin,
	CollapsePlugin,
	SmallPlugin,
	UnsmallPlugin,
	LockPanel,
	UnlockPanel,
	RemovePlugin,
	AddNewItems,
	PanelPreferences,
	PanelLogout,
	PanelAbout,
	PanelHelp,
	ShowConfigure,
	ShowAbout,
	FocusPlugin,
	ShrinkPlugin,
	UnshrinkPlugin,
}

// properties to the plugin; with a value or as an action. The external
// wrapper sends these over D-Bus as integers, so the ordinals are fixed.
export enum XfcePanelPluginProviderPropType {
	SetSize,
	SetIconSize,
	SetDarkMode,
	SetMode,
	SetScreenPosition,
	SetBackgroundAlpha,
	SetNrows,
	SetLocked,
	SetSensitive,
	ActionRemoved,
	ActionSave,
	ActionQuit,
	ActionQuitForRestart,
	ActionBackgroundUnset,
	ActionShowConfigure,
	ActionShowAbout,
	ActionAskRemove,
	EventHidden,
	SetOpacity,
	SetBackgroundColor,
	SetBackgroundImage,
	SetMonitor,
	SetGeometry,
}

// plugin exit values
export enum PluginExit {
	Success = 0,
	Failure,
	ArgumentsFailed,
	PreinitFailed,
	CheckFailed,
	NoProvider,
	NameLost,
	SuccessAndRestart,
}

// argument handling in plugin and wrapper
export enum PluginArgv {
	Argv0 = 0,
	Filename,
	UniqueId,
	SocketId,
	Name,
	DisplayName,
	Comment,
	Arguments,
}

// GValue of a remote event: the D-Bus variant keeps the GType, which
// plugins test with G_VALUE_HOLDS_* before reading the value.
export interface ProviderValue {
	signature: string;
	value: unknown;
}

// struct _XfcePanelPluginProviderInterface. The provider object also emits
// "provider-signal" (VOID__UINT) to the panel.
export interface XfcePanelPluginProvider extends GObject {
	getName(): string | null;
	getUniqueId(): number;
	hiddenEvent(hidden: boolean): void;
	setSize(size: number): void;
	setIconSize(iconSize: number): void;
	setDarkMode(darkMode: boolean): void;
	setMode(mode: XfcePanelPluginMode): void;
	setNrows(rows: number): void;
	setScreenPosition(screenPosition: XfceScreenPosition): void;
	save(): void;
	getShowConfigure(): boolean;
	showConfigure(): void;
	getShowAbout(): boolean;
	showAbout(): void;
	removed(): void;
	remoteEvent?(name: string, value: ProviderValue | null, handle?: { value: number }): boolean;
	setLocked(locked: boolean): void;
	askRemove(): void;
	// gtk_widget_get_toplevel (provider) is a GtkWindow: the plugin is in a
	// complete widget hierarchy (see panel_itembar_unref)
	isInToplevel(): boolean;
}

// xfce_panel_plugin_provider_default_init: installs "provider-signal".
// The JS GObject has no signal registry, so the signal exists by name only.
export const PROVIDER_SIGNAL = 'provider-signal';

export function xfcePanelPluginProviderGetName(provider: XfcePanelPluginProvider): string | null {
	return provider.getName();
}

export function xfcePanelPluginProviderGetUniqueId(provider: XfcePanelPluginProvider): number {
	return provider.getUniqueId();
}

export function xfcePanelPluginProviderEmitHiddenEvent(provider: XfcePanelPluginProvider, hidden: boolean): void {
	provider.hiddenEvent(hidden);
}

export function xfcePanelPluginProviderSetSize(provider: XfcePanelPluginProvider, size: number): void {
	provider.setSize(size);
}

export function xfcePanelPluginProviderSetIconSize(provider: XfcePanelPluginProvider, iconSize: number): void {
	provider.setIconSize(iconSize);
}

export function xfcePanelPluginProviderSetDarkMode(provider: XfcePanelPluginProvider, darkMode: boolean): void {
	provider.setDarkMode(darkMode);
}

export function xfcePanelPluginProviderSetMode(provider: XfcePanelPluginProvider, mode: XfcePanelPluginMode): void {
	provider.setMode(mode);
}

export function xfcePanelPluginProviderSetNrows(provider: XfcePanelPluginProvider, rows: number): void {
	provider.setNrows(rows);
}

export function xfcePanelPluginProviderSetScreenPosition(provider: XfcePanelPluginProvider, screenPosition: XfceScreenPosition): void {
	provider.setScreenPosition(screenPosition);
}

export function xfcePanelPluginProviderSave(provider: XfcePanelPluginProvider): void {
	provider.save();
}

export function xfcePanelPluginProviderEmitSignal(provider: XfcePanelPluginProvider, providerSignal: XfcePanelPluginProviderSignal): void {
	// emit the signal only if the plugin is in a complete widget hierarchy (see
	// in particular panel_itembar_unref())
	if (provider.isInToplevel()) provider.emit(PROVIDER_SIGNAL, providerSignal);
}

export function xfcePanelPluginProviderGetShowConfigure(provider: XfcePanelPluginProvider): boolean {
	return provider.getShowConfigure();
}

export function xfcePanelPluginProviderShowConfigure(provider: XfcePanelPluginProvider): void {
	provider.showConfigure();
}

export function xfcePanelPluginProviderGetShowAbout(provider: XfcePanelPluginProvider): boolean {
	return provider.getShowAbout();
}

export function xfcePanelPluginProviderShowAbout(provider: XfcePanelPluginProvider): void {
	provider.showAbout();
}

export function xfcePanelPluginProviderRemoved(provider: XfcePanelPluginProvider): void {
	provider.removed();
}

export function xfcePanelPluginProviderRemoteEvent(provider: XfcePanelPluginProvider, name: string, value: ProviderValue | null, handle?: { value: number }): boolean {
	let realValue = value;
	if (provider.remoteEvent !== undefined) {
		// xfce4-panel --plugin-event=plugin:name without a type sends the
		// uchar '\0' placeholder, which means "no value"
		if (realValue !== null && realValue.signature === 'y' && Number(realValue.value) === 0) realValue = null;
		return provider.remoteEvent(name, realValue, handle);
	}
	return false;
}

export function xfcePanelPluginProviderSetLocked(provider: XfcePanelPluginProvider, locked: boolean): void {
	provider.setLocked(locked);
}

export function xfcePanelPluginProviderAskRemove(provider: XfcePanelPluginProvider): void {
	provider.askRemove();
}

// The panel side of "provider-signal" is panel_application_plugin_provider_signal
// (panel-application.c:686). Each case is a callback here so the panel core
// owns the bodies; a missing callback means the panel has no hook for it yet.
export interface PanelProviderCallbacks {
	movePlugin?(provider: XfcePanelPluginProvider): void;
	setExpand?(provider: XfcePanelPluginProvider, expand: boolean): void;
	setShrink?(provider: XfcePanelPluginProvider, shrink: boolean): void;
	setSmall?(provider: XfcePanelPluginProvider, small: boolean): void;
	lockPanel?(provider: XfcePanelPluginProvider): void;
	unlockPanel?(provider: XfcePanelPluginProvider): void;
	removePlugin?(provider: XfcePanelPluginProvider): void;
	addNewItems?(provider: XfcePanelPluginProvider): void;
	panelPreferences?(provider: XfcePanelPluginProvider): void;
	panelLogout?(provider: XfcePanelPluginProvider): void;
	panelAbout?(provider: XfcePanelPluginProvider): void;
	panelHelp?(provider: XfcePanelPluginProvider): void;
	focusPlugin?(provider: XfcePanelPluginProvider): void;
	unhandled?(provider: XfcePanelPluginProvider, providerSignal: XfcePanelPluginProviderSignal): void;
}

// Returns whether a callback handled the signal. SHOW_CONFIGURE and
// SHOW_ABOUT are ignored by the panel for internal plugins (only the
// external wrapper uses them), so they count as handled.
export function dispatchProviderSignal(provider: XfcePanelPluginProvider, providerSignal: XfcePanelPluginProviderSignal, callbacks: PanelProviderCallbacks): boolean {
	const call = (callback: ((provider: XfcePanelPluginProvider) => void) | undefined): boolean => {
		if (!callback) return false;
		callback.call(callbacks, provider);
		return true;
	};
	const flag = (callback: ((provider: XfcePanelPluginProvider, value: boolean) => void) | undefined, value: boolean): boolean => {
		if (!callback) return false;
		callback.call(callbacks, provider, value);
		return true;
	};
	let handled: boolean;
	switch (providerSignal) {
		case XfcePanelPluginProviderSignal.MovePlugin: handled = call(callbacks.movePlugin); break;
		case XfcePanelPluginProviderSignal.ExpandPlugin:
		case XfcePanelPluginProviderSignal.CollapsePlugin:
			handled = flag(callbacks.setExpand, providerSignal === XfcePanelPluginProviderSignal.ExpandPlugin); break;
		case XfcePanelPluginProviderSignal.ShrinkPlugin:
		case XfcePanelPluginProviderSignal.UnshrinkPlugin:
			handled = flag(callbacks.setShrink, providerSignal === XfcePanelPluginProviderSignal.ShrinkPlugin); break;
		case XfcePanelPluginProviderSignal.SmallPlugin:
		case XfcePanelPluginProviderSignal.UnsmallPlugin:
			handled = flag(callbacks.setSmall, providerSignal === XfcePanelPluginProviderSignal.SmallPlugin); break;
		case XfcePanelPluginProviderSignal.LockPanel: handled = call(callbacks.lockPanel); break;
		case XfcePanelPluginProviderSignal.UnlockPanel: handled = call(callbacks.unlockPanel); break;
		case XfcePanelPluginProviderSignal.RemovePlugin: handled = call(callbacks.removePlugin); break;
		case XfcePanelPluginProviderSignal.AddNewItems: handled = call(callbacks.addNewItems); break;
		case XfcePanelPluginProviderSignal.PanelPreferences: handled = call(callbacks.panelPreferences); break;
		case XfcePanelPluginProviderSignal.PanelLogout: handled = call(callbacks.panelLogout); break;
		case XfcePanelPluginProviderSignal.PanelAbout: handled = call(callbacks.panelAbout); break;
		case XfcePanelPluginProviderSignal.PanelHelp: handled = call(callbacks.panelHelp); break;
		case XfcePanelPluginProviderSignal.FocusPlugin: handled = call(callbacks.focusPlugin); break;
		case XfcePanelPluginProviderSignal.ShowConfigure:
		case XfcePanelPluginProviderSignal.ShowAbout:
			return true;
		default:
			console.error('Received unknown provider signal ' + providerSignal);
			return false;
	}
	if (!handled) callbacks.unhandled?.(provider, providerSignal);
	return handled;
}
