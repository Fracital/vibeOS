// GTK gtk/gtkentry.c, gtk/gtksearchentry.c and gtk/gtkentrycompletion.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Native text editing and selection replace the GDK input method.
import { GObject } from '../object';
import { GtkWidget, type WidgetProperties } from './widget';
import type { GtkTreeStore, TreeIter } from './treeStore';
type IconPosition = 'primary' | 'secondary';

export class GtkEntryCompletion extends GObject {
	private entry?: GtkEntry;
	constructor(properties: Record<string, unknown> = {}) {
		super({ 'text-column': 0, 'minimum-key-length': 1, 'inline-completion': false, 'popup-completion': true, ...properties });
	}
	setModel(model: GtkTreeStore): void { this.setProperty('model', model); }
	setTextColumn(column: number): void { this.setProperty('text-column', column); }
	attach(entry?: GtkEntry): void { this.entry = entry; }
	complete(): void {
		const entry = this.entry;
		const model = this.getProperty<GtkTreeStore>('model');
		const text = entry?.getText() ?? '';
		if (!entry || !model || text.length < this.getProperty<number>('minimum-key-length')) { entry?.showCompletion([]); return; }
		const column = this.getProperty<number>('text-column');
		const matches = model.getRows().map(iter => ({ iter, text: String(model.get(iter, column) ?? '') }))
			.filter(item => item.text.toLocaleLowerCase().startsWith(text.toLocaleLowerCase()));
		entry.showCompletion(this.getProperty('popup-completion') ? matches : []);
	}
	select(iter: TreeIter): void {
		const model = this.getProperty<GtkTreeStore>('model');
		if (this.emit('match-selected', model, iter) !== true) this.entry?.setText(String(model.get(iter, this.getProperty<number>('text-column')) ?? ''));
		this.entry?.showCompletion([]);
	}
}

export class GtkEntry extends GtkWidget {
	readonly input: HTMLInputElement;
	private readonly icons: Record<IconPosition, HTMLButtonElement>;
	private readonly popup: HTMLElement;
	private completion?: GtkEntryCompletion;
	constructor(properties: WidgetProperties = {}, node = 'entry') {
		super({ text: '', 'placeholder-text': '', editable: true, visibility: true, ...properties }, node);
		this.element.style.display = 'inline-flex';
		this.element.style.position = 'relative';
		this.input = document.createElement('input');
		this.input.className = 'g-entry-text';
		this.input.style.flex = '1 1 auto';
		this.input.style.minWidth = '0';
		this.icons = { primary: this.icon('primary'), secondary: this.icon('secondary') };
		this.popup = document.createElement('div');
		this.popup.className = 'g-menu';
		this.popup.hidden = true;
		Object.assign(this.popup.style, { position: 'absolute', top: '100%', left: '0', right: '0', zIndex: '1' });
		this.element.append(this.icons.primary, this.input, this.icons.secondary, this.popup);
		this.listen('input', () => this.setText(this.input.value), this.input);
		this.listen('keydown', event => {
			const key = event as KeyboardEvent;
			if (key.key === 'Enter') this.emit('activate');
			if (key.key === 'Escape') this.showCompletion([]);
		}, this.input);
		this.listen('focusout', event => { if (!this.element.contains((event as FocusEvent).relatedTarget as Node | null)) this.showCompletion([]); });
		this.update();
	}
	private icon(position: IconPosition): HTMLButtonElement {
		const button = document.createElement('button');
		button.type = 'button'; button.className = 'g-image'; button.hidden = true;
		this.listen('pointerdown', event => this.emit('icon-press', position, event), button);
		this.listen('pointerup', event => this.emit('icon-release', position, event), button);
		return button;
	}
	private update(): void {
		const text = this.getProperty<string>('text');
		if (this.input.value !== text) this.input.value = text;
		this.input.placeholder = this.getProperty<string>('placeholder-text') ?? '';
		this.input.readOnly = !this.getProperty('editable');
		this.input.type = this.getProperty('visibility') ? 'text' : 'password';
		this.input.disabled = !this.getProperty('sensitive');
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['text','placeholder-text','editable','visibility','sensitive'].includes(name)) this.update();
		if (name === 'text') { this.emit('changed'); this.completion?.complete(); }
	}
	setText(text: string): void { this.setProperty('text', text); }
	getText(): string { return this.getProperty('text'); }
	override grabFocus(): void { this.input.focus({ preventScroll: true }); }
	setCompletion(completion?: GtkEntryCompletion): void { this.completion?.attach(); this.completion = completion; completion?.attach(this); }
	setIconFromIconName(position: IconPosition, name: string): void {
		const button = this.icons[position];
		button.dataset.iconName = name;
		button.hidden = !name;
		button.setAttribute('aria-label', name);
	}
	setIconTooltipText(position: IconPosition, text: string): void { this.icons[position].title = text; }
	showCompletion(matches: {iter: TreeIter; text: string}[]): void {
		this.popup.replaceChildren();
		for (const match of matches) {
			const item = document.createElement('button');
			item.type = 'button'; item.className = 'g-menuitem'; item.textContent = match.text;
			item.onpointerdown = event => event.preventDefault();
			item.onclick = () => this.completion?.select(match.iter);
			this.popup.append(item);
		}
		this.popup.hidden = !matches.length;
	}
	override dispose(): void { this.completion?.attach(); super.dispose(); }
}
export class GtkSearchEntry extends GtkEntry {
	private timer?: ReturnType<typeof setTimeout>;
	constructor(properties: WidgetProperties = {}) { super(properties, 'searchentry'); }
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'text') {
			clearTimeout(this.timer);
			this.timer = setTimeout(() => this.emit('search-changed'), 150);
		}
	}
	override dispose(): void { clearTimeout(this.timer); super.dispose(); }
}
