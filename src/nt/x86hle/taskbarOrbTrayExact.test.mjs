import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = process.cwd();
const CSS_PATH = path.join(ROOT, 'src/nt/x86hle/taskbarOrbTrayExact.css');
const KERNEL_TS_PATH = path.join(ROOT, 'src/nt/x86hle/kernelDesktop.ts');
const KERNEL_CSS_PATH = path.join(ROOT, 'src/nt/x86hle/kernelDesktop.css');
const HTML_RENDERER_PATH = path.join(ROOT, 'src/nt/x86hle/htmlRenderer.ts');

const exactCss = fs.readFileSync(CSS_PATH, 'utf8');
const kernelTs = fs.readFileSync(KERNEL_TS_PATH, 'utf8');
const kernelCss = fs.readFileSync(KERNEL_CSS_PATH, 'utf8');
const htmlRendererTs = fs.readFileSync(HTML_RENDERER_PATH, 'utf8');

function stripComments(css) {
	return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function getRuleBody(css, selectorSnippet, { last = false } = {}) {
	const clean = stripComments(css);
	const idx = last ? clean.lastIndexOf(selectorSnippet) : clean.indexOf(selectorSnippet);
	assert.notEqual(idx, -1, `Expected selector snippet "${selectorSnippet}" in taskbarOrbTrayExact.css`);
	const openBrace = clean.indexOf('{', idx);
	assert.notEqual(openBrace, -1, `Expected opening brace after "${selectorSnippet}"`);
	const closeBrace = clean.indexOf('}', openBrace);
	assert.notEqual(closeBrace, -1, `Expected closing brace for "${selectorSnippet}"`);
	return clean.slice(openBrace + 1, closeBrace);
}

test('Class selector alignment: every .w32-kdesk* and .w32-* class matches kernelDesktop.ts / kernelDesktop.css / htmlRenderer.ts', () => {
	const clean = stripComments(exactCss);
	const selectorRegion = clean.replace(/\{[^}]*\}/g, ' ');
	const kdeskClasses = [...new Set(selectorRegion.match(/\.w32-kdesk[a-zA-Z0-9_-]*/g) ?? [])];
	const htmlClasses = [...new Set(selectorRegion.match(/\.w32-(?:desktop|window|shell|tb)[a-zA-Z0-9_-]*/g) ?? [])];

	assert.ok(kdeskClasses.length >= 15, `Expected at least 15 .w32-kdesk* classes, got ${kdeskClasses.length}`);
	assert.ok(htmlClasses.length >= 5, `Expected at least 5 .w32-* htmlRenderer classes, got ${htmlClasses.length}`);

	// Era root modifiers are assembled dynamically via `w32-kdesk--${theme.profile}` and `w32-kdesk--${theme.chromeStyle}`
	const validDynamicEras = new Set([
		'.w32-kdesk--classic95',
		'.w32-kdesk--classic98',
		'.w32-kdesk--classic2k',
		'.w32-kdesk--win2k',
		'.w32-kdesk--winme',
		'.w32-kdesk--lunaXp',
		'.w32-kdesk--aero7',
		'.w32-kdesk--fluent10',
		'.w32-kdesk--mica11',
	]);

	for (const cls of kdeskClasses) {
		const bare = cls.slice(1);
		if (validDynamicEras.has(cls)) {
			const suffix = bare.replace('w32-kdesk--', '');
			assert.ok(
				kernelTs.includes(`'${suffix}'`),
				`Dynamic era modifier ${cls} must correspond to a profile or chromeStyle in kernelDesktop.ts`,
			);
			continue;
		}
		assert.ok(
			kernelTs.includes(bare) || kernelCss.includes(bare),
			`Class ${cls} must exist in kernelDesktop.ts or kernelDesktop.css`,
		);
	}

	for (const cls of htmlClasses) {
		const bare = cls.slice(1);
		assert.ok(
			htmlRendererTs.includes(bare),
			`Class ${cls} must exist in htmlRenderer.ts`,
		);
	}
});

