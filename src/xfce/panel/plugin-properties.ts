// xfce4-panel e801d6e2: separator_plugin_configure_plugin and
// showdesktop_configure, with property validation at the worker boundary.
const b = (initial: boolean) => ({type:'b' as const,initial});
const u = (initial:number,min:number,max:number) => ({type:'u' as const,initial,min,max});
const i = (initial:number,min:number,max:number) => ({type:'i' as const,initial,min,max});
const s = (initial:string) => ({type:'s' as const,initial});
export const pluginProperties = {
	applicationsmenu: {
		'show-generic-names':b(false),'show-menu-icons':b(true),'show-tooltips':b(false),
		'show-button-title':b(true),small:b(false),'button-title':s('Applications'),
		'button-icon':s('org.xfce.panel.applicationsmenu'),'custom-menu':b(false),'custom-menu-file':s(''), 'menu-editor':s('menulibre'),
	},
	directorymenu: {
		'base-directory':s(''),'icon-name':s('folder'),'open-folder':b(true),'open-in-terminal':b(true),
		'new-folder':b(true),'new-document':b(true),'sort-mode':u(0,0,1),'sort-reversed':b(false),
		'file-pattern':s(''),'hidden-files':b(false),
	},
	pager: {rows:u(1,1,50),numbering:b(false),'workspace-scrolling':b(true),'wrap-workspaces':b(false)},
	tasklist: {
		grouping:b(false),'flat-buttons':b(false),'show-labels':b(true),'show-only-minimized':b(false),
		'show-handle':b(true),'show-tooltips':b(true),'sort-order':u(1,0,4),'middle-click':u(0,0,3),
		'window-scrolling':b(true),'monitors-to-include':s('all'),'wrap-windows':b(false),
		'include-all-blinking':b(true),'label-decorations':b(false),
	},
	actions: {appearance:u(1,0,1),'button-title':u(0,0,3),'custom-title':s('Session Menu'),'ask-confirmation':b(true)},
	launcher: {'disable-tooltips':b(false),'move-first':b(false),'show-label':b(false),'arrow-position':u(0,0,5)},
	systray: {'icon-size':i(22,0,64),'single-row':b(false),'square-icons':b(false),'symbolic-icons':b(false),'menu-is-primary':b(false),'hide-new-items':b(false)},
	clock: {
		mode:u(2,0,4),timezone:s(''),'tooltip-format':s('%A %d %B %Y'),'rotate-vertically':b(true),
		command:s(''),'show-week-numbers':b(true),'time-config-tool':s('time-admin'),
		'show-seconds':b(false),'show-military':b(false),'binary-mode':u(0,0,2),'show-inactive':b(true),
		'show-grid':b(false),'show-meridiem':b(true),'flash-separators':b(false),fuzziness:u(0,0,2),
		'digital-layout':u(0,0,3),'digital-date-font':s('Sans Regular 8'),'digital-time-font':s('Sans Regular 8'),
		'digital-date-format':s('%Y-%m-%d'),'digital-time-format':s('%R'),
	},
	separator: {
		style: { type: 'u', initial: 1, min: 0, max: 3 },
		expand: { type: 'b', initial: false },
		size: { type: 'u', initial: 8, min: 1, max: 0xffffffff },
	},
	showdesktop: {
		'show-on-hover': { type: 'b', initial: false },
		'show-tooltip': { type: 'b', initial: true },
	},
	// window_menu_plugin_init: names and all-workspaces start as
	// WINDOWING_IS_X11 (), FALSE on Broadway
	windowmenu: {
		style:u(0,0,2),'workspace-actions':b(false),'workspace-names':b(false),
		'urgentcy-notification':b(true),'all-workspaces':b(false),
	},
} as const;

export type PropertyValue = boolean | number | string;
type PropertySpec = {type: 'b' | 'u' | 'i' | 's'; initial: PropertyValue; min?: number; max?: number};
export function propertySpec(plugin: string, key: string): PropertySpec | undefined {
	const table = pluginProperties as Record<string, Record<string, PropertySpec>>;
	return Object.hasOwn(table, plugin) && Object.hasOwn(table[plugin], key) ? table[plugin][key] : undefined;
}
export function validatePluginProperty(plugin: string, key: string, value: unknown): PropertySpec | undefined {
	const spec = propertySpec(plugin, key);
	if (!spec) return undefined;
	if (spec.type === 'b' && typeof value === 'boolean') return spec;
	if (spec.type === 's' && typeof value === 'string') return spec;
	if ((spec.type === 'u' || spec.type === 'i') && typeof value === 'number' && Number.isInteger(value) && value >= (spec.min ?? 0) && value <= (spec.max ?? 0xffffffff)) return spec;
	return undefined;
}
