// xfwm4 4.20, settings-dialogs/workspace-settings.c and
// xfwm4-workspace-dialog.glade, 7cadce332. GPL-2.0-or-later.
import { GtkGrid, GtkImage, GtkSpinButton, GtkListStore, GtkScrolledWindow, GtkTreeView, GtkTreeViewColumn,
	type ViewContext } from '../../vgtk/index.ts';
import { DialogView, box, frame, label } from './dialog-view.ts';
import type { WorkspaceRow } from './workspace-settings.ts';

export class WorkspaceSettingsView extends DialogView {
	private unsubscribe?: () => void;
	private readonly names: GtkListStore;
	constructor(context: ViewContext) {
		super(context);
		const general = this.page('_General', true, 6);
		const layout = box(false, 12);
		layout.packStart(label('_Number of workspaces:'));
		const count = new GtkSpinButton({name: 'workspace_count', lower: 1, upper: 100, step: 1, numeric: true});
		count.connect('value-changed', () => this.set('workspace_count', count.getValue()));
		this.updateWith(values => count.setValue(Number(values.workspace_count)));
		layout.packStart(count);
		general.packStart(frame('Layout', layout));
		const names = new GtkListStore(['i', 's']);
		const tree = new GtkTreeView({model: names});
		tree.appendColumn(new GtkTreeViewColumn({title: '#', textColumn: 0}));
		const nameColumn = new GtkTreeViewColumn({title: 'Workspace Name', textColumn: 1, expand: true, editable: true});
		tree.appendColumn(nameColumn);
		nameColumn.connect('edited', (_column, path, name) => this.context.send('rename', {index: (path as number[])[0], name: String(name)}));
		const scroll = new GtkScrolledWindow({'shadow-type': 'in', vexpand: true, 'height-request': 140});
		scroll.element.style.minHeight = '140px';
		scroll.element.style.flex = '1 1 auto';
		scroll.element.style.boxSizing = 'border-box';
		scroll.element.style.border = '1px solid var(--vgtk-color-borders, #cfd6e6)';
		scroll.element.style.backgroundColor = 'var(--vgtk-color-theme_base_color, #ffffff)';
		scroll.add(tree);
		general.packStart(frame('Names', scroll), true, true);
		this.names = names;

		const margins = this.page('_Margins', true, 6);
		const marginsHint = label('Margins are areas on the edges of the screen where no window will be placed');
		marginsHint.setProperty('wrap', true);
		margins.packStart(marginsHint);
		const grid = new GtkGrid({'row-spacing': 12, 'column-spacing': 12});
		const spin = (key: string, x: number, y: number) => {
			const widget = new GtkSpinButton({name: key, lower: 0, upper: 100, step: 1, numeric: true});
			widget.connect('value-changed', () => this.set(key, widget.getValue()));
			this.updateWith(values => widget.setValue(Number(values[key])));
			grid.attach(widget, x, y);
			return widget;
		};
		const top = spin('margin_top', 1, 0);
		const left = spin('margin_left', 0, 1);
		grid.attach(new GtkImage({src: new URL('./monitor-icon.svg', import.meta.url).href}), 1, 1);
		const right = spin('margin_right', 2, 1);
		const bottom = spin('margin_bottom', 1, 2);
		const resize = () => {
			const monitors = context.display?.monitors();
			if (!monitors?.length) return;
			const width = Math.max(...monitors.map(m => m.x + m.width)) - Math.min(...monitors.map(m => m.x));
			const height = Math.max(...monitors.map(m => m.y + m.height)) - Math.min(...monitors.map(m => m.y));
			const applying = this.applying;
			this.applying = true;
			try {
				for (const widget of [top, bottom]) widget.getAdjustment().setProperty('upper', Math.floor(height / 4));
				for (const widget of [left, right]) widget.getAdjustment().setProperty('upper', Math.floor(width / 4));
			} finally { this.applying = applying; }
		};
		resize();
		this.unsubscribe = context.display?.subscribe(resize);
		margins.packStart(grid, true, true);
		this.mount();
	}
	// The worker owns the list store contents (workspace-settings.c
	// xfconf_workspace_names_update); rows are matched by position.
	setRows(rows: readonly WorkspaceRow[]): void {
		const current = this.names.getRows();
		for (let i = 0; i < rows.length; i++) {
			if (current[i]) {
				this.names.set(current[i], 0, rows[i][0]);
				this.names.set(current[i], 1, rows[i][1]);
			} else this.names.append([rows[i][0], rows[i][1]]);
		}
		for (const row of current.slice(rows.length)) this.names.remove(row);
	}
	override dispose(): void { this.unsubscribe?.(); super.dispose(); }
}
