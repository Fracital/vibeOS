// GTK 3.24 GtkCssProvider and GtkStyleContext provider management
// (gtk/gtkcssprovider.c, gtk/gtkstylecontext.c), LGPL-2.1-or-later.
// Loads GTK CSS strings or files, translates GTK node/state selectors and
// @define-color rules, and injects managed <style> sheets into document.head
// ordered by GTK_STYLE_PROVIDER_PRIORITY_*.
import { GObject } from '../object';
import { translateSelector } from './engine';

export const GTK_STYLE_PROVIDER_PRIORITY_FALLBACK = 1;
export const GTK_STYLE_PROVIDER_PRIORITY_THEME = 200;
export const GTK_STYLE_PROVIDER_PRIORITY_SETTINGS = 400;
export const GTK_STYLE_PROVIDER_PRIORITY_APPLICATION = 600;
export const GTK_STYLE_PROVIDER_PRIORITY_USER = 800;

export type CssFileReader =
	| ((path: string) => Promise<string | Uint8Array>)
	| { readFile(path: string): Promise<Uint8Array | string> }
	| { readText(path: string): Promise<string> };

export type StyleContextTarget =
	| GtkStyleContext
	| { element: HTMLElement }
	| HTMLElement;

let defaultFileReader: CssFileReader | null = null;

export function setGtkCssProviderFileReader(reader: CssFileReader | null): void {
	defaultFileReader = reader;
}

