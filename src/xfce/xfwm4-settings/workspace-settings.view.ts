// xfwm4 4.20, settings-dialogs/workspace-settings.c and
// xfwm4-workspace-dialog.glade, 7cadce332. GPL-2.0-or-later.
import { GtkGrid, GtkImage, GtkSpinButton, GtkListStore, GtkScrolledWindow, GtkTreeView, GtkTreeViewColumn,
	type ViewContext } from '../../vgtk/index.ts';
import { DialogView, box, frame, label } from './dialog-view.ts';

export class WorkspaceSettingsView extends DialogView {
	private unsubscribe?: () => void;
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
		const scroll = new GtkScrolledWindow();
		scroll.add(tree);
		general.packStart(frame('Names', scroll), true, true);
		this.updateWith(values => {
			const namesArray = values.workspace_names;
			if (!Array.isArray(namesArray)) return;
			const rows = names.getRows();
			for (let i = 0; i < namesArray.length; i++) {
				if (rows[i]) names.set(rows[i], 1, namesArray[i]);
				else names.append([i + 1, namesArray[i]]);
			}
			for (const row of rows.slice(namesArray.length)) names.remove(row);
		});

		const margins = this.page('_Margins', true, 6);
		margins.packStart(label('Margins are areas on the edges of the screen where no window will be placed'));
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
	override dispose(): void { this.unsubscribe?.(); super.dispose(); }
}
