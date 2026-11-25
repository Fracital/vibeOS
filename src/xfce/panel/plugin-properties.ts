// xfce4-panel e801d6e2: separator_plugin_configure_plugin and
// showdesktop_configure, with property validation at the worker boundary.
export const pluginProperties = {
	separator: {
		style: { type: 'u', initial: 1, min: 0, max: 3 },
		expand: { type: 'b', initial: false },
		size: { type: 'u', initial: 8, min: 1, max: 0xffffffff },
	},
	showdesktop: {
		'show-on-hover': { type: 'b', initial: false },
		'show-tooltip': { type: 'b', initial: true },
	},
} as const;

export type PropertyValue = boolean | number | string;
type PropertySpec = {type: 'b' | 'u' | 's'; initial: PropertyValue; min?: number; max?: number};
export function propertySpec(plugin: string, key: string): PropertySpec | undefined {
	const table = pluginProperties as Record<string, Record<string, PropertySpec>>;
	return Object.hasOwn(table, plugin) && Object.hasOwn(table[plugin], key) ? table[plugin][key] : undefined;
}
export function validatePluginProperty(plugin: string, key: string, value: unknown): PropertySpec | undefined {
	const spec = propertySpec(plugin, key);
	if (!spec) return undefined;
	if (spec.type === 'b' && typeof value === 'boolean') return spec;
	if (spec.type === 's' && typeof value === 'string') return spec;
	if (spec.type === 'u' && typeof value === 'number' && Number.isInteger(value) && value >= (spec.min ?? 0) && value <= (spec.max ?? 0xffffffff)) return spec;
	return undefined;
}
