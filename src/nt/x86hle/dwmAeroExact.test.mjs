import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cssPath = path.join(__dirname, 'dwmAeroExact.css');
const rustDir = path.resolve(__dirname, '../../../rust/crates/vibe-win/src/dwm_exact');
const cssText = fs.readFileSync(cssPath, 'utf8');

/** Parse top-level CSS rule blocks (stripping comments) into { selector, body } entries. */
function parseCssRules(src) {
	const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '');
	const rules = [];
	const re = /([^{}]+)\{([^{}]*)\}/g;
	let match;
	while ((match = re.exec(stripped)) !== null) {
		rules.push({
			selector: match[1].trim(),
			body: match[2].trim(),
		});
	}
	return rules;
}

const rules = parseCssRules(cssText);

test('dwmAeroExact.css defines all required Aero7, Fluent10, and Mica11 window selectors', () => {
	const required = [
		'.w32-kdesk-win--aero7',
		'.w32-win-aero7',
		'.w32-kdesk-win--fluent10',
		'.w32-win-fluent10',
		'.w32-kdesk-win--mica11',
		'.w32-win-mica11',
	];
	for (const sel of required) {
		assert.ok(
			cssText.includes(sel),
			`expected selector ${sel} in dwmAeroExact.css`,
		);
	}
});

test('backdrop-filter is strictly isolated to ::before layers with contain: strict and pointer-events: none', () => {
	const bfRules = rules.filter((r) => /backdrop-filter\s*:/.test(r.body));
	assert.ok(bfRules.length >= 3, 'expected Aero7, Fluent10, and Mica11 backdrop-filter rules');

	for (const rule of bfRules) {
		const selectors = rule.selector.split(',').map((s) => s.trim());
		for (const sel of selectors) {
			assert.ok(
				sel.endsWith('::before'),
				`backdrop-filter must be isolated on ::before, found on "${sel}"`,
			);
		}
		assert.match(rule.body, /pointer-events\s*:\s*none/, `missing pointer-events: none on ${rule.selector}`);
		assert.match(rule.body, /contain\s*:\s*strict/, `missing contain: strict on ${rule.selector}`);
	}

	const aeroBefore = bfRules.find((r) => r.selector.includes('.w32-kdesk-win--aero7::before'));
	assert.ok(aeroBefore, 'expected .w32-kdesk-win--aero7::before rule');
	assert.match(aeroBefore.body, /backdrop-filter\s*:\s*blur\(14px\)\s+saturate\(135%\)/);
	assert.match(aeroBefore.body, /linear-gradient\(\s*125deg/);
});

test('zero layout-thrashing transitions: only GPU opacity and transform are animated', () => {
	const transitionDecls = [];
	for (const rule of rules) {
		const matches = rule.body.matchAll(/transition(?:-property)?\s*:\s*([^;]+);/g);
		for (const m of matches) {
			transitionDecls.push({ selector: rule.selector, value: m[1].trim() });
		}
	}
	assert.ok(transitionDecls.length >= 4, 'expected GPU opacity/transform transitions on caption buttons');

	const allowedProps = new Set(['opacity', 'transform']);
	let saw55ms = false;
	let saw0msActive = false;

	for (const decl of transitionDecls) {
		assert.ok(
			!/\ball\b/i.test(decl.value),
			`forbidden "transition: all" on ${decl.selector}: ${decl.value}`,
		);
		const segments = decl.value.split(',').map((s) => s.trim());
		for (const seg of segments) {
			const prop = seg.split(/\s+/)[0];
			assert.ok(
				allowedProps.has(prop),
				`layout-thrashing transition property "${prop}" on ${decl.selector}`,
			);
		}
		if (decl.value.includes('55ms')) {
			saw55ms = true;
		}
		if (decl.selector.includes(':active') && decl.value.includes('0ms')) {
			saw0msActive = true;
		}
	}

	assert.ok(saw55ms, 'expected 55ms GPU hover transition');
	assert.ok(saw0msActive, 'expected 0ms :active transition');
});

test('Win 7 Aero 3-layer border, 7px top corners, white text glow, and 29/27/49x20 caption pill', () => {
	assert.match(cssText, /border-radius\s*:\s*7px 7px 0 0;/);
	assert.match(cssText, /rgba\(0,\s*0,\s*0,\s*0\.55\)/);
	assert.match(cssText, /rgba\(255,\s*255,\s*255,\s*0\.65\)/);
	assert.match(cssText, /rgba\(0,\s*0,\s*0,\s*0\.35\)/);
	assert.match(
		cssText,
		/text-shadow\s*:\s*0 0 8px rgba\(255,\s*255,\s*255,\s*0\.92\),\s*0 0 14px rgba\(255,\s*255,\s*255,\s*0\.82\);/,
	);
	assert.match(cssText, /border-radius\s*:\s*0 0 4px 4px;/);
	assert.match(cssText, /height\s*:\s*20px;/);
	assert.match(cssText, /width\s*:\s*29px;/);
	assert.match(cssText, /width\s*:\s*27px;/);
	assert.match(cssText, /width\s*:\s*49px;/);
});

test('Win 11 Mica 8px radius, 1px specular rim, and 46x32 caption buttons with #e81123 Close hover', () => {
	const micaRule = rules.find((r) => r.selector.includes('.w32-kdesk-win--mica11') && !r.selector.includes('::'));
	assert.ok(micaRule, 'expected base .w32-kdesk-win--mica11 rule');
	assert.match(micaRule.body, /border-radius\s*:\s*8px;/);
	assert.match(micaRule.body, /inset 0 1px 0 var\(--dwm-mica-rim\)/);

	assert.match(cssText, /width\s*:\s*46px;/);
	assert.match(cssText, /height\s*:\s*32px;/);
	assert.match(cssText, /background\s*:\s*#e81123;/i);
});

test('Rust dwm_exact module exists with required exports and zero em/en dashes', () => {
	const files = ['mod.rs', 'aero_blur.rs', 'udwm_frame.rs'];
	let combined = cssText;
	for (const file of files) {
		const fullPath = path.join(rustDir, file);
		assert.ok(fs.existsSync(fullPath), `expected Rust file ${fullPath}`);
		const text = fs.readFileSync(fullPath, 'utf8');
		combined += '\n' + text;
	}

	assert.ok(!/[\u2013\u2014]/.test(combined), 'found forbidden em/en dash in DWM files');
	assert.ok(combined.includes('pub enum DwmStyle'));
	assert.ok(combined.includes('pub struct ColorizationParams'));
	assert.ok(combined.includes('pub fn box_blur_3pass_dirty'));
	assert.ok(combined.includes('pub fn render_aero_frame'));
	assert.ok(combined.includes('pub fn render_mica_frame'));
	assert.ok(combined.includes('pub fn render_acrylic_frame'));
});
