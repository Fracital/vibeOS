import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const contentSrc = readFileSync(resolve(here, 'lainGameContent.ts'), 'utf8');
const gameSrc = readFileSync(resolve(here, 'lainGame.ts'), 'utf8');
const cssSrc = readFileSync(resolve(here, 'lainGame.css'), 'utf8');
const appsSrc = readFileSync(resolve(here, 'apps.ts'), 'utf8');

const DISALLOWED_PUNCT_RE = /[\u2014\u2013\u201c\u201d\u2018\u2019\u2026]/;

test('lainGameContent exports URL, storage keys, 9 languages, and non-empty sections', async () => {
	const mod = await import('./lainGameContent.ts');
	assert.equal(mod.LAIN_GAME_URL, 'https://3d.laingame.net/game.html');
	assert.equal(mod.LAIN_STORAGE_KEYS.lang, 'lainTSX-lang');
	assert.equal(mod.LAIN_STORAGE_KEYS.keys, 'lainTSX-keys');
	assert.equal(mod.LAIN_STORAGE_KEYS.gamepadKeys, 'lainTSX-gamepad-keys');
	assert.equal(mod.LAIN_STORAGE_KEYS.save, 'lainTSX-save-v3');
	assert.equal(mod.LAIN_STORAGE_KEYS.dropdown, 'lainTSX-dropdown-visible');

	assert.equal(mod.LAIN_LANGUAGES.length, 9);
	const codes = mod.LAIN_LANGUAGES.map((l) => l.code);
	for (const expected of ['en', 'es-ES', 'de', 'fr', 'ja', 'ko', 'pt-BR', 'ru', 'zh-CN']) {
		assert.ok(codes.includes(expected), `missing language code ${expected}`);
	}

	assert.ok(mod.LAIN_MAIN_FAQ.length > 0, 'FAQ must be non-empty');
	assert.ok(mod.LAIN_NOTES_SECTIONS.length > 0, 'Notes must be non-empty');
	assert.ok(mod.LAIN_GUIDE_SECTIONS.length > 0, 'Guide must be non-empty');
	assert.ok(mod.LAIN_CREDITS.length > 0, 'Credits must be non-empty');
	assert.equal(mod.LAIN_DEFAULT_KEYBINDS.length, 14);
	assert.equal(mod.LAIN_DEFAULT_GAMEPAD_BINDS.length, 14);
});

test('lainGameContent.ts and lainGame.ts use plain ASCII punctuation', () => {
	assert.doesNotMatch(contentSrc, DISALLOWED_PUNCT_RE, 'lainGameContent.ts has disallowed punctuation');
	assert.doesNotMatch(gameSrc, DISALLOWED_PUNCT_RE, 'lainGame.ts has disallowed punctuation');
	const nonAsciiInGame = [...gameSrc].filter((ch) => ch.charCodeAt(0) > 127);
	assert.equal(nonAsciiInGame.length, 0, 'lainGame.ts should be pure ASCII');
});

