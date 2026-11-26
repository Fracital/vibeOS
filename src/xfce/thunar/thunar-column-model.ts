// Thunar 4.21.7 c5787ce8, thunar/thunar-column-model.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Column order, visibility and deferred width persistence from upstream.
// GObject lifetime is represented by explicit shared leases.
import { GObject } from '../../vgtk/object';
import { columns, columnNames, type ThunarColumn } from './thunar-enum-types';
import { propertySpecs, type ThunarPreferences } from './thunar-preferences';

// thunar-details-view.c:417-430 packs the icon and expanding name
// renderer without setting GtkTreeViewColumn::spacing (GTK default 0).
export function detailsNameRendererProperties(iconColumn:number){
	return {iconColumn,iconSize:24,iconXpad:1,iconYpad:1,spacing:0,ellipsize:'middle' as const,widthChars:60};
}

const special = (column: ThunarColumn): boolean => column === 'THUNAR_COLUMN_DATE_DELETED' || column === 'THUNAR_COLUMN_RECENCY' || column === 'THUNAR_COLUMN_LOCATION';
type ColumnPreference = 'last-details-view-column-order' | 'last-details-view-column-widths' | 'last-details-view-visible-columns';

export class ThunarColumnModel extends GObject {
	private order: ThunarColumn[] = [...columns];
	private widths = new Map<ThunarColumn,number>();
	private visible = new Set<ThunarColumn>();
	private readonly preferences: ThunarPreferences;
	private readonly handlers: number[];
	private readonly blocked = new Set<ColumnPreference>();
	private widthTimer?: ReturnType<typeof setTimeout>;
	private writeQueue: Promise<void> = Promise.resolve();
	private closed = false;
	private readonly onError: (error: unknown) => void;
	private static readonly defaults = new WeakMap<ThunarPreferences, {model: ThunarColumnModel; refs: number}>();
	static acquire(preferences: ThunarPreferences, error: (error: unknown) => void): {model: ThunarColumnModel; release: () => void} {
		let entry = this.defaults.get(preferences);
		if (!entry) {
			entry = {model: new ThunarColumnModel(preferences, error), refs: 0};
			this.defaults.set(preferences, entry);
		}
		entry.refs++;
		const held = entry;
		let released = false;
		return {model: held.model, release: () => {
			if (released) return;
			released = true;
			if (--held.refs === 0) {
				this.defaults.delete(preferences);
				held.model.dispose();
			}
		}};
	}
	constructor(preferences: ThunarPreferences, onError: (error: unknown) => void = error => { console.error(error); }) {
		super();
		this.preferences = preferences;
		this.onError = onError;
		this.handlers = [
			preferences.connect('notify::last-details-view-column-order', () => { if (!this.blocked.has('last-details-view-column-order')) { this.loadColumnOrder(); this.emit('columns-changed'); } }),
			preferences.connect('notify::last-details-view-column-widths', () => { if (!this.blocked.has('last-details-view-column-widths')) this.loadColumnWidths(); }),
			preferences.connect('notify::last-details-view-visible-columns', () => { if (!this.blocked.has('last-details-view-visible-columns')) { this.loadVisibleColumns(); this.emit('columns-changed'); } }),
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
		this.order = [...order];
		const saved = this.savePreference('last-details-view-column-order', order.join(','));
		this.emit('columns-changed');
		await saved;
	}
	// thunar_column_model_move: remove at source and insert at destination.
	async move(source: number, destination: number): Promise<void> {
		if (!Number.isInteger(source) || !Number.isInteger(destination) || source < 0 || destination < 0 || source >= columns.length || destination >= columns.length) return;
		const order = [...this.order];
		order.splice(destination, 0, order.splice(source, 1)[0]);
		await this.saveColumnOrder(order);
	}
	private savePreference(name: ColumnPreference, value: string): Promise<void> {
		// Serialize asynchronous xfconf writes and ignore our own notify handler,
		// as the upstream g_signal_handlers_block_by_func does.
		const task = this.writeQueue.then(async () => {
			this.blocked.add(name);
			try { await this.preferences.set(name, value); }
			finally { this.blocked.delete(name); }
		});
		this.writeQueue = task.catch(() => {});
		return task;
	}
	private loadColumnWidths(): void {
		const value = this.preferences.getProperty<string>('last-details-view-column-widths');
		const configured = value === '' ? [] : value.split(',');
		this.widths = new Map(columns.map(column => [column,column === 'THUNAR_COLUMN_NAME' ? 200 : 50]));
		for (let n = 0; n < columns.length && n < configured.length; n++) {
			const width = parseInt(configured[n],10) || 0;
			if (width >= 0) this.widths.set(columns[n],width);
		}
	}
	async saveColumnWidths(): Promise<void> {
		await this.savePreference('last-details-view-column-widths',columns.map(c=>this.getColumnWidth(c)).join(','));
	}
	private loadVisibleColumns(): void {
		const configured = this.preferences.getProperty<string>('last-details-view-visible-columns').split(',');
		this.visible = new Set(columns.filter(column => configured.includes(column)));
		this.visible.add('THUNAR_COLUMN_NAME');
	}
	async setColumnVisible(column: ThunarColumn, visible: boolean): Promise<void> {
		if (!columns.includes(column) || column === 'THUNAR_COLUMN_NAME') return;
		if (this.visible.has(column) === visible && !special(column)) return;
		if (visible) this.visible.add(column);
		else this.visible.delete(column);
		this.emit('columns-changed');
		if (!special(column)) await this.savePreference('last-details-view-visible-columns', columns.filter(c=>this.visible.has(c) && !special(c)).join(','));
	}
	getColumnOrder(): readonly ThunarColumn[] { return [...this.order]; }
	getColumnName(column: ThunarColumn): string | null { return columnNames[column] ?? null; }
	getColumnVisible(column: ThunarColumn): boolean { return this.visible.has(column); }
	getColumnWidth(column: ThunarColumn): number { return this.widths.get(column) ?? -1; }
	setColumnWidth(column: ThunarColumn, width: number): void {
		if (this.closed || !columns.includes(column) || width < 0 || !Number.isInteger(width) || this.widths.get(column) === width) return;
		this.widths.set(column,width);
		if (this.widthTimer !== undefined) clearTimeout(this.widthTimer);
		this.widthTimer = setTimeout(() => {
			this.widthTimer = undefined;
			void this.saveColumnWidths().catch(this.onError);
		}, 1000);
	}
	async reset(): Promise<void> {
		// The upstream reset deliberately does not reset column widths.
		await this.writeQueue;
		await this.preferences.set('last-details-view-column-order', propertySpecs['last-details-view-column-order'].default);
		await this.preferences.set('last-details-view-visible-columns', propertySpecs['last-details-view-visible-columns'].default);
		this.emit('columns-changed');
	}
	override dispose(): void {
		if (this.closed) return;
		this.closed = true;
		if (this.widthTimer !== undefined) {
			clearTimeout(this.widthTimer);
			this.widthTimer = undefined;
			void this.saveColumnWidths().catch(this.onError);
		}
		for (const handler of this.handlers) this.preferences.disconnect(handler);
		super.dispose();
	}
}
