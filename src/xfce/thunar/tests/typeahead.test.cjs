const { registerHooks } = require('node:module');
const assert = require('node:assert/strict');
const { test } = require('node:test');
registerHooks({
	resolve(specifier, context, next) {
		try { return next(specifier, context); }
		catch (err) {
			if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
			throw err;
		}
	},
});
const { columns } = require('../thunar-enum-types.ts');
const {
	GTK_TREE_VIEW_SEARCH_DIALOG_TIMEOUT,
	ThunarTypeaheadEngine,
	ThunarTypeaheadPopup,
	findTypeaheadMatches,
	isEditableTarget,
	isTypeaheadTriggerKey,
	typeaheadPrefixMatch,
} = require('../thunar-typeahead.ts');

const NAME_COL = columns.indexOf('THUNAR_COLUMN_NAME');

function makeRow(name, uri = 'file:///home/user/' + name) {
	const values = new Array(columns.length).fill('');
	values[NAME_COL] = name;
	return {
		uri,
		directory: !name.includes('.'),
		values,
		iconUrl: '',
	};
}

function makeFakeDom() {
	function makeElement(tagName, doc) {
		const listeners = new Map();
		const classes = new Set();
		const attrs = new Map();
		const children = [];
		const el = {
			tagName: tagName.toUpperCase(),
			ownerDocument: doc,
			hidden: false,
			value: '',
			type: '',
			autocomplete: '',
			spellcheck: false,
			innerHTML: '',
			children,
			parentElement: null,
			focused: false,
			classList: {
				add(...names) { for (const n of names) classes.add(n); },
				remove(...names) { for (const n of names) classes.delete(n); },
				toggle(name, force) {
					if (force === undefined) {
						if (classes.has(name)) { classes.delete(name); return false; }
						classes.add(name); return true;
					}
					if (force) classes.add(name); else classes.delete(name);
					return Boolean(force);
				},
				contains(name) { return classes.has(name); },
			},
			set className(val) {
				classes.clear();
				for (const part of String(val).split(/\s+/).filter(Boolean)) classes.add(part);
			},
			get className() { return [...classes].join(' '); },
			setAttribute(k, v) { attrs.set(k, String(v)); },
			getAttribute(k) { return attrs.get(k) ?? null; },
			append(...nodes) {
				for (const node of nodes) {
					node.parentElement = el;
					children.push(node);
				}
			},
			remove() {
				if (el.parentElement) {
					const idx = el.parentElement.children.indexOf(el);
					if (idx >= 0) el.parentElement.children.splice(idx, 1);
					el.parentElement = null;
				}
			},
			contains(node) {
				if (!node) return false;
				if (node === el) return true;
				return children.some(c => c.contains(node));
			},
			addEventListener(type, fn) {
				if (!listeners.has(type)) listeners.set(type, new Set());
				listeners.get(type).add(fn);
			},
			removeEventListener(type, fn) {
				listeners.get(type)?.delete(fn);
			},
			dispatch(type, event = {}) {
				const ev = {
					preventDefault() { this.defaultPrevented = true; },
					stopPropagation() { this.propagationStopped = true; },
					defaultPrevented: false,
					propagationStopped: false,
					target: el,
					...event,
				};
				for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
				return ev;
			},
			focus() {
				doc.activeElement = el;
				el.focused = true;
			},
			setSelectionRange() {},
		};
		return el;
	}

	const docListeners = new Map();
	const doc = {
		activeElement: null,
		createElement(tag) { return makeElement(tag, doc); },
		addEventListener(type, fn) {
			if (!docListeners.has(type)) docListeners.set(type, new Set());
			docListeners.get(type).add(fn);
		},
		removeEventListener(type, fn) {
			docListeners.get(type)?.delete(fn);
		},
		dispatch(type, event = {}) {
			for (const fn of [...(docListeners.get(type) ?? [])]) fn(event);
		},
	};
	const container = makeElement('div', doc);
	return { doc, container, makeElement };
}

function makeKeyEvent(key, overrides = {}) {
	return {
		key,
		ctrlKey: false,
		altKey: false,
		metaKey: false,
		shiftKey: false,
		isComposing: false,
		defaultPrevented: false,
		target: null,
		preventDefault() { this.defaultPrevented = true; },
		stopPropagation() { this.propagationStopped = true; },
		...overrides,
	};
}

test('prefix matching is case-insensitive and uses GTK timeout constant', () => {
	assert.equal(GTK_TREE_VIEW_SEARCH_DIALOG_TIMEOUT, 5000);
	assert.equal(typeaheadPrefixMatch('Documents', 'doc'), true);
	assert.equal(typeaheadPrefixMatch('Documents', 'DOC'), true);
	assert.equal(typeaheadPrefixMatch('Documents', 'cum'), false);
	assert.equal(typeaheadPrefixMatch('Documents', ''), false);
	assert.deepEqual(
		findTypeaheadMatches(['Alpha', 'Beta', 'Documents', 'Downloads', 'readme.txt'], 'do'),
		[2, 3],
	);
});

