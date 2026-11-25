// xfce4-panel e801d6e2, panel/panel-application.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. Configuration reading portion of load_real only.
// Pending: panel creation, insertion, failure dialog, migration, save,
// preferences, drag/drop and lifecycle. X11 WM wait omitted.

export type PanelConfigValue = boolean | string | number | bigint | (boolean | string | number | bigint)[];
export type PanelProperties = Record<string, PanelConfigValue>;

export interface ConfiguredPlugin {
	id: number;
	name: string | null;
	properties: PanelProperties;
}

export interface ConfiguredPanel {
	id: number;
	properties: PanelProperties;
	plugins: ConfiguredPlugin[];
}

export interface PanelConfiguration {
	panels: ConfiguredPanel[];
	darkMode: boolean;
}

const propertiesBelow = (properties: PanelProperties, base: string): PanelProperties => {
	const result: PanelProperties = {};
	for (const [key, value] of Object.entries(properties)) {
		if (key.startsWith(base + '/')) result[key.slice(base.length + 1)] = value;
	}
	return result;
};

// Extract the same ordered IDs and property paths as load_real.
// Invalid/unsupported plugins are preserved for the eventual failure dialog,
// rather than silently removing the user's existing configuration.
export function loadReal(properties: PanelProperties): PanelConfiguration {
	const panels: ConfiguredPanel[] = [];
	const value = properties['/panels'];
	if (typeof value === 'number' || Array.isArray(value)) {
		const nPanels = Array.isArray(value) ? value.length : value;
		for (let i = 0; i < nPanels; i++) {
			const panelId = Array.isArray(value) ? value[i] : i;
			if (typeof panelId !== 'number' || !Number.isInteger(panelId)) continue;
			const base = '/panels/panel-' + panelId;
			const window: ConfiguredPanel = {
				id: panelId,
				properties: propertiesBelow(properties, base),
				plugins: [],
			};
			panels.push(window);
			const array = properties[base + '/plugin-ids'];
			if (!Array.isArray(array)) continue;
			for (const uniqueId of array) {
				if (typeof uniqueId !== 'number' || !Number.isInteger(uniqueId)) continue;
				const pluginBase = '/plugins/plugin-' + uniqueId;
				const name = properties[pluginBase];
				window.plugins.push({
					id: uniqueId,
					name: uniqueId >= 1 && typeof name === 'string' ? name : null,
					properties: propertiesBelow(properties, pluginBase),
				});
			}
		}
	}
	return { panels, darkMode: properties['/panels/dark-mode'] === true };
}
