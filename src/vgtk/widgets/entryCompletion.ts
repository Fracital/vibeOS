// GTK gtk/gtkentrycompletion.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// The completion state machine has no DOM access: GtkEntry (entry.ts)
// implements CompletionEntry for the editable, the popup rows and the seat
// grab, and tests/entryCompletion.test.cjs drives it with a fake entry.
// No action rows (gtk_entry_completion_insert_action_*), no cell area and no
// popup placement from _gtk_entry_completion_resize_popup.
import { GObject } from '../object';
import type { GtkTreeStore, TreeIter } from './treeStore';

// gtkentrycompletion.c PAGE_STEP and COMPLETION_TIMEOUT (milliseconds)
export const completionPageStep = 14;
export const completionTimeout = 100;

// gdk/gdktypes.h GdkModifierType bits a DOM event reports
export const modifierMask = { shift: 1 << 0, lock: 1 << 1, control: 1 << 2, mod1: 1 << 3, super: 1 << 26 } as const;

export interface ModifierEvent {
	shiftKey: boolean;
	ctrlKey: boolean;
	altKey: boolean;
	metaKey: boolean;
	getModifierState?(key: string): boolean;
}

// gtk_get_current_event_state for a DOM keyboard or pointer event
export function eventModifierState(event: ModifierEvent): number {
	let state = 0;
	if (event.shiftKey) state |= modifierMask.shift;
	if (event.getModifierState?.('CapsLock')) state |= modifierMask.lock;
	if (event.ctrlKey) state |= modifierMask.control;
	if (event.altKey) state |= modifierMask.mod1;
	if (event.metaKey) state |= modifierMask.super;
	return state;
}

export interface CompletionKeyEvent { key: string; code?: string }
type CompletionKey = 'up' | 'down' | 'page-up' | 'page-down' | 'escape' | 'left' | 'right' | 'tab' | 'return';

