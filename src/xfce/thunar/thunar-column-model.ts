// Thunar 4.21.7 c5787ce8, thunar/thunar-column-model.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Partial: load order, widths, visibility and getters; persist order/widths/
// visibility using same xfconf properties. GTK tree-model API and 1s width
// saving timer in the upstream editor are pending.
import { GObject } from '../../vgtk/object';
import { columns, type ThunarColumn } from './thunar-enum-types';
import type { ThunarPreferences } from './thunar-preferences';

export class ThunarColumnModel extends GObject {
	private order: ThunarColumn[] = [...columns];
	private widths = new Map<ThunarColumn,number>();
	private visible = new Set<ThunarColumn>();
	private readonly preferences: ThunarPreferences;
	private readonly handlers: number[];
	constructor(preferences: ThunarPreferences) {
		super();
		this.preferences = preferences;
		this.handlers = [
			preferences.connect('notify::last-details-view-column-order', () => { this.loadColumnOrder(); this.emit('columns-changed'); }),
			preferences.connect('notify::last-details-view-column-widths', () => { this.loadColumnWidths(); this.emit('columns-changed'); }),
			preferences.connect('notify::last-details-view-visible-columns', () => { this.loadVisibleColumns(); this.emit('columns-changed'); }),
		];
		this.loadColumnOrder();
		this.loadColumnWidths();
		this.loadVisibleColumns();
	}
	private loadColumnOrder(): void {
		const configured = this.preferences.getProperty<string>('last-details-view-column-order').split(',');
		this.order = [...columns];
		for (let i = 0; i < configured.length && i < columns.length; i++) {
			const column = configured[i] as ThunarColumn;
			const enumIndex = columns.indexOf(column);
			if (enumIndex === -1 || enumIndex === i) continue;
			const j = this.order.indexOf(column);
			if (j !== -1) [this.order[i],this.order[j]] = [this.order[j],this.order[i]];
		}
	}
	async saveColumnOrder(order: readonly ThunarColumn[]): Promise<void> {
		if (order.length !== columns.length || new Set(order).size !== columns.length || order.some(column => !columns.includes(column))) throw Error('Invalid column order');
		await this.preferences.set('last-details-view-column-order',order.join(','));
	}
	private loadColumnWidths(): void {
		const configured = this.preferences.getProperty<string>('last-details-view-column-widths').split(',');
		this.widths = new Map(columns.map(column => [column,column === 'THUNAR_COLUMN_NAME' ? 200 : 50]));
		for (let n = 0; n < columns.length && n < configured.length; n++) {
			const width = parseInt(configured[n],10) || 0;
			if (width >= 0) this.widths.set(columns[n],width);
		}
	}
	async saveColumnWidths(): Promise<void> {
		await this.preferences.set('last-details-view-column-widths',columns.map(c=>this.getColumnWidth(c)).join(','));
	}
	private loadVisibleColumns(): void {
		const configured = this.preferences.getProperty<string>('last-details-view-visible-columns').split(',');
		this.visible = new Set(columns.filter(column => configured.includes(column)));
		this.visible.add('THUNAR_COLUMN_NAME');
	}
	async setColumnVisible(column: ThunarColumn, visible: boolean): Promise<void> {
		if (column === 'THUNAR_COLUMN_NAME') return;
		const next = new Set(this.visible);
		if (visible) next.add(column);
		else next.delete(column);
		await this.preferences.set('last-details-view-visible-columns',columns.filter(c=>next.has(c)).join(','));
	}
	getColumnOrder(): readonly ThunarColumn[] { return [...this.order]; }
	getColumnVisible(column: ThunarColumn): boolean { return this.visible.has(column); }
	getColumnWidth(column: ThunarColumn): number { return this.widths.get(column) ?? 50; }
	setColumnWidth(column: ThunarColumn, width: number): void {
		if (width < 0 || !Number.isInteger(width)) return;
		this.widths.set(column,width);
	}
	override dispose(): void {
		for (const handler of this.handlers) this.preferences.disconnect(handler);
		super.dispose();
	}
}