function stripComments(text: string): string {
	return text.replace(/\/\*[\s\S]*?\*\//g, '');
}

function splitTop(text: string, delimiter: string): string[] {
	const parts: string[] = [];
	let start = 0;
	let quote = '';
	let depth = 0;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (quote) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = '';
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '(' || ch === '[' || ch === '{') depth++;
		else if (ch === ')' || ch === ']' || ch === '}') depth--;
		else if (ch === delimiter && depth === 0) {
			parts.push(text.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(text.slice(start));
	return parts;
}

interface ParsedRule {
	selector: string;
	body?: string;
}

function parseCssRules(text: string): ParsedRule[] {
	const cleaned = stripComments(text);
	const rules: ParsedRule[] = [];
	let start = 0;
	let quote = '';
	let depth = 0;
	let block = -1;
	let parens = 0;

	for (let i = 0; i < cleaned.length; i++) {
		const ch = cleaned[i];
		if (quote) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = '';
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '(' || ch === '[') parens++;
		else if (ch === ')' || ch === ']') parens = Math.max(0, parens - 1);
		if (parens > 0) continue;

		if (ch === '{') {
			if (depth++ === 0) block = i;
		} else if (ch === '}') {
			if (--depth < 0) throw new Error('Unbalanced CSS braces');
			if (depth === 0) {
				rules.push({
					selector: cleaned.slice(start, block).trim(),
					body: cleaned.slice(block + 1, i),
				});
				start = i + 1;
				block = -1;
			}
		} else if (ch === ';' && depth === 0) {
			const selector = cleaned.slice(start, i).trim();
			if (selector) rules.push({ selector });
			start = i + 1;
		}
	}
	if (depth !== 0 || quote !== '' || cleaned.slice(start).trim() !== '') {
		throw new Error('Incomplete CSS rule');
	}
	return rules;
}

function substituteColors(value: string, colors: ReadonlyMap<string, string>, seen = new Set<string>()): string {
	return value.replace(/@([a-zA-Z_][\w-]*)/g, (match, name: string) => {
		if (seen.has(name)) return match;
		const resolved = colors.get(name);
		if (resolved === undefined) return `var(--vgtk-color-${name})`;
		const nextSeen = new Set(seen);
		nextSeen.add(name);
		return substituteColors(resolved, colors, nextSeen);
	});
}

function compileDeclarations(body: string, colors: ReadonlyMap<string, string>): string {
	const out: string[] = [];
	for (const raw of splitTop(body, ';')) {
		const trimmed = raw.trim();
		if (!trimmed) continue;
		const colon = trimmed.indexOf(':');
		if (colon <= 0) continue;
		const prop = trimmed.slice(0, colon).trim();
		const val = substituteColors(trimmed.slice(colon + 1).trim(), colors);
		if (!prop || !val) continue;
		out.push(`${prop}:${val}`);
	}
	return out.join(';');
}

function scopeTranslatedSelector(translated: string, scopeSelector?: string): string[] {
	if (!scopeSelector) return [translated];
	const selfTarget = translated.replace(/^\*/, '');
	if (!selfTarget) return [scopeSelector];
	return [`${scopeSelector} ${translated}`, `${scopeSelector}${selfTarget}`];
}

function compileRuleList(rules: readonly ParsedRule[], colors: Map<string, string>, scopeSelector?: string): string[] {
	const output: string[] = [];
	for (const rule of rules) {
		if (rule.body === undefined) {
			const define = /^@define-color\s+([a-zA-Z_][\w-]*)\s+(.+)$/.exec(rule.selector);
			if (define) {
				colors.set(define[1], define[2].trim());
			}
			continue;
		}
		if (rule.selector.startsWith('@keyframes')) {
			output.push(`${rule.selector}{${rule.body.trim()}}`);
			continue;
		}
		if (rule.selector.startsWith('@media') || rule.selector.startsWith('@supports')) {
			const inner = compileRuleList(parseCssRules(rule.body), colors, scopeSelector);
			if (inner.length > 0) {
				output.push(`${rule.selector}{${inner.join('')}}`);
			}
			continue;
		}
		if (rule.selector.startsWith('@')) continue;

		const selectors = splitTop(rule.selector, ',')
			.map(s => s.trim())
			.filter(Boolean)
			.flatMap(s => scopeTranslatedSelector(translateSelector(s), scopeSelector));
		if (selectors.length === 0) continue;
		const decls = compileDeclarations(rule.body, colors);
		if (!decls) continue;
		output.push(`${selectors.join(',')}{${decls}}`);
	}
	return output;
}

function compileGtkCss(rawCss: string, scopeSelector?: string): string {
	if (!rawCss.trim()) return '';
	const rules = parseCssRules(rawCss);
	const colors = new Map<string, string>();
	// Collect @define-color declarations first so forward references resolve.
	for (const rule of rules) {
		if (rule.body === undefined) {
			const define = /^@define-color\s+([a-zA-Z_][\w-]*)\s+(.+)$/.exec(rule.selector);
			if (define) colors.set(define[1], define[2].trim());
		}
	}
	const compiledRules = compileRuleList(rules, colors, scopeSelector);
	const parts: string[] = [];
	if (colors.size > 0) {
		const vars: string[] = [];
		for (const [name, rawVal] of colors.entries()) {
			vars.push(`--vgtk-color-${name}:${substituteColors(rawVal, colors)}`);
		}
		const target = scopeSelector || ':root';
		parts.push(`${target}{${vars.join(';')}}`);
	}
	parts.push(...compiledRules);
	return parts.join('\n');
}

async function readCssFromPath(path: string, reader?: CssFileReader): Promise<string> {
	const activeReader = reader ?? defaultFileReader;
	if (activeReader) {
		if (typeof activeReader === 'function') {
			const data = await activeReader(path);
			return typeof data === 'string' ? data : new TextDecoder().decode(data);
		}
		if ('readText' in activeReader) {
			return activeReader.readText(path);
		}
		const data = await activeReader.readFile(path);
		return typeof data === 'string' ? data : new TextDecoder().decode(data);
	}
	if (typeof globalThis.fetch === 'function') {
		const response = await globalThis.fetch(path);
		if (!response.ok) {
			throw new Error(`Failed to load CSS from ${path}: HTTP ${response.status}`);
		}
		return response.text();
	}
	throw new Error(`No CSS file reader available for ${path}`);
}

export class GtkCssProvider extends GObject {
	private rawCss = '';
	private readonly listeners = new Set<() => void>();

	constructor() {
		super();
	}

	// gtk_css_provider_load_from_data
	loadFromData(css: string): boolean {
		const text = typeof css === 'string' ? css : String(css);
		try {
			if (text.trim()) parseCssRules(text);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.emit('parsing-error', message);
			return false;
		}
		this.rawCss = text;
		for (const listener of [...this.listeners]) listener();
		this.emit('changed');
		return true;
	}

	// gtk_css_provider_load_from_path
	async loadFromPath(path: string, reader?: CssFileReader): Promise<boolean> {
		const trimmed = typeof path === 'string' ? path.trim() : '';
		if (!trimmed) {
			this.emit('parsing-error', 'Empty CSS path');
			return false;
		}
		try {
			const text = await readCssFromPath(trimmed, reader);
			return this.loadFromData(text);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.emit('parsing-error', message);
			return false;
		}
	}

	// gtk_css_provider_to_string
	override toString(): string {
		return this.rawCss;
	}

	getCompiledCss(scopeSelector?: string): string {
		return compileGtkCss(this.rawCss, scopeSelector);
	}

	/** @internal */
	_subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}
}

