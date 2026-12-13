// Thunar 4.21.7 c5787ce8, thunar/thunar-standard-view.c;
// Exo exo/exo-icon-view.c; GTK gtk/gtktreeview.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Interactive keyboard type-ahead jump-to search for icon, compact and
// detailed list views.
import { columns } from './thunar-enum-types';
import type { FileRow } from './thunar-tree-view-model';

// gtktreeview.c GTK_TREE_VIEW_SEARCH_DIALOG_TIMEOUT / exo-icon-view.c
export const GTK_TREE_VIEW_SEARCH_DIALOG_TIMEOUT = 5000;

const NAME_COLUMN = columns.indexOf('THUNAR_COLUMN_NAME');

export interface TypeaheadKeyEvent {
	key: string;
	ctrlKey: boolean;
	altKey: boolean;
	metaKey: boolean;
	shiftKey?: boolean;
	isComposing?: boolean;
	defaultPrevented?: boolean;
}

export interface TypeaheadViewTarget {
	getRows(): readonly FileRow[];
	getCursorIndex(): number;
	selectAndScrollIndex(index: number): FileRow | undefined;
	activateIndex(index: number): boolean;
	grabFocus(): void;
}

// exo_icon_view_search_equal_func / gtk_tree_view_search_equal_func:
// NFKD normalization + casefold, then prefix match on display name.
export function typeaheadFold(text: string): string {
	return text.normalize('NFKD').toLowerCase();
}

export function typeaheadPrefixMatch(name: string, query: string): boolean {
	if (!query) return false;
	return typeaheadFold(name).startsWith(typeaheadFold(query));
}

export function rowDisplayName(row: FileRow): string {
	return row.values[NAME_COLUMN] ?? '';
}

export function findTypeaheadMatches(names: readonly string[], query: string): number[] {
	if (!query) return [];
	const foldedQuery = typeaheadFold(query);
	const matches: number[] = [];
	for (let i = 0; i < names.length; i++) {
		if (typeaheadFold(names[i]).startsWith(foldedQuery)) matches.push(i);
	}
	return matches;
}

// Single printable character with no Ctrl/Alt/Meta modifiers.
// Space is excluded when opening a new search (GTK binds Space to cursor
// selection), but allowed once the search entry is open.
export function isTypeaheadTriggerKey(event: TypeaheadKeyEvent): boolean {
	if (event.defaultPrevented || event.isComposing) return false;
	if (event.ctrlKey || event.altKey || event.metaKey) return false;
	const chars = Array.from(event.key);
	if (chars.length !== 1) return false;
	const code = chars[0].codePointAt(0) ?? 0;
	return code >= 0x21;
}

export function isTypeaheadInputChar(event: TypeaheadKeyEvent): boolean {
	if (event.defaultPrevented || event.isComposing) return false;
	if (event.ctrlKey || event.altKey || event.metaKey) return false;
	const chars = Array.from(event.key);
	if (chars.length !== 1) return false;
	const code = chars[0].codePointAt(0) ?? 0;
	return code >= 0x20;
}

