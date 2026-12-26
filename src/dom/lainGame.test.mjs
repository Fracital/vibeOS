import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const contentSrc = readFileSync(resolve(here, 'lainGameContent.ts'), 'utf8');
const gameSrc = readFileSync(resolve(here, 'lainGame.ts'), 'utf8');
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