interface ManagedSheetEntry {
	provider: GtkCssProvider;
	priority: number;
	seq: number;
	isScoped: boolean;
	scopeId: string | null;
	scopeSelector?: string;
	styleEl: HTMLStyleElement;
	unsubscribe: () => void;
}

const docSheets = new WeakMap<Document, ManagedSheetEntry[]>();
const screenProviders = new WeakMap<Document, Map<GtkCssProvider, ManagedSheetEntry>>();
const elementContexts = new WeakMap<HTMLElement, GtkStyleContext>();
let nextScopeSerial = 0;
let nextEntrySerial = 0;

function compareEntries(a: ManagedSheetEntry, b: ManagedSheetEntry): number {
	if (a.priority !== b.priority) return a.priority - b.priority;
	if (a.isScoped !== b.isScoped) return a.isScoped ? 1 : -1;
	return a.seq - b.seq;
}

function getDocSheetList(doc: Document): ManagedSheetEntry[] {
	let list = docSheets.get(doc);
	if (!list) {
		list = [];
		docSheets.set(doc, list);
	}
	return list;
}

function placeSheetInHead(doc: Document, entry: ManagedSheetEntry): void {
	const head = doc.head;
	if (!head) return;
	const list = getDocSheetList(doc);
	list.sort(compareEntries);
	const idx = list.indexOf(entry);
	let refNode: HTMLStyleElement | null = null;
	for (let i = idx + 1; i < list.length; i++) {
		if (list[i].styleEl.parentNode === head) {
			refNode = list[i].styleEl;
			break;
		}
	}
	entry.styleEl.setAttribute('data-vgtk-css-priority', String(entry.priority));
	entry.styleEl.setAttribute('data-vgtk-css-order', String(entry.seq));
	if (refNode) head.insertBefore(entry.styleEl, refNode);
	else head.appendChild(entry.styleEl);
}

function attachManagedSheet(
	doc: Document,
	map: Map<GtkCssProvider, ManagedSheetEntry>,
	provider: GtkCssProvider,
	priority: number,
	scopeId: string | null,
	scopeSelector?: string,
): void {
	const existing = map.get(provider);
	if (existing) {
		existing.priority = priority;
		existing.seq = ++nextEntrySerial;
		existing.styleEl.textContent = provider.getCompiledCss(scopeSelector);
		placeSheetInHead(doc, existing);
		return;
	}
	const styleEl = doc.createElement('style');
	styleEl.setAttribute('data-vgtk-css-provider', '');
	styleEl.setAttribute('data-vgtk-css-scope', scopeId ?? 'screen');
	styleEl.textContent = provider.getCompiledCss(scopeSelector);

	const entry: ManagedSheetEntry = {
		provider,
		priority,
		seq: ++nextEntrySerial,
		isScoped: scopeId !== null,
		scopeId,
		scopeSelector,
		styleEl,
		unsubscribe: () => {},
	};
	entry.unsubscribe = provider._subscribe(() => {
		entry.styleEl.textContent = provider.getCompiledCss(entry.scopeSelector);
	});
	map.set(provider, entry);
	getDocSheetList(doc).push(entry);
	placeSheetInHead(doc, entry);
}

function detachManagedSheet(doc: Document, map: Map<GtkCssProvider, ManagedSheetEntry>, provider: GtkCssProvider): void {
	const entry = map.get(provider);
	if (!entry) return;
	map.delete(provider);
	entry.unsubscribe();
	entry.styleEl.remove();
	const list = docSheets.get(doc);
	if (list) {
		const idx = list.indexOf(entry);
		if (idx >= 0) list.splice(idx, 1);
	}
}