// The keyvals gtk_entry_completion_key_press tests. With NumLock off the
// keypad reports navigation keys with a Numpad code; KP_Up and KP_Down are
// cursor moves there, KP_Page_Up and KP_Page_Down are not.
function completionKey(event: CompletionKeyEvent): CompletionKey | undefined {
	switch (event.key) {
		case 'ArrowUp': return 'up';
		case 'ArrowDown': return 'down';
		case 'PageUp': return event.code === 'Numpad9' ? undefined : 'page-up';
		case 'PageDown': return event.code === 'Numpad3' ? undefined : 'page-down';
		case 'Escape': return 'escape';
		case 'ArrowLeft': return 'left';
		case 'ArrowRight': return 'right';
		case 'Tab': return 'tab';
		case 'Enter': return 'return';
	}
	return undefined;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const charLength = (text: string) => [...text].length;

// gtk_entry_completion_compute_prefix over the filter model texts: the
// common byte prefix of the texts that start with key (g_str_has_prefix,
// case sensitive), with a trailing partial UTF-8 character stripped.
export function computeCompletionPrefix(texts: Iterable<string | undefined>, key: string): string | undefined {
	const keyBytes = encoder.encode(key);
	let prefix: Uint8Array | undefined;
	for (const text of texts) {
		if (text == null) continue;
		const bytes = encoder.encode(text);
		if (bytes.length < keyBytes.length || keyBytes.some((byte, i) => bytes[i] !== byte)) continue;
		if (!prefix) {
			prefix = bytes;
			continue;
		}
		let p = 0;
		while (p < prefix.length && prefix[p] === bytes[p]) p++;
		prefix = prefix.slice(0, p);
		if (p > 0) {
			let q = p - 1;
			while (q > 0 && (prefix[q] & 0xc0) === 0x80) q--;
			const lead = prefix[q];
			const length = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 0;
			if (q + length !== p) prefix = prefix.slice(0, q);
		}
	}
	return prefix && decoder.decode(prefix);
}

// g_utf8_normalize (G_NORMALIZE_ALL) and g_utf8_casefold. Lowercasing
// stands in for Unicode full case folding, which JS has no API for.
function caseNormalize(text: string): string {
	return text.normalize('NFKC').toLowerCase();
}

export type CompletionMatchFunc = (completion: GtkEntryCompletion, key: string, iter: TreeIter) => boolean;

export interface CompletionEntry {
	getText(): string;
	// gtk_entry_set_text, which blocks the completion's changed handler
	setText(text: string): void;
	// gtk_editable_insert_text at a character position
	insertText(text: string, position: number): void;
	// gtk_editable_select_region and set_position in characters; -1 is the end
	selectRegion(start: number, end: number): void;
	setPosition(position: number): void;
	getSelectionBounds(): [number, number];
	hasFocus(): boolean;
	isMapped(): boolean;
	// gtk_get_current_event_state; undefined outside an event dispatch
	currentEventState(): number | undefined;
	// The popup window under the seat grab: the filter model texts and the
	// selected row (-1 for none).
	mapPopup(rows: readonly string[], selected: number): void;
	updatePopup(rows: readonly string[], selected: number): void;
	unmapPopup(): void;
	setCompletion(completion?: GtkEntryCompletion): void;
}

export class GtkEntryCompletion extends GObject {
	private entry?: CompletionEntry;
	private model?: GtkTreeStore;
	private modelSignals: number[] = [];
	private matchFunc?: CompletionMatchFunc;
	// priv->case_normalized_key and the GtkTreeModelFilter visible rows
	private key?: string;
	private readonly visible = new Set<TreeIter>();
	private currentSelected = -1;
	// the popup tree view selection, set by the cursor keys or by hover
	private selection?: TreeIter;
	private mapped = false;
	private grab = false;
	private device = false;
	private ignoreEnter = false;
	private completionPrefix?: string;
	// has_completion: cleared by any cursor or selection move after the
	// insertion, which a selection other than the inserted range shows
	private insertedRegion?: [number, number];
	private timeoutId?: ReturnType<typeof setTimeout>;
	private idleId?: ReturnType<typeof setTimeout>;
	private changedBlocked = 0;
	private insertBlocked = 0;
	private held = false;
	private heldTimeout = false;
	private heldIdle = false;

	constructor(properties: Record<string, unknown> = {}) {
		super({
			'text-column': -1, 'minimum-key-length': 1, 'inline-completion': false, 'popup-completion': true,
			'popup-set-width': true, 'popup-single-match': true, 'inline-selection': false, ...properties,
		});
		const model = properties.model as GtkTreeStore | undefined;
		if (model) this.modelChanged(model);
	}

	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'model') this.modelChanged(value as GtkTreeStore | undefined);
	}

	// gtk_entry_completion_set_model builds a new GtkTreeModelFilter, which
	// evaluates the visible func on every row with the current key.
	private modelChanged(model: GtkTreeStore | undefined): void {
		for (const id of this.modelSignals) this.model?.disconnect(id);
		this.modelSignals = [];
		this.model = model;
		this.visible.clear();
		this.selection = undefined;
		if (!model) {
			this.popdown();
			return;
		}
		// the filter model evaluates inserted and changed rows as they arrive
		const rowChanged = (_: GObject, _path: unknown, iter: TreeIter) => {
			if (this.rowVisible(iter)) this.visible.add(iter);
			else this.visible.delete(iter);
			this.popupRowsChanged();
		};
		this.modelSignals = [
			model.connect('row-inserted', rowChanged),
			model.connect('row-changed', rowChanged),
			model.connect('row-deleted', () => {
				for (const iter of this.visible) if (!model.has(iter)) this.visible.delete(iter);
				if (this.selection && !model.has(this.selection)) this.selection = undefined;
				this.popupRowsChanged();
			}),
			model.connect('rows-reordered', () => this.popupRowsChanged()),
		];
		for (const iter of model.getRows()) if (this.rowVisible(iter)) this.visible.add(iter);
		this.popupRowsChanged();
	}

	// gtk_entry_completion_visible_func
	private rowVisible(iter: TreeIter): boolean {
		if (this.key === undefined) return false;
		if (this.matchFunc) return this.matchFunc(this, this.key, iter);
		const column = this.getTextColumn();
		if (column < 0 || !this.model) return false;
		// gtk_entry_completion_default_completion_func
		const item = this.model.get(iter, column);
		return typeof item === 'string' && caseNormalize(item).startsWith(this.key);
	}

	private matches(): TreeIter[] {
		return this.model ? this.model.getRows().filter(iter => this.visible.has(iter)) : [];
	}

	private rowText(iter: TreeIter): string {
		const column = this.getTextColumn();
		const value = column >= 0 ? this.model?.get(iter, column) : undefined;
		return value == null ? '' : String(value);
	}

	private popupRows(): { rows: string[]; selected: number } {
		const matches = this.matches();
		return { rows: matches.map(iter => this.rowText(iter)), selected: this.selection ? matches.indexOf(this.selection) : -1 };
	}

	private popupRowsChanged(): void {
		if (!this.mapped || !this.entry) return;
		const { rows, selected } = this.popupRows();
		this.entry.updatePopup(rows, selected);
	}

	private setSelection(iter: TreeIter | undefined): void {
		if (this.selection === iter) return;
		this.selection = iter;
		this.popupRowsChanged();
	}

	setModel(model?: GtkTreeStore): void { this.setProperty('model', model); }
	getModel(): GtkTreeStore | undefined { return this.model; }
	getEntry(): CompletionEntry | undefined { return this.entry; }
	setMatchFunc(func?: CompletionMatchFunc): void { this.matchFunc = func; }
	setMinimumKeyLength(length: number): void { this.setProperty('minimum-key-length', length); }
	getMinimumKeyLength(): number { return this.getProperty<number>('minimum-key-length'); }
	setTextColumn(column: number): void { this.setProperty('text-column', column); }
	getTextColumn(): number { return this.getProperty<number>('text-column'); }
	setInlineCompletion(value: boolean): void { this.setProperty('inline-completion', value); }
	getInlineCompletion(): boolean { return this.getProperty<boolean>('inline-completion'); }
	setPopupCompletion(value: boolean): void { this.setProperty('popup-completion', value); }
	getPopupCompletion(): boolean { return this.getProperty<boolean>('popup-completion'); }
	setPopupSetWidth(value: boolean): void { this.setProperty('popup-set-width', value); }
	getPopupSetWidth(): boolean { return this.getProperty<boolean>('popup-set-width'); }
	setPopupSingleMatch(value: boolean): void { this.setProperty('popup-single-match', value); }
	getPopupSingleMatch(): boolean { return this.getProperty<boolean>('popup-single-match'); }
	setInlineSelection(value: boolean): void { this.setProperty('inline-selection', value); }
	getInlineSelection(): boolean { return this.getProperty<boolean>('inline-selection'); }
	getCompletionPrefix(): string | undefined { return this.completionPrefix; }

	// gtk_widget_get_mapped (priv->popup_window)
	isPopupMapped(): boolean { return this.mapped; }
	// priv->has_grab: the seat grab gtk_entry_completion_popup takes, which
	// gdk_display_device_is_grabbed reports for the pointer
	hasGrab(): boolean { return this.grab; }

	// vgtk: a model that a worker fills answers after the completion timeout
	// or the inline completion idle would have read it. While the model is
	// held both wait, and releaseModel runs them in GTK's order (the
	// G_PRIORITY_HIGH idle before the timeout).
	holdModel(): void { this.held = true; }
	releaseModel(): void {
		if (!this.held) return;
		this.held = false;
		if (this.heldIdle) {
			this.heldIdle = false;
			this.checkCompletion();
		}
		if (this.heldTimeout && !this.held) {
			this.heldTimeout = false;
			this.timeout();
		}
	}

	// _gtk_entry_completion_connect
	connectEntry(entry: CompletionEntry): void {
		this.entry = entry;
	}

	// _gtk_entry_completion_disconnect
	disconnectEntry(): void {
		this.removeTimeout();
		clearTimeout(this.idleId);
		this.idleId = undefined;
		this.heldIdle = false;
		this.popdown();
		this.entry = undefined;
	}

	private removeTimeout(): void {
		clearTimeout(this.timeoutId);
		this.timeoutId = undefined;
		this.heldTimeout = false;
	}

	// gtk_entry_completion_complete
	complete(): void {
		const entry = this.entry;
		if (!entry) return;
		if (this.model) {
			this.key = caseNormalize(entry.getText());
			this.visible.clear();
			for (const iter of this.model.getRows()) if (this.rowVisible(iter)) this.visible.add(iter);
			if (this.selection && !this.visible.has(this.selection)) this.selection = undefined;
			const matches = this.matches().length;
			if (!matches) this.emit('no-matches');
			if (matches > (this.getPopupSingleMatch() ? 0 : 1)) {
				if (this.mapped) this.popupRowsChanged();
				else this.popup();
			} else this.popdown();
		} else if (this.mapped) this.popdown();
	}

	// gtk_entry_completion_popup. The window only maps through
	// prepare_popup_func, so without a recorded device nothing shows.
	private popup(): void {
		const entry = this.entry;
		if (!entry || this.mapped || !entry.isMapped() || !entry.hasFocus() || this.grab) return;
		this.ignoreEnter = true;
		this.currentSelected = -1;
		if (!this.device) return;
		this.selection = undefined;
		this.mapped = true;
		this.grab = true;
		entry.mapPopup(this.popupRows().rows, -1);
	}

	// _gtk_entry_completion_popdown, also called by GtkEntry on focus-out
	popdown(): void {
		if (!this.mapped) return;
		this.ignoreEnter = false;
		this.grab = false;
		this.mapped = false;
		this.entry?.unmapPopup();
	}

	// gtk_entry_completion_compute_prefix
	computePrefix(key: string): string | undefined {
		if (this.getTextColumn() < 0) return undefined;
		return computeCompletionPrefix(this.matches().map(iter => this.rowText(iter)), key);
	}

	// gtk_entry_completion_insert_prefix
	insertPrefix(): void {
		const entry = this.entry;
		if (!entry) return;
		this.insertBlocked++;
		try {
			const prefix = this.computePrefix(entry.getText());
			if (prefix !== undefined && this.emit('insert-prefix', prefix) !== true) this.realInsertPrefix(prefix);
		} finally { this.insertBlocked--; }
	}

	// gtk_entry_completion_real_insert_prefix
	private realInsertPrefix(prefix: string): void {
		const entry = this.entry;
		if (!entry) return;
		const prefixLength = charLength(prefix);
		const key = entry.getText();
		const keyLength = charLength(key);
		if (prefixLength <= keyLength) return;
		entry.insertText(decoder.decode(encoder.encode(prefix).slice(encoder.encode(key).length)), prefixLength);
		entry.selectRegion(keyLength, prefixLength);
		this.insertedRegion = [keyLength, prefixLength];
	}

	// gtk_entry_completion_insert_completion_text
	private insertCompletionText(text: string): void {
		const entry = this.entry;
		if (!entry) return;
		this.changedBlocked++;
		this.insertBlocked++;
		try {
			entry.setText(text);
			// strlen: the byte length of the prefix is used as a character offset
			entry.selectRegion(encoder.encode(this.completionPrefix ?? '').length, -1);
		} finally {
			this.changedBlocked--;
			this.insertBlocked--;
		}
	}

	// GtkEntryCompletion::match-selected with its class handler
	// gtk_entry_completion_match_selected. vgtk signals have no boolean
	// accumulator, so the class handler runs when no handler returned TRUE.
	// state is gtk_get_current_event_state for the event that selected it.
	private matchSelected(iter: TreeIter): boolean {
		const model = this.model;
		const entry = this.entry;
		if (!model || !entry) return false;
		if (this.emit('match-selected', model, iter, entry.currentEventState() ?? 0) === true) return true;
		entry.setText(this.rowText(iter));
		entry.setPosition(-1);
		return true;
	}

	// GtkEntryCompletion::cursor-on-match with gtk_entry_completion_cursor_on_match
	private cursorOnMatch(iter: TreeIter): void {
		if (!this.model || this.emit('cursor-on-match', this.model, iter) === true) return;
		if (this.getTextColumn() >= 0) this.insertCompletionText(this.rowText(iter));
	}

	// gtk_entry_completion_timeout
	private timeout(): void {
		this.timeoutId = undefined;
		if (this.held) {
			this.heldTimeout = true;
			return;
		}
		const entry = this.entry;
		if (!entry) return;
		if (this.model && charLength(entry.getText()) >= this.getMinimumKeyLength()) {
			this.setSelection(undefined);
			this.complete();
		} else if (this.mapped) this.popdown();
	}

	// gtk_entry_completion_changed, the entry's "changed" handler. GtkEntry
	// calls it for edits only: gtk_entry_set_text blocks it.
	changed(): void {
		const entry = this.entry;
		if (!entry || this.changedBlocked || !this.getPopupCompletion()) return;
		this.removeTimeout();
		const text = entry.getText();
		if (this.getMinimumKeyLength() > 0 && text === '') {
			if (this.mapped) this.popdown();
			return;
		}
		if (entry.currentEventState() !== undefined) this.device = true;
		this.timeoutId = setTimeout(() => this.timeout(), completionTimeout);
	}

	// completion_insert_text_callback, the entry's "insert-text" handler.
	// gtk_entry_set_text emits insert-text too.
	textInserted(): void {
		if (!this.entry || this.insertBlocked || !this.getInlineCompletion()) return;
		// the G_PRIORITY_HIGH idle runs after the current event
		if (this.idleId === undefined) this.idleId = setTimeout(() => this.checkCompletion(), 0);
	}

	// check_completion_callback
	private checkCompletion(): void {
		this.idleId = undefined;
		if (this.held) {
			this.heldIdle = true;
			return;
		}
		if (!this.entry) return;
		this.complete();
		this.insertPrefix();
	}

	// accept_completion_callback, run on "activate" and "focus-out-event"
	accept(): void {
		const entry = this.entry;
		const region = this.insertedRegion;
		if (!entry || !this.getInlineCompletion() || !region) return;
		const [start, end] = entry.getSelectionBounds();
		this.insertedRegion = undefined;
		if (start === region[0] && end === region[1]) entry.setPosition(-1);
	}

	// gtk_entry_completion_list_motion_notify and the tree view's hover selection
	popupMotion(row: number): void {
		if (!this.mapped) return;
		this.ignoreEnter = false;
		const iter = this.matches()[row];
		if (iter) this.setSelection(iter);
	}

	// gtk_entry_completion_list_enter_notify stops the crossing while the
	// pointer has not moved since the popup appeared under it.
	popupEnter(row: number): void {
		if (!this.ignoreEnter) this.popupMotion(row);
	}

	// gtk_entry_completion_list_button_press
	popupButtonPress(row: number): boolean {
		if (!this.mapped) return false;
		const iter = this.matches()[row];
		if (!iter) return false;
		this.changedBlocked++;
		try {
			this.matchSelected(iter);
		} finally { this.changedBlocked--; }
		this.popdown();
		return true;
	}

	// gtk_entry_completion_key_press, the entry's "key-press-event" handler
	keyPress(event: CompletionKeyEvent): boolean {
		const entry = this.entry;
		if (!entry || !this.getPopupCompletion()) return false;
		const key = completionKey(event);
		if (key === 'return' || key === 'escape') this.removeTimeout();
		if (!this.mapped || !key) return false;
		const list = this.matches();
		const matches = list.length;
		const actions = 0;
		const inlineSelection = this.getInlineSelection();
		if (key === 'up' || key === 'down' || key === 'page-up' || key === 'page-down') {
			const last = matches + actions - 1;
			let current = this.currentSelected;
			if (key === 'up') current = current < 0 ? last : current - 1;
			else if (key === 'down') current = current < last ? current + 1 : -1;
			else if (key === 'page-up') {
				if (current < 0) current = last;
				else if (current === 0) current = -1;
				else if (current < matches) current = Math.max(0, current - completionPageStep);
				else current = Math.max(matches - 1, current - completionPageStep);
			} else {
				if (current < 0) current = 0;
				else if (current < matches - 1) current = Math.min(matches - 1, current + completionPageStep);
				else if (current === last) current = -1;
				else current = Math.min(last, current + completionPageStep);
			}
			this.currentSelected = current;
			if (current < 0) {
				this.setSelection(undefined);
				if (inlineSelection && this.completionPrefix !== undefined) {
					entry.setText(this.completionPrefix);
					entry.setPosition(-1);
				}
			} else if (current < matches) {
				this.setSelection(list[current]);
				if (inlineSelection) {
					this.completionPrefix ??= entry.getText();
					this.cursorOnMatch(list[current]);
				}
			}
			return true;
		}
		if (key === 'escape' || key === 'left' || key === 'right') {
			let handled = true;
			this.popdown();
			if (this.currentSelected < 0) handled = false;
			else if (inlineSelection) {
				// Escape rejects the tentative completion
				if (key === 'escape') entry.setText(this.completionPrefix ?? '');
				// Left keeps its default binding: previous character or word selection
				if (key === 'left') handled = false;
				else entry.setPosition(-1);
			}
			if (inlineSelection) this.completionPrefix = undefined;
			return handled;
		}
		if (key === 'tab') {
			this.popdown();
			this.completionPrefix = undefined;
			return false;
		}
		// Return, KP_Enter and ISO_Enter
		let handled = true;
		this.popdown();
		if (this.currentSelected < matches) {
			const iter = this.selection;
			if (iter && this.model?.has(iter)) {
				this.changedBlocked++;
				let entrySet: boolean;
				try {
					entrySet = this.matchSelected(iter);
				} finally { this.changedBlocked--; }
				if (!entrySet) {
					entry.setText(this.rowText(iter));
					entry.setPosition(-1);
				}
			} else handled = false;
		}
		this.completionPrefix = undefined;
		return handled;
	}

	override dispose(): void {
		this.entry?.setCompletion(undefined);
		this.disconnectEntry();
		for (const id of this.modelSignals) this.model?.disconnect(id);
		this.modelSignals = [];
		super.dispose();
	}
}
