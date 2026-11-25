// Temporary declarations for accepted vgtk-api.md widget contracts.
// No widgets are implemented here. Remove this adapter once real exports land.
import * as vgtk from '../../vgtk/index';

type Props = Record<string, unknown>;
type Signal = (...args: unknown[]) => unknown;
export interface Widget {
	element: HTMLElement;
	connect(name: string, callback: Signal): number;
	getProperty<T>(name: string): T;
	setProperty(name: string, value: unknown): void;
	show(): void;
	hide(): void;
	setVisible(value: boolean): void;
	setSensitive(value: boolean): void;
	setSizeRequest(width: number, height: number): void;
	addCssClass(name: string): void;
	grabFocus(): void;
	destroy(): void;
}
interface Container extends Widget {
	add(child: Widget): void;
	remove(child: Widget): void;
}
export interface Box extends Container {
	packStart(child: Widget, expand?: boolean, fill?: boolean, padding?: number): void;
	packEnd(child: Widget, expand?: boolean, fill?: boolean, padding?: number): void;
}
interface Paned extends Container {
	pack1(child: Widget, resize?: boolean, shrink?: boolean): void;
	pack2(child: Widget, resize?: boolean, shrink?: boolean): void;
}
export interface Label extends Widget {
	setText(text: string): void;
	setMarkup(text: string): void;
}
export interface Entry extends Widget {
	setText(text: string): void;
	getText(): string;
}
export interface CheckButton extends Widget {
	setActive(value: boolean): void;
	getActive(): boolean;
}
export interface ComboBoxText extends Widget {
	append(id: string, text: string): void;
	getActiveText(): string | undefined;
}
interface Notebook extends Container {
	appendPage(child: Widget, label: Widget): void;
}
export interface Dialog extends Container {
	getContentArea(): Box;
	addButton(label: string, responseId: number): Widget;
	response(id: number): void;
	present(): void;
}
export interface Menu extends Widget {
	append(child: MenuItem): void;
	popupAtPointer(event: { clientX: number; clientY: number }): void;
	popdown(): void;
}
export interface MenuItem extends Widget {
	setSubmenu(menu: Menu): void;
}
export interface DrawingArea extends Widget {
	canvas: HTMLCanvasElement;
	queueDraw(): void;
}
interface Toolbar extends Container {
	insert(child: Widget, position: number): void;
}
export type Iter = object;
export interface TreeStore {
	append(values?: unknown[], parent?: Iter): Iter;
	clear(): void;
	set(iter: Iter, column: number, value: unknown): void;
}
export interface TreeViewColumn {
	connect(name: string, callback: Signal): number;
	getProperty<T>(name: string): T;
	setProperty(name: string, value: unknown): void;
}
export interface TreeView extends Widget {
	appendColumn(column: TreeViewColumn): void;
	getColumns(): TreeViewColumn[];
	moveColumnAfter(column: TreeViewColumn, baseColumn?: TreeViewColumn): void;
	getPathAtPos(x: number, y: number): number[] | undefined;
	selectPath(path: number[]): void;
	getSelectedPaths(): number[][];
	expandAll(): void;
}
type Constructor<T> = new (props?: Props) => T;

export interface Widgets {
	GtkBox: Constructor<Box>;
	GtkPaned: Constructor<Paned>;
	GtkLabel: Constructor<Label>;
	GtkSearchEntry: Constructor<Entry>;
	GtkButton: Constructor<Widget>;
	GtkCheckButton: Constructor<CheckButton>;
	GtkComboBoxText: Constructor<ComboBoxText>;
	GtkNotebook: Constructor<Notebook>;
	GtkDialog: Constructor<Dialog>;
	GtkMenu: Constructor<Menu>;
	GtkMenuItem: Constructor<MenuItem>;
	GtkDrawingArea: Constructor<DrawingArea>;
	GtkFrame: Constructor<Container>;
	GtkToolbar: Constructor<Toolbar>;
	GtkImage: Constructor<Widget>;
	GtkScrolledWindow: Constructor<Container>;
	GtkTreeView: Constructor<TreeView>;
	GtkTreeViewColumn: Constructor<TreeViewColumn>;
	GtkTreeStore: new (columnTypes?: string[]) => TreeStore;
}

const names: (keyof Widgets)[] = [
	'GtkBox', 'GtkPaned', 'GtkLabel', 'GtkSearchEntry', 'GtkButton', 'GtkCheckButton',
	'GtkComboBoxText', 'GtkNotebook', 'GtkDialog', 'GtkMenu', 'GtkMenuItem',
	'GtkDrawingArea', 'GtkFrame', 'GtkToolbar', 'GtkImage', 'GtkScrolledWindow',
	'GtkTreeView', 'GtkTreeViewColumn', 'GtkTreeStore',
];

export function requireWidgets(): Widgets {
	const widgets = vgtk as unknown as Widgets;
	const missing = names.filter(name => typeof widgets[name] !== 'function');
	if (missing.length) throw Error('Task Manager requires vgtk widgets: ' + missing.join(', '));
	return widgets;
}