test('Exact Windows era taskbar heights: Classic 28px, XP Luna 30px, Win7 Aero 40px, Win10 Fluent 40px, Win11 Mica 48px', () => {
	const classicBar = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--classic95 .w32-kdesk-taskbar');
	assert.match(classicBar, /height:\s*28px\s*;/);

	const xpBar = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--lunaXp .w32-kdesk-taskbar');
	assert.match(xpBar, /height:\s*30px\s*;/);

	const aeroBar = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--aero7 .w32-kdesk-taskbar');
	assert.match(aeroBar, /height:\s*40px\s*;/);

	const fluentBar = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--fluent10 .w32-kdesk-taskbar');
	assert.match(fluentBar, /height:\s*40px\s*;/);

	const micaBar = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--mica11 .w32-kdesk-taskbar');
	assert.match(micaBar, /height:\s*48px\s*;/);
});

test('Performance enforcement: GPU-only transitions, <= 100ms duration, 0ms delay, 0ms :active, touch-action: manipulation, contain: layout style', () => {
	const clean = stripComments(exactCss);

	// 1. No transition-delay or animation-delay.
	assert.equal(/transition-delay\s*:/i.test(clean), false, 'Must not declare transition-delay');
	assert.equal(/animation-delay\s*:/i.test(clean), false, 'Must not declare animation-delay');

	// 2. No non-composited transition properties.
	const forbiddenTransitionProp =
		/transition\s*:[^;]*\b(all|background|background-color|background-image|box-shadow|border|border-color|width|height|top|left|right|bottom|margin|padding|filter|backdrop-filter|color)\b/i;
	assert.equal(
		forbiddenTransitionProp.test(clean),
		false,
		'Must only transition GPU-composited properties (transform, opacity)',
	);

	// 3. Every transition duration is <= 100ms and has no shorthand delay.
	const transitionDecls = clean.match(/transition\s*:[^;]+;/gi) ?? [];
	assert.ok(transitionDecls.length >= 10, `Expected >= 10 GPU transitions, found ${transitionDecls.length}`);
	for (const decl of transitionDecls) {
		const normalized = decl
			.replace(/^transition\s*:/i, '')
			.replace(/;$/, '')
			.replace(/\([^)]*\)/g, '()');
		const parts = normalized.split(',');
		for (const part of parts) {
			const timeTokens = [...part.matchAll(/(\d+(?:\.\d+)?)(ms|s)\b/gi)];
			assert.equal(
				timeTokens.length,
				1,
				`Transition clause "${part.trim()}" must specify exactly 1 duration and 0 delay`,
			);
			const value = Number(timeTokens[0][1]);
			const unit = timeTokens[0][2].toLowerCase();
			const ms = unit === 's' ? value * 1000 : value;
			assert.ok(ms <= 100, `Transition duration ${timeTokens[0][0]} exceeds 100ms in "${decl.trim()}"`);
		}
	}

	// 4. Instant 0ms on :active states.
	assert.match(clean, /:active[\s\S]*?transition-duration:\s*0ms\s*;/);

	// 5. touch-action: manipulation and contain: layout style enforced.
	assert.match(clean, /touch-action:\s*manipulation\s*;/);
	assert.match(clean, /contain:\s*layout style\s*;/);
});

