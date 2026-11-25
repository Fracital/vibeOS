// Icons and styles of the native apps: upstream GTK 3.24.53 and XFCE programs
// compiled to wasm32 (docs/NATIVE_INTEGRATION.md). Every native program runs
// as a process of the one shared session runtime in /native/session/
// (src/dom/nativeSession.ts, docs/VIBEOS_NATIVE_SESSION.md), and its GTK
// windows are vibeOS windows. The per-app runtimes that each hosted their own
// Broadway display in a window frame are retired (tooling/stage-native.mjs).
import './nativeGtk.css';

export const nativeGtkIcon = 'apps/16/cs-windows.png';
export const nativeSettingsIcon = 'categories/16/preferences-desktop.png';
export const nativeThunarIcon = 'apps/16/system-file-manager.png';
export const nativeMousepadIcon = 'apps/16/accessories-text-editor.png';
export const nativeAppfinderIcon = 'actions/16/system-search.png';
export const nativeNotifydIcon = 'apps/16/cs-notifications.png';
export const nativeTerminalIcon = 'apps/16/utilities-terminal.png';
