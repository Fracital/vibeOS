// xfce4-panel e801d6e2, common/panel-debug.c.
// Copyright (C) 2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. PANEL_DEBUG is read from the panel process environment;
// g_printerr becomes console.error, the worker's stderr.

export enum PanelDebugFlag {
	Yes = 1 << 0,
	Gdb = 1 << 1,
	Valgrind = 1 << 2,
	Application = 1 << 3,
	ApplicationsMenu = 1 << 4,
	BaseWindow = 1 << 5,
	DisplayLayout = 1 << 6,
	External = 1 << 7,
	Main = 1 << 8,
	Module = 1 << 9,
	ModuleFactory = 1 << 10,
	Positioning = 1 << 11,
	Struts = 1 << 12,
	Systray = 1 << 13,
	Tasklist = 1 << 14,
	Pager = 1 << 15,
	Itembar = 1 << 16,
	Clock = 1 << 17,
	Actions = 1 << 18,
}

// panel_debug_keys[]
const panelDebugKeys: readonly [string, PanelDebugFlag][] = [
	['gdb', PanelDebugFlag.Gdb], ['valgrind', PanelDebugFlag.Valgrind],
	['application', PanelDebugFlag.Application], ['applicationsmenu', PanelDebugFlag.ApplicationsMenu],
	['base-window', PanelDebugFlag.BaseWindow], ['display-layout', PanelDebugFlag.DisplayLayout],
	['external', PanelDebugFlag.External], ['main', PanelDebugFlag.Main],
	['module-factory', PanelDebugFlag.ModuleFactory], ['module', PanelDebugFlag.Module],
	['positioning', PanelDebugFlag.Positioning], ['struts', PanelDebugFlag.Struts],
	['systray', PanelDebugFlag.Systray], ['tasklist', PanelDebugFlag.Tasklist],
	['pager', PanelDebugFlag.Pager], ['itembar', PanelDebugFlag.Itembar],
	['clock', PanelDebugFlag.Clock], ['actions', PanelDebugFlag.Actions],
];

let panelDebugFlags = 0;
let inited = false;
let environment: Readonly<Record<string, string>> = {};
let printer: (line: string) => void = line => console.error(line);

// the panel process environment and stderr, set once by the worker
export function panelDebugSetup(env: Readonly<Record<string, string>>, print?: (line: string) => void): void {
	environment = env;
	if (print) printer = print;
	inited = false;
	panelDebugFlags = 0;
}

// g_parse_debug_string: ':', ';', ',', space and tab separate keys; "all"
// enables every key, "help" lists them; keys match ignoring case and _ vs -
export function gParseDebugString(value: string, keys: readonly [string, number][]): number {
	const normalize = (key: string) => key.toLowerCase().replace(/_/g, '-');
	let result = 0, invert = false;
	for (const token of value.split(/[:;, \t]/).map(item => item.trim()).filter(Boolean)) {
		const name = normalize(token);
		if (name === 'all') invert = true;
		else if (name === 'help') printer('Supported debug values: ' + keys.map(([key]) => key).join(' ') + ' all help');
		else for (const [key, flag] of keys) if (normalize(key) === name) result |= flag;
	}
	if (invert) {
		let all = 0;
		for (const [, flag] of keys) all |= flag;
		result = all & ~result;
	}
	return result;
}

// panel_debug_init
function panelDebugInit(): number {
	if (!inited) {
		const value = environment.PANEL_DEBUG;
		if (value !== undefined && value !== '') {
			panelDebugFlags = gParseDebugString(value, panelDebugKeys);
			// always enable (unfiltered) debugging messages
			panelDebugFlags |= PanelDebugFlag.Yes;
			// unset gdb and valgrind in 'all' mode
			if (value.toLowerCase() === 'all') panelDebugFlags &= ~(PanelDebugFlag.Gdb | PanelDebugFlag.Valgrind);
		}
		inited = true;
	}
	return panelDebugFlags;
}

// panel_debug_print
function panelDebugPrint(domain: PanelDebugFlag, message: string): void {
	const domainName = panelDebugKeys.find(([, flag]) => flag === domain)?.[0];
	if (domainName === undefined) throw Error('Unknown panel debug domain ' + domain);
	printer('xfce4-panel(' + domainName + '): ' + message);
}

export function panelDebugHasDomain(domain: PanelDebugFlag): boolean {
	return (panelDebugFlags & domain) !== 0;
}

// panel_debug: the message is preformatted (g_strdup_vprintf)
export function panelDebug(domain: PanelDebugFlag, message: string): void {
	if (domain <= 0) return;
	if (panelDebugInit() === 0) return;
	panelDebugPrint(domain, message);
}

export function panelDebugFiltered(domain: PanelDebugFlag, message: string): void {
	if (domain <= 0) return;
	if ((panelDebugInit() & domain) === 0) return;
	panelDebugPrint(domain, message);
}