test('Windows 7 Aero Superbar: 2-layer glass edge, dual-half sheen, 3-state 38x38 Start Orb, 60x38 tiles, 2-line Segoe UI 12px clock, 15px Show Desktop pill', () => {
	const aeroBar = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--aero7 .w32-kdesk-taskbar');
	assert.match(aeroBar, /border-top:\s*1px solid rgba\(0,\s*0,\s*0,\s*0\.65\)/);
	assert.match(aeroBar, /inset 0 1px 0 rgba\(255,\s*255,\s*255,\s*0\.45\)/);
	assert.match(aeroBar, /overflow:\s*visible/);

	const aeroGlass = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--aero7 .w32-kdesk-taskbar::before');
	assert.match(aeroGlass, /backdrop-filter:\s*blur\(14px\)\s+saturate\(145%\)/);
	assert.match(aeroGlass, /48%/);
	assert.match(aeroGlass, /50%/);

	const orb = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--aero7 .w32-kdesk-startbtn--orb');
	assert.match(orb, /width:\s*38px/);
	assert.match(orb, /height:\s*38px/);
	assert.match(orb, /border-radius:\s*50%/);
	assert.match(orb, /margin:\s*-2px/);
	assert.match(orb, /radial-gradient\(/);
	assert.match(orb, /55ms/);

	const orbHover = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--aero7 .w32-kdesk-startbtn--orb::before {', { last: true });
	assert.match(orbHover, /radial-gradient\(/);
	assert.match(orbHover, /rgba\(72,\s*224,\s*255/);

	const orbPressed = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--aero7 .w32-kdesk-startbtn--orb::after {', { last: true });
	assert.match(orbPressed, /inset 0 2px 5px/);
	assert.match(exactCss, /\.w32-kdesk-startbtn--orb:hover::before/);
	assert.match(exactCss, /\.w32-kdesk-startbtn--orb:active::after/);
	assert.match(exactCss, /\.w32-kdesk-startbtn--orb\.is-open::after/);

	const superbarTile = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--aero7 .w32-kdesk-qlbtn,');
	assert.match(superbarTile, /width:\s*60px/);
	assert.match(superbarTile, /height:\s*38px/);

	const aeroTask = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--aero7 .w32-kdesk-taskbtn');
	assert.match(aeroTask, /min-width:\s*60px/);
	assert.match(aeroTask, /height:\s*38px/);
	assert.match(aeroTask, /rgba\(255,\s*255,\s*255,\s*0\.42\)/);
	assert.match(aeroTask, /rgba\(0,\s*0,\s*0,\s*0\.5\)/);

	assert.match(exactCss, /\.w32-kdesk-taskbtn\.is-grouped::after/);

	const aeroClock = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--aero7 .w32-kdesk-clock-stack');
	assert.match(aeroClock, /'Segoe UI'/);
	assert.match(aeroClock, /font-size:\s*12px/);
	assert.match(aeroClock, /text-shadow:/);

	const aeroPeek = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--aero7 .w32-kdesk-peek--aero7,');
	assert.match(aeroPeek, /width:\s*15px/);
	assert.match(aeroPeek, /border-left:\s*1px solid rgba\(0,\s*0,\s*0,\s*0\.55\)/);
	assert.match(aeroPeek, /inset 1px 0 0 rgba\(255,\s*255,\s*255,\s*0\.42\)/);
});

test('Windows XP Luna Taskbar: 4-stop Luna Blue gradient, curved green Start button, etched gripper dots, blue task buttons, sky-blue tray', () => {
	const xpBar = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--lunaXp .w32-kdesk-taskbar');
	assert.match(xpBar, /#3168d5/i);
	assert.match(xpBar, /#4993e6/i);
	assert.match(xpBar, /#2157d7/i);
	assert.match(xpBar, /#1941a5/i);

	const xpStart = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--lunaXp .w32-kdesk-startbtn');
	assert.match(xpStart, /#388e2f/i);
	assert.match(xpStart, /#5db852/i);
	assert.match(xpStart, /#2c7a24/i);
	assert.match(xpStart, /border-radius:\s*0 11px 11px 0/);
	assert.match(xpStart, /font-style:\s*italic/);
	assert.match(xpStart, /font-weight:\s*700/);

	const xpGripper = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--lunaXp .w32-kdesk-quicklaunch::before');
	assert.match(xpGripper, /radial-gradient\(/);

	const xpTask = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--lunaXp .w32-kdesk-taskbtn');
	assert.match(xpTask, /#3c81f3/i);
	assert.match(xpTask, /#1b4bb8/i);

	const xpTaskActive = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--lunaXp .w32-kdesk-taskbtn.is-active');
	assert.match(xpTaskActive, /#1b4bb8/i);

	const xpTray = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--lunaXp .w32-kdesk-tray');
	assert.match(xpTray, /#1290e8/i);
	assert.match(xpTray, /#0d75d4/i);
	assert.match(xpTray, /border-left:\s*1px solid #095bc9/i);
	assert.match(xpTray, /inset 1px 0 0 #34a8f8/i);
});

test('Windows 95/98/ME/2000/NT4 Classic Taskbar: #c0c0c0/#d4d0c8 surface, EDGE_RAISED Start, 3px gripper, 2px checkerboard active button, EDGE_SUNKEN tray', () => {
	const classicBar = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--classic95 .w32-kdesk-taskbar');
	assert.match(classicBar, /background:\s*#c0c0c0/i);
	assert.match(classicBar, /border-top:\s*1px solid #dfdfdf/i);
	assert.match(classicBar, /inset 0 1px 0 #ffffff/i);

	const win2kBar = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--classic2k .w32-kdesk-taskbar,');
	assert.match(win2kBar, /background:\s*#d4d0c8/i);

	const classicStart = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--classic95 .w32-kdesk-startbtn,');
	assert.match(classicStart, /border-top:\s*1px solid #ffffff/i);
	assert.match(classicStart, /border-right:\s*1px solid #000000/i);
	assert.match(classicStart, /inset 1px 1px 0 #dfdfdf/i);
	assert.match(classicStart, /inset -1px -1px 0 #808080/i);

	const classicGripper = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--classic95 .w32-kdesk-quicklaunch::before,');
	assert.match(classicGripper, /width:\s*3px/);

	const classicActive = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--classic95 .w32-kdesk-taskbtn.is-active,');
	assert.match(classicActive, /conic-gradient\(/);
	assert.match(classicActive, /#ffffff/i);
	assert.match(classicActive, /#dfdfdf/i);
	assert.match(classicActive, /background-size:\s*2px 2px/);

	const classicTray = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--classic95 .w32-kdesk-tray,');
	assert.match(classicTray, /border-top:\s*1px solid #808080/i);
	assert.match(classicTray, /border-right:\s*1px solid #ffffff/i);
});

test('Windows 10 Fluent & Windows 11 Mica: 3px accent bar, 5px sliver, 40x40 4px tiles, 6px->16px pills, Quick Settings & Date/Time pills', () => {
	const win10Accent = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--fluent10 .w32-kdesk-taskbtn::after');
	assert.match(win10Accent, /height:\s*3px/);
	assert.match(win10Accent, /transform:\s*scaleX\(/);

	const win10ActiveAccent = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--fluent10 .w32-kdesk-taskbtn.is-active::after');
	assert.match(win10ActiveAccent, /transform:\s*scaleX\(1\)/);

	const win10Sliver = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--fluent10 .w32-kdesk-peek--sliver');
	assert.match(win10Sliver, /width:\s*5px/);

	const win11Tiles = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--mica11 .w32-kdesk-startbtn--mica11,');
	assert.match(win11Tiles, /width:\s*40px/);
	assert.match(win11Tiles, /height:\s*40px/);
	assert.match(win11Tiles, /border-radius:\s*4px/);

	const win11Task = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--mica11 .w32-kdesk-taskbtn');
	assert.match(win11Task, /--kdesk-win11-pill-inactive:\s*6px/);
	assert.match(win11Task, /--kdesk-win11-pill-active:\s*16px/);
	assert.match(win11Task, /border-radius:\s*4px/);

	const win11Pill = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--mica11 .w32-kdesk-taskbtn::after');
	assert.match(win11Pill, /width:\s*16px/);
	assert.match(win11Pill, /transform:\s*scaleX\(0\.375\)/);

	const win11PillActive = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--mica11 .w32-kdesk-taskbtn.is-active::after');
	assert.match(win11PillActive, /#60cdff/i);
	assert.match(win11PillActive, /transform:\s*scaleX\(1\)/);

	const win11LightActive = getRuleBody(exactCss, '.w32-desktop[data-w32-os="win11"] .w32-tb-win11-btn.is-active::after {', { last: true });
	assert.match(win11LightActive, /#0067c0/i);

	const win11Qs = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--mica11 .w32-kdesk-qs-pill');
	assert.match(win11Qs, /border-radius:\s*4px/);

	const win11Clock = getRuleBody(exactCss, '.w32-kdesk.w32-kdesk--mica11 .w32-kdesk-clock-stack');
	assert.match(win11Clock, /flex-direction:\s*column/);
	assert.match(win11Clock, /border-radius:\s*4px/);
});

test('Writing hygiene: zero em dashes or en dashes in taskbarOrbTrayExact.css', () => {
	assert.equal(/[\u2013\u2014]/.test(exactCss), false, 'taskbarOrbTrayExact.css must not contain em/en dashes');
});