test('incremental typing narrows match and handles no-match gracefully', () => {
	const names = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'README.md'];
	const engine = new ThunarTypeaheadEngine();

	let res = engine.start('d', names);
	assert.equal(res.open, true);
	assert.equal(res.query, 'd');
	assert.equal(res.matchIndex, 0);
	assert.equal(res.hasMatch, true);

	res = engine.appendChar('o', names);
	assert.equal(res.query, 'do');
	assert.equal(res.matchIndex, 1);
	assert.equal(res.hasMatch, true);

	res = engine.appendChar('w', names);
	assert.equal(res.query, 'dow');
	assert.equal(res.matchIndex, 2);
	assert.equal(res.hasMatch, true);

	res = engine.appendChar('z', names);
	assert.equal(res.query, 'dowz');
	assert.equal(res.hasMatch, false);
	assert.equal(res.jumped, false);
	assert.equal(res.matchIndex, 2);

	res = engine.backspace(names);
	assert.equal(res.query, 'dow');
	assert.equal(res.hasMatch, true);
	assert.equal(res.matchIndex, 2);
});

test('repeated single-character cycling wraps around when no double-char match exists', () => {
	const names = ['Desktop', 'Documents', 'Downloads', 'Pictures'];
	const engine = new ThunarTypeaheadEngine();

	assert.equal(engine.start('d', names).matchIndex, 0);
	assert.equal(engine.appendChar('d', names).matchIndex, 1);
	assert.equal(engine.query, 'd');
	assert.equal(engine.appendChar('d', names).matchIndex, 2);
	assert.equal(engine.appendChar('d', names).matchIndex, 0);

	// When a file actually starts with 'dd', typing 'd' then 'd' matches it.
	const namesWithDd = ['Desktop', 'dd-image.iso', 'Documents'];
	const engine2 = new ThunarTypeaheadEngine();
	assert.equal(engine2.start('d', namesWithDd).matchIndex, 0);
	const second = engine2.appendChar('d', namesWithDd);
	assert.equal(second.query, 'dd');
	assert.equal(second.matchIndex, 1);
});

test('ArrowDown and ArrowUp cycle through matches with wrap-around', () => {
	const names = ['alpha.txt', 'beta.txt', 'delta.txt', 'dog.png', 'dust.log'];
	const engine = new ThunarTypeaheadEngine();

	assert.equal(engine.start('d', names).matchIndex, 2);
	assert.equal(engine.step(1, names).matchIndex, 3);
	assert.equal(engine.step(1, names).matchIndex, 4);
	assert.equal(engine.step(1, names).matchIndex, 2);
	assert.equal(engine.step(-1, names).matchIndex, 4);
	assert.equal(engine.step(-1, names).matchIndex, 3);
});

test('trigger key and editable target guards ignore inputs and modifier chords', () => {
	assert.equal(isTypeaheadTriggerKey(makeKeyEvent('a')), true);
	assert.equal(isTypeaheadTriggerKey(makeKeyEvent('.')), true);
	assert.equal(isTypeaheadTriggerKey(makeKeyEvent('-')), true);
	assert.equal(isTypeaheadTriggerKey(makeKeyEvent(' ')), false);
	assert.equal(isTypeaheadTriggerKey(makeKeyEvent('f', { ctrlKey: true })), false);
	assert.equal(isTypeaheadTriggerKey(makeKeyEvent('d', { altKey: true })), false);
	assert.equal(isTypeaheadTriggerKey(makeKeyEvent('k', { metaKey: true })), false);
	assert.equal(isTypeaheadTriggerKey(makeKeyEvent('Enter')), false);
	assert.equal(isTypeaheadTriggerKey(makeKeyEvent('Escape')), false);

	assert.equal(isEditableTarget({ tagName: 'INPUT' }), true);
	assert.equal(isEditableTarget({ tagName: 'TEXTAREA' }), true);
	assert.equal(isEditableTarget({ tagName: 'SELECT' }), true);
	assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
	assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: false }), false);
	assert.equal(isEditableTarget(null), false);
});

