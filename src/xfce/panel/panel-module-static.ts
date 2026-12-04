// xfce4-panel e801d6e2, panel/panel-module-static.c (vibeOS static-plugins patch).
// GPL-2.0-or-later. The wasm panel links its internal plugins into the program and
// finds them by X-XFCE-Module name. The JS panel runs plugins in-process the same
// way: this table names the modules whose model and view are linked into the JS
// panel worker. Init functions become a constant kind, since a JS plugin is
// constructed by the worker (panel.worker.ts) and not by a GTypeModule.

export type PluginInitKind = 'init' | 'construct';

// static_plugins[] and static_construct_plugins[] of the wasm build, in its order.
// The wasm table is kept so a module the wasm panel runs internally, but the JS
// panel has not ported, is reported as a port gap rather than a missing module.
export const wasmStaticPlugins: Readonly<Record<string, PluginInitKind>> = {
	actions: 'init', applicationsmenu: 'init', clock: 'init', directorymenu: 'init',
	launcher: 'init', pager: 'init', separator: 'init', showdesktop: 'init',
	systray: 'init', tasklist: 'init', windowmenu: 'init', whiskermenu: 'construct',
};

// modules linked into the JS panel; plugin areas add their module here when its
// worker model and view exist
const jsStaticPlugins = new Set<string>([
	'actions', 'applicationsmenu', 'clock', 'directorymenu', 'docklike', 'launcher', 'pager',
	'separator', 'showdesktop', 'systray', 'tasklist', 'windowmenu', 'whiskermenu',
]);

export function registerStaticPlugin(moduleName: string): void {
	jsStaticPlugins.add(moduleName);
}

// panel_module_static_lookup: the init kind of a linked module, or null
export function panelModuleStaticLookup(moduleName: string): PluginInitKind | null {
	if (!jsStaticPlugins.has(moduleName)) return null;
	return wasmStaticPlugins[moduleName] ?? 'init';
}
