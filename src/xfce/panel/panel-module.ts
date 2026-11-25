// xfce4-panel e801d6e2, panel/panel-module.c and panel-module-factory.c.
// Internal registry only. External module discovery, wrapper executable
// and GModule loading do not apply to the default JS panel.
// Implemented view factories are deliberately distinct from the full scope.
export const defaultPluginNames = [
	'applicationsmenu', 'tasklist', 'separator', 'pager', 'systray',
	'clock', 'actions', 'showdesktop', 'launcher', 'directorymenu',
] as const;

export type DefaultPluginName = typeof defaultPluginNames[number];

export function isDefaultPlugin(name: string | null): name is DefaultPluginName {
	return name !== null && (defaultPluginNames as readonly string[]).includes(name);
}

export const implementedPluginNames = ['separator', 'showdesktop', 'applicationsmenu', 'clock', 'tasklist', 'pager', 'systray', 'actions', 'launcher', 'directorymenu'] as const;
export type ImplementedPluginName = typeof implementedPluginNames[number];