test('lainGame.ts wires frameless CSD window, bindTitlebar, 5 nav buttons, Stomp proxy, style injection, and contextmenu guard', () => {
	assert.match(gameSrc, /export function openLainGame\(/);
	assert.match(gameSrc, /frameless:\s*true/);
	assert.match(gameSrc, /appId:\s*'game-lain-psx'/);
	assert.match(gameSrc, /width:\s*980/);
	assert.match(gameSrc, /height:\s*720/);
	assert.match(gameSrc, /minWidth:\s*680/);
	assert.match(gameSrc, /minHeight:\s*480/);
	assert.match(gameSrc, /win\.bindTitlebar\(headerbar\)/);
	assert.match(gameSrc, /unbindTitlebar\(\)/);

	for (const label of ['Main', 'Notes', 'Start', 'Options', 'Guide']) {
		assert.ok(gameSrc.includes(`label: '${label}'`), `missing nav button label ${label}`);
	}

	assert.match(gameSrc, /mountProxiedWebview\(iframe,\s*LAIN_GAME_URL,\s*\(\)\s*=>\s*!closed\)/);
	assert.match(gameSrc, /vo-lain-gtk-inject/);
	assert.match(gameSrc, /#header-bar,\s*#console-modal\s*\{\s*display:\s*none\s*!important;/);
	assert.match(gameSrc, /LAIN_STORAGE_KEYS\.dropdown,\s*'false'/);
	assert.match(gameSrc, /contextmenu[\s\S]*?ev\.preventDefault\(\)/);
	assert.match(gameSrc, /stopPropagation\(\)/);
});

test('apps.ts imports openLainGame and uses it for game-lain-psx', () => {
	assert.match(appsSrc, /import\s*\{\s*openLainGame\s*\}\s*from\s*'\.\/lainGame'/);
	const idx = appsSrc.indexOf("id: 'game-lain-psx'");
	assert.notEqual(idx, -1, 'game-lain-psx entry missing from apps.ts');
	const slice = appsSrc.slice(idx, idx + 450);
	assert.match(slice, /openLainGame\(api,\s*gameIcon\('lain-psx\.png'\)\)/);
	assert.doesNotMatch(slice, /openWebApp/);
});

function loadFocusGameFrame() {
	const start = gameSrc.indexOf('function focusGameFrame(');
	assert.notEqual(start, -1, 'focusGameFrame helper missing from lainGame.ts');
	const end = gameSrc.indexOf('\nfunction parseJsonObject(', start);
	assert.notEqual(end, -1, 'could not locate end of focusGameFrame');
	const body = gameSrc
		.slice(start, end)
		.replace(/\(iframe:\s*HTMLIFrameElement\):\s*void/, '(iframe)')
		.replace(/\s+as\s+HTMLElement\s*\|\s*null/g, '');
	return new Function('tryGetIframeDoc', `${body}\nreturn focusGameFrame;`)(
		(iframe) => {
			try {
				const doc = iframe.contentDocument;
				if (!doc || !doc.head) return null;
				return doc;
			} catch {
				return null;
			}
		},
	);
}

test('lainGame.ts restores focus on iframe load and when returning to Start', () => {
	assert.match(gameSrc, /function focusGameFrame\(iframe: HTMLIFrameElement\): void/);
	assert.match(gameSrc, /if \(next === 'start'\) \{\s*scheduleGameFocus\(\);\s*\}/);
	assert.match(gameSrc, /else if \(activeView === 'start'\) \{\s*scheduleGameFocus\(\);\s*\}/);
	assert.match(gameSrc, /win\.content\.replaceChildren\(root\);\s*setView\('start'\);/);
	assert.match(gameSrc, /cancelAnimationFrame\(focusRaf\)/);

	const focusGameFrame = loadFocusGameFrame();

	// Same-origin iframe with canvas missing tabindex.
	const canvasAttrs = new Map();
	const calls = [];
	const canvas = {
		hasAttribute: (k) => canvasAttrs.has(k),
		setAttribute: (k, v) => canvasAttrs.set(k, v),
		focus: (opts) => calls.push(['canvas', opts]),
	};
	const body = { focus: (opts) => calls.push(['body', opts]) };
	focusGameFrame({
		focus: (opts) => calls.push(['iframe', opts]),
		contentWindow: { focus: () => calls.push(['contentWindow']) },
		contentDocument: {
			head: {},
			body,
			querySelector: (sel) => (sel === 'canvas' ? canvas : null),
		},
	});
	assert.equal(canvasAttrs.get('tabindex'), '-1');
	assert.deepEqual(calls, [
		['iframe', { preventScroll: true }],
		['contentWindow'],
		['canvas', { preventScroll: true }],
	]);

	// Same-origin iframe without canvas falls back to doc.body.
	const bodyCalls = [];
	focusGameFrame({
		focus: (opts) => bodyCalls.push(['iframe', opts]),
		contentWindow: { focus: () => bodyCalls.push(['contentWindow']) },
		contentDocument: {
			head: {},
			body: { focus: (opts) => bodyCalls.push(['body', opts]) },
			querySelector: () => null,
		},
	});
	assert.deepEqual(bodyCalls, [
		['iframe', { preventScroll: true }],
		['contentWindow'],
		['body', { preventScroll: true }],
	]);

	// Cross-origin iframe throws on contentWindow/contentDocument access without crashing.
	const xOriginCalls = [];
	focusGameFrame({
		focus: (opts) => xOriginCalls.push(['iframe', opts]),
		get contentWindow() {
			throw new Error('SecurityError');
		},
		get contentDocument() {
			throw new Error('SecurityError');
		},
	});
	assert.deepEqual(xOriginCalls, [['iframe', { preventScroll: true }]]);
});

test('lainGame.css stays pure ASCII and keeps 5-button StackSwitcher responsive down to 680px', () => {
	assert.doesNotMatch(cssSrc, DISALLOWED_PUNCT_RE, 'lainGame.css has disallowed punctuation');
	const nonAscii = [...cssSrc].filter((ch) => ch.charCodeAt(0) > 127);
	assert.equal(nonAscii.length, 0, 'lainGame.css should be pure ASCII');
	assert.match(cssSrc, /container-type:\s*inline-size;/);
	assert.match(cssSrc, /container-name:\s*lain-window;/);
	assert.match(cssSrc, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\);/);
	assert.match(cssSrc, /@container\s+lain-window\s+\(max-width:\s*720px\)/);
	assert.match(cssSrc, /@media\s+\(max-width:\s*720px\)/);
	assert.match(cssSrc, /\.vo-lain-nav-btn\s*\{[\s\S]*?flex:\s*0\s+0\s+auto;/);
});