export class GtkStyleContext extends GObject {
	private readonly element: HTMLElement;
	private readonly providers = new Map<GtkCssProvider, ManagedSheetEntry>();
	private scopeId: string | null = null;

	constructor(target: HTMLElement | { element: HTMLElement }) {
		super();
		this.element = target instanceof Object && 'element' in target ? target.element : target;
		elementContexts.set(this.element, this);
	}

	getElement(): HTMLElement {
		return this.element;
	}

	addClass(name: string): void {
		this.element.classList.add(name);
	}

	removeClass(name: string): void {
		this.element.classList.remove(name);
	}

	hasClass(name: string): boolean {
		return this.element.classList.contains(name);
	}

	listClasses(): string[] {
		return [...this.element.classList];
	}

	private ensureScope(): { scopeId: string; scopeSelector: string } {
		if (!this.scopeId) {
			const existing = this.element.getAttribute('data-vgtk-css-scope');
			this.scopeId = existing || `vgtk-scope-${++nextScopeSerial}`;
			this.element.setAttribute('data-vgtk-css-scope', this.scopeId);
		}
		return {
			scopeId: this.scopeId,
			scopeSelector: `[data-vgtk-css-scope="${this.scopeId}"]`,
		};
	}

	// gtk_style_context_add_provider
	addProvider(provider: GtkCssProvider, priority = GTK_STYLE_PROVIDER_PRIORITY_APPLICATION): void {
		const doc = this.element.ownerDocument ?? globalThis.document;
		if (!doc) return;
		const { scopeId, scopeSelector } = this.ensureScope();
		attachManagedSheet(doc, this.providers, provider, priority, scopeId, scopeSelector);
	}

	// gtk_style_context_remove_provider
	removeProvider(provider: GtkCssProvider): void {
		const doc = this.element.ownerDocument ?? globalThis.document;
		if (!doc) return;
		detachManagedSheet(doc, this.providers, provider);
	}

	listProviders(): Array<{ provider: GtkCssProvider; priority: number }> {
		return [...this.providers.values()]
			.sort(compareEntries)
			.map(entry => ({ provider: entry.provider, priority: entry.priority }));
	}

	override dispose(): void {
		const doc = this.element.ownerDocument ?? globalThis.document;
		if (doc) {
			for (const provider of [...this.providers.keys()]) {
				detachManagedSheet(doc, this.providers, provider);
			}
		}
		elementContexts.delete(this.element);
		super.dispose();
	}
}

function resolveStyleContext(target: StyleContextTarget): GtkStyleContext {
	if (target instanceof GtkStyleContext) return target;
	const el = 'element' in target ? target.element : target;
	return elementContexts.get(el) ?? new GtkStyleContext(el);
}

// gtk_style_context_add_provider
export function gtkStyleContextAddProvider(
	styleContext: StyleContextTarget,
	provider: GtkCssProvider,
	priority = GTK_STYLE_PROVIDER_PRIORITY_APPLICATION,
): void {
	resolveStyleContext(styleContext).addProvider(provider, priority);
}

// gtk_style_context_remove_provider
export function gtkStyleContextRemoveProvider(
	styleContext: StyleContextTarget,
	provider: GtkCssProvider,
): void {
	resolveStyleContext(styleContext).removeProvider(provider);
}

function getScreenProviderMap(doc: Document): Map<GtkCssProvider, ManagedSheetEntry> {
	let map = screenProviders.get(doc);
	if (!map) {
		map = new Map();
		screenProviders.set(doc, map);
	}
	return map;
}

// gtk_style_context_add_provider_for_screen
export function gtkStyleContextAddProviderForScreen(
	provider: GtkCssProvider,
	priority = GTK_STYLE_PROVIDER_PRIORITY_APPLICATION,
	doc: Document = globalThis.document,
): void {
	if (!doc) return;
	attachManagedSheet(doc, getScreenProviderMap(doc), provider, priority, null, undefined);
}

// gtk_style_context_remove_provider_for_screen
export function gtkStyleContextRemoveProviderForScreen(
	provider: GtkCssProvider,
	doc: Document = globalThis.document,
): void {
	if (!doc) return;
	const map = screenProviders.get(doc);
	if (!map) return;
	detachManagedSheet(doc, map, provider);
}