test('ThunarTypeaheadPopup handles jump-to, cycling, Backspace, Escape, Enter, error state, and input guard', () => {
	const { doc, container, makeElement } = makeFakeDom();
	const rows = [
		makeRow('Desktop'),
		makeRow('Documents'),
		makeRow('Downloads'),
		makeRow('Pictures'),
		makeRow('readme.md'),
	];
	let selectedIndex = -1;
	let activatedIndex = -1;
	let focusCount = 0;

	const target = {
		getRows: () => rows,
		getCursorIndex: () => selectedIndex,
		selectAndScrollIndex(idx) { selectedIndex = idx; return rows[idx]; },
		activateIndex(idx) { activatedIndex = idx; return true; },
		grabFocus() { focusCount++; },
	};

	const popup = new ThunarTypeaheadPopup({ container, getTarget: () => target, timeoutMs: 5000 });
	assert.equal(popup.isOpen(), false);
	assert.equal(popup.element.hidden, true);

	// Typing inside a location bar / input is ignored.
	const locationInput = makeElement('input', doc);
	assert.equal(popup.handleKeyDown(makeKeyEvent('d', { target: locationInput })), false);
	assert.equal(popup.isOpen(), false);

	// Typing 'd' in the view opens popup and selects Desktop (0).
	const viewDiv = makeElement('div', doc);
	assert.equal(popup.handleKeyDown(makeKeyEvent('d', { target: viewDiv })), true);
	assert.equal(popup.isOpen(), true);
	assert.equal(popup.element.hidden, false);
	assert.equal(popup.entry.value, 'd');
	assert.equal(selectedIndex, 0);
	assert.equal(popup.element.classList.contains('error'), false);

	// ArrowDown jumps to Documents (1), Ctrl+G jumps to Downloads (2), ArrowUp goes back to Documents (1).
	popup.entry.dispatch('keydown', makeKeyEvent('ArrowDown'));
	assert.equal(selectedIndex, 1);
	popup.entry.dispatch('keydown', makeKeyEvent('g', { ctrlKey: true }));
	assert.equal(selectedIndex, 2);
	popup.entry.dispatch('keydown', makeKeyEvent('ArrowUp'));
	assert.equal(selectedIndex, 1);

	// Typing 'z' leads to no match ('dz') -> sets .error class, keeps popup open.
	popup.entry.dispatch('keydown', makeKeyEvent('z'));
	assert.equal(popup.entry.value, 'dz');
	assert.equal(popup.element.classList.contains('error'), true);
	assert.equal(popup.isOpen(), true);

	// Backspace deletes 'z' -> returns to 'd' and clears .error class.
	popup.entry.dispatch('keydown', makeKeyEvent('Backspace'));
	assert.equal(popup.entry.value, 'd');
	assert.equal(popup.element.classList.contains('error'), false);

	// Backspace again empties query and closes popup while keeping selection.
	popup.entry.dispatch('keydown', makeKeyEvent('Backspace'));
	assert.equal(popup.isOpen(), false);
	assert.equal(popup.element.hidden, true);
	assert.equal(selectedIndex, 1);
	assert.ok(focusCount >= 1);

	// Type 'r' -> selects readme.md (4), Escape closes and keeps selection without activating.
	assert.equal(popup.handleKeyDown(makeKeyEvent('r', { target: viewDiv })), true);
	assert.equal(selectedIndex, 4);
	popup.entry.dispatch('keydown', makeKeyEvent('Escape'));
	assert.equal(popup.isOpen(), false);
	assert.equal(selectedIndex, 4);
	assert.equal(activatedIndex, -1);

	// Type 'p' -> selects Pictures (3), Enter closes and activates Pictures (3).
	assert.equal(popup.handleKeyDown(makeKeyEvent('p', { target: viewDiv })), true);
	assert.equal(selectedIndex, 3);
	popup.entry.dispatch('keydown', makeKeyEvent('Enter'));
	assert.equal(popup.isOpen(), false);
	assert.equal(activatedIndex, 3);

	// Clicking outside dismisses popup.
	assert.equal(popup.handleKeyDown(makeKeyEvent('d', { target: viewDiv })), true);
	assert.equal(popup.isOpen(), true);
	doc.dispatch('pointerdown', { target: viewDiv });
	assert.equal(popup.isOpen(), false);

	popup.dispose();
});

test('ThunarTypeaheadPopup auto-dismisses after idle timeout', async () => {
	const { doc, container, makeElement } = makeFakeDom();
	const rows = [makeRow('alpha.txt')];
	let selectedIndex = -1;
	const target = {
		getRows: () => rows,
		getCursorIndex: () => selectedIndex,
		selectAndScrollIndex(idx) { selectedIndex = idx; return rows[idx]; },
		activateIndex: () => true,
		grabFocus: () => {},
	};
	const popup = new ThunarTypeaheadPopup({ container, getTarget: () => target, timeoutMs: 25 });
	const viewDiv = makeElement('div', doc);
	assert.equal(popup.handleKeyDown(makeKeyEvent('a', { target: viewDiv })), true);
	assert.equal(popup.isOpen(), true);
	await new Promise(resolve => setTimeout(resolve, 60));
	assert.equal(popup.isOpen(), false);
	assert.equal(popup.element.hidden, true);
	popup.dispose();
});
