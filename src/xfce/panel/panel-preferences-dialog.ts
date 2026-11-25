// xfce4-panel e801d6e2, panel/panel-preferences-dialog.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. Model portion of bindings and selection callbacks.
// Pending: GtkBuilder layout, binding lifecycle, all item actions, chooser
// callbacks, dialogs, and panel/application mutations. X11 embedding omitted.

export const propertyBindings = [
	['mode', 'active'],
	['span-monitors', 'active'],
	['position-locked', 'active'],
	['autohide-behavior', 'active'],
	['enable-struts', 'active'],
	['keep-below', 'active'],
	['size', 'value'],
	['nrows', 'value'],
	['length-adjust', 'active'],
	['enter-opacity', 'value'],
	['leave-opacity', 'value'],
	['composited', 'sensitive'],
	['background-style', 'active'],
	['background-rgba', 'rgba'],
	['icon-size', 'value'],
	['dark-mode', 'active'],
	['border-width', 'value'],
] as const;

export interface OutputRow {
	name: string;
	title: string;
}

export interface OutputSelection {
	rows: OutputRow[];
	active: number;
	visible: boolean;
	spanMonitorsSensitive: boolean;
}

export function bindingsUpdate(
	monitors: readonly { connector: string | null }[],
	outputName: string | null,
	translate: (text: string) => string = (text) => text,
): OutputSelection {
	const rows: OutputRow[] = [];
	let active = -1;
	let visible = true;
	let spanMonitorsSensitive = false;

	if (monitors.length > 1 || outputName) {
		rows.push({ name: 'Automatic', title: translate('Automatic') });
		if (!outputName || outputName === 'Automatic') {
			active = rows.length - 1;
			spanMonitorsSensitive = true;
		}
		rows.push({ name: 'Primary', title: translate('Primary') });
		if (outputName === 'Primary') {
			active = rows.length - 1;
			spanMonitorsSensitive = false;
		}

		// common/panel-utils.c: panel_utils_populate_output_list.
		const connectors = new Set<string>();
		for (let i = 0; i < monitors.length; i++) {
			const connector = monitors[i].connector;
			let title: string;
			let name: string;
			if (!connector || connectors.has(connector)) {
				title = translate('Monitor %d').replace('%d', String(i + 1));
				name = connector ? 'monitor-' + i + '-' + connector : 'monitor-' + i;
			} else {
				connectors.add(connector);
				name = connector;
				title = name;
			}
			rows.push({ name, title });
			if (active === -1 && name === outputName) active = rows.length - 1;
		}
		if (active === -1 && outputName) {
			rows.push({ name: outputName, title: outputName });
			active = rows.length - 1;
		}
	} else {
		visible = false;
		spanMonitorsSensitive = true;
	}

	return { rows, active, visible, spanMonitorsSensitive };
}

export function outputChanged(row: OutputRow): { outputName: string; spanMonitorsSensitive: boolean } {
	return { outputName: row.name, spanMonitorsSensitive: row.name === 'Automatic' };
}

export function autohideChanged(active: number): { enableStrutsSensitive: boolean; keepBelowSensitive: boolean } {
	return { enableStrutsSensitive: active === 0, keepBelowSensitive: active === 0 };
}

export function bgStyleChanged(active: number, composited: boolean) {
	return { useAlpha: composited, colorVisible: active === 1, imageVisible: active === 2 };
}

export function lengthMaxNotified(length: number, lengthMax: number) {
	return { upper: lengthMax, value: lengthMax * length / 100 };
}

// C rint rounds ties to even in the default floating point environment.
export function lengthTransformTo(length: number, upper: number): number {
	const value = upper * length / 100;
	const floor = Math.floor(value);
	return value - floor === 0.5 && floor % 2 === 0 ? floor : Math.round(value);
}

export function lengthTransformFrom(length: number, upper: number): number {
	return 100 * length / upper;
}

export function panelSensitive(activeLocked: boolean | null, count: number, applicationLocked: boolean) {
	const locked = activeLocked ?? true;
	return {
		removeSensitive: !locked && count > 1,
		addSensitive: !applicationLocked,
		notebookSensitive: !locked,
		listEditable: !locked,
	};
}

export function panelComboboxRebuild(ids: readonly number[], selectedId: number, translate = (text: string) => text) {
	const rows = ids.map((id) => ({ id, name: translate('Panel %d').replace('%d', String(id)) }));
	return { rows, active: ids.indexOf(selectedId) };
}

export function iconSizeStateSet(state: boolean, value: number) {
	if (state) value = 0;
	else if (value === 0) value = 16;
	return { value, reveal: !state, state };
}

export function iconSizeChanged(value: number, state: boolean): number {
	if (Math.round(value) < 16 && state) return 16;
	return value;
}

export function itemSelectionChanged(selected: readonly number[], canAbout: (item: number) => boolean): boolean {
	return selected.length === 1 && canAbout(selected[0]);
}