export function isEditableTarget(target: EventTarget | null): boolean {
	if (!target || typeof target !== 'object') return false;
	const el = target as {
		tagName?: string;
		isContentEditable?: boolean;
		closest?: (selector: string) => Element | null;
	};
	const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
	if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
	if (el.isContentEditable) return true;
	if (typeof el.closest === 'function') {
		return Boolean(el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
	}
	return false;
}

export interface TypeaheadStepResult {
	open: boolean;
	query: string;
	matchIndex: number;
	hasMatch: boolean;
	jumped: boolean;
}

// Pure state machine for interactive type-ahead prefix search.
export class ThunarTypeaheadEngine {
	open = false;
	query = '';
	matchIndex = -1;
	hasMatch = false;

	private snapshot(jumped: boolean): TypeaheadStepResult {
		return {
			open: this.open,
			query: this.query,
			matchIndex: this.matchIndex,
			hasMatch: this.hasMatch,
			jumped,
		};
	}

	start(char: string, names: readonly string[], _currentCursorIndex = -1): TypeaheadStepResult {
		this.open = true;
		this.query = char;
		const matches = findTypeaheadMatches(names, char);
		if (matches.length > 0) {
			this.matchIndex = matches[0];
			this.hasMatch = true;
			return this.snapshot(true);
		}
		this.matchIndex = -1;
		this.hasMatch = false;
		return this.snapshot(false);
	}

	appendChar(char: string, names: readonly string[]): TypeaheadStepResult {
		if (!this.open) return this.start(char, names);
		const candidate = this.query + char;
		const candidateMatches = findTypeaheadMatches(names, candidate);
		if (candidateMatches.length > 0) {
			this.query = candidate;
			if (this.matchIndex >= 0 && candidateMatches.includes(this.matchIndex)) {
				this.hasMatch = true;
				return this.snapshot(true);
			}
			const next = candidateMatches.find(idx => idx >= Math.max(0, this.matchIndex)) ?? candidateMatches[0];
			this.matchIndex = next;
			this.hasMatch = true;
			return this.snapshot(true);
		}
		// Repeated single-character cycling: pressing 'd' again when query is 'd'
		// and no file starts with 'dd' advances to the next file starting with 'd'.
		if (Array.from(this.query).length === 1 && typeaheadFold(char) === typeaheadFold(this.query)) {
			const existingMatches = findTypeaheadMatches(names, this.query);
			if (existingMatches.length > 0) {
				return this.step(1, names);
			}
		}
		this.query = candidate;
		this.hasMatch = false;
		return this.snapshot(false);
	}

	setQuery(nextQuery: string, names: readonly string[]): TypeaheadStepResult {
		if (!nextQuery) {
			this.close();
			return this.snapshot(false);
		}
		this.open = true;
		this.query = nextQuery;
		const matches = findTypeaheadMatches(names, nextQuery);
		if (matches.length > 0) {
			if (this.matchIndex >= 0 && matches.includes(this.matchIndex)) {
				this.hasMatch = true;
				return this.snapshot(true);
			}
			this.matchIndex = matches[0];
			this.hasMatch = true;
			return this.snapshot(true);
		}
		this.hasMatch = false;
		return this.snapshot(false);
	}

	backspace(names: readonly string[]): TypeaheadStepResult {
		if (!this.open) return this.snapshot(false);
		const chars = Array.from(this.query);
		chars.pop();
		return this.setQuery(chars.join(''), names);
	}

	step(delta: 1 | -1, names: readonly string[]): TypeaheadStepResult {
		if (!this.open || !this.query) return this.snapshot(false);
		const matches = findTypeaheadMatches(names, this.query);
		if (matches.length === 0) {
			this.hasMatch = false;
			return this.snapshot(false);
		}
		this.hasMatch = true;
		const pos = matches.indexOf(this.matchIndex);
		if (pos === -1) {
			if (delta > 0) {
				this.matchIndex = matches.find(idx => idx > this.matchIndex) ?? matches[0];
			} else {
				const before = matches.filter(idx => idx < this.matchIndex);
				this.matchIndex = before.length > 0 ? before[before.length - 1] : matches[matches.length - 1];
			}
		} else {
			const nextPos = (pos + delta + matches.length) % matches.length;
			this.matchIndex = matches[nextPos];
		}
		return this.snapshot(true);
	}

	close(): void {
		this.open = false;
		this.query = '';
		this.matchIndex = -1;
		this.hasMatch = false;
	}
}

export interface ThunarTypeaheadPopupOptions {
	container: HTMLElement;
	getTarget: () => TypeaheadViewTarget | undefined;
	timeoutMs?: number;
}

const SEARCH_ICON_SVG =
	'<svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">' +
	'<circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.6"/>' +
	'<path d="M10.4 10.4L14 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>' +
	'</svg>';

// Floating interactive search popup modeled after
// gtk_tree_view_ensure_interactive_directory and
// exo_icon_view_ensure_interactive_directory.
export class ThunarTypeaheadPopup {
	readonly element: HTMLDivElement;
	readonly entry: HTMLInputElement;
	readonly engine = new ThunarTypeaheadEngine();
	private readonly container: HTMLElement;
	private readonly getTarget: () => TypeaheadViewTarget | undefined;
	private readonly timeoutMs: number;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;

	private readonly onDocumentPointerDown = (event: Event) => {
		if (!this.engine.open) return;
		const target = event.target as Node | null;
		if (target && this.element.contains(target)) return;
		this.close(false);
	};

	constructor(options: ThunarTypeaheadPopupOptions) {
		this.container = options.container;
		this.getTarget = options.getTarget;
		this.timeoutMs = options.timeoutMs ?? GTK_TREE_VIEW_SEARCH_DIALOG_TIMEOUT;

		const doc = this.container.ownerDocument;
		this.element = doc.createElement('div');
		this.element.className = 'thunar-typeahead-popup';
		this.element.hidden = true;
		this.element.setAttribute('role', 'search');
		this.element.setAttribute('aria-label', 'Interactive file search');

		const icon = doc.createElement('span');
		icon.className = 'thunar-typeahead-icon';
		icon.setAttribute('aria-hidden', 'true');
		icon.innerHTML = SEARCH_ICON_SVG;

		this.entry = doc.createElement('input');
		this.entry.type = 'text';
		this.entry.className = 'thunar-typeahead-entry';
		this.entry.autocomplete = 'off';
		this.entry.spellcheck = false;
		this.entry.setAttribute('aria-label', 'Jump to file');

		this.element.append(icon, this.entry);
		this.container.append(this.element);

		this.entry.addEventListener('keydown', (event) => this.onEntryKeyDown(event));
		this.entry.addEventListener('input', () => this.onEntryInput());
		this.element.addEventListener('focusout', (event) => {
			if (!this.engine.open) return;
			const next = (event as FocusEvent).relatedTarget as Node | null;
			if (next && this.element.contains(next)) return;
			this.close(false);
		});
	}

	isOpen(): boolean {
		return this.engine.open;
	}

	private currentNames(target: TypeaheadViewTarget): string[] {
		return target.getRows().map(rowDisplayName);
	}

	private syncUi(result: TypeaheadStepResult, target: TypeaheadViewTarget): void {
		if (!result.open) {
			this.close(true);
			return;
		}
		this.element.hidden = false;
		if (this.entry.value !== result.query) {
			this.entry.value = result.query;
		}
		const isError = result.query.length > 0 && !result.hasMatch;
		this.element.classList.toggle('error', isError);
		this.entry.classList.toggle('error', isError);
		if (result.jumped && result.matchIndex >= 0) {
			target.selectAndScrollIndex(result.matchIndex);
		}
		this.renewTimeout();
	}

	private renewTimeout(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		if (!this.engine.open || this.disposed) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.close(true);
		}, this.timeoutMs);
	}

	// Called when the view or Thunar window receives a keydown outside editable inputs.
	handleKeyDown(event: KeyboardEvent): boolean {
		if (this.disposed) return false;
		if (isEditableTarget(event.target)) return false;
		if (!isTypeaheadTriggerKey(event)) return false;
		const target = this.getTarget();
		if (!target) return false;
		const names = this.currentNames(target);
		const result = this.engine.start(event.key, names, target.getCursorIndex());
		this.element.ownerDocument.addEventListener('pointerdown', this.onDocumentPointerDown, true);
		this.syncUi(result, target);
		this.entry.focus({ preventScroll: true });
		if (typeof this.entry.setSelectionRange === 'function') {
			const len = this.entry.value.length;
			this.entry.setSelectionRange(len, len);
		}
		return true;
	}

	private onEntryKeyDown(event: KeyboardEvent): void {
		if (!this.engine.open || this.disposed) return;
		const target = this.getTarget();
		if (event.key === 'Escape' || event.key === 'Tab') {
			event.preventDefault();
			event.stopPropagation();
			this.close(true);
			return;
		}
		if (event.key === 'Enter') {
			event.preventDefault();
			event.stopPropagation();
			const matchIndex = this.engine.hasMatch ? this.engine.matchIndex : -1;
			this.close(true);
			if (target && matchIndex >= 0) {
				target.activateIndex(matchIndex);
			}
			return;
		}
		const isCtrlG = event.ctrlKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'g';
		if (event.key === 'ArrowDown' || (isCtrlG && !event.shiftKey)) {
			event.preventDefault();
			event.stopPropagation();
			if (target) {
				const result = this.engine.step(1, this.currentNames(target));
				this.syncUi(result, target);
			}
			return;
		}
		if (event.key === 'ArrowUp' || (isCtrlG && event.shiftKey)) {
			event.preventDefault();
			event.stopPropagation();
			if (target) {
				const result = this.engine.step(-1, this.currentNames(target));
				this.syncUi(result, target);
			}
			return;
		}
		if (event.key === 'Backspace' && !event.ctrlKey && !event.altKey && !event.metaKey) {
			event.preventDefault();
			event.stopPropagation();
			if (target) {
				const result = this.engine.backspace(this.currentNames(target));
				this.syncUi(result, target);
			} else {
				this.close(true);
			}
			return;
		}
		if (isTypeaheadInputChar(event)) {
			event.preventDefault();
			event.stopPropagation();
			if (target) {
				const result = this.engine.appendChar(event.key, this.currentNames(target));
				this.syncUi(result, target);
			}
			return;
		}
		// Let window-level shortcuts (e.g. Ctrl+F, Ctrl+L) close the popup and bubble.
		if (event.ctrlKey || event.altKey || event.metaKey) {
			this.close(false);
		}
	}

	private onEntryInput(): void {
		if (!this.engine.open || this.disposed) return;
		const target = this.getTarget();
		if (!target) {
			this.close(false);
			return;
		}
		if (this.entry.value === this.engine.query) return;
		const result = this.engine.setQuery(this.entry.value, this.currentNames(target));
		this.syncUi(result, target);
	}

	close(refocusView: boolean): void {
		if (!this.engine.open && this.element.hidden) return;
		this.engine.close();
		if (this.timer !== undefined) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		this.element.ownerDocument.removeEventListener('pointerdown', this.onDocumentPointerDown, true);
		this.element.hidden = true;
		this.element.classList.remove('error');
		this.entry.classList.remove('error');
		this.entry.value = '';
		if (refocusView && !this.disposed) {
			this.getTarget()?.grabFocus();
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.close(false);
		this.element.remove();
	}
}
