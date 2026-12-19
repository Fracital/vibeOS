import assert from 'node:assert/strict';
import { test } from 'node:test';

const {
	OVERLAY_CHROME_ERAS,
	OVERLAY_ERA_CHROME_CSS,
	getOverlayChromeSpec,
	mountOverlaySystemMenu,
	resolveOverlayEra,
} = await import('./inVmOverlayChrome.ts');

const PRE_WIN95_ERAS = ['win101', 'win203', 'win30', 'win31', 'winnt31', 'winnt35'];
const MODERN_ERAS = ['win95', 'winnt4', 'win98', 'winme', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11'];

/**
 * Minimal CSS rule extractor for verifying era-scoped rules without external dependencies.
 */
function parseCssRules(css) {
	const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
	const rules = [];
	let depth = 0;
	let start = 0;
	let selector = '';
	for (let i = 0; i < stripped.length; i += 1) {
		const ch = stripped[i];
		if (ch === '{') {
			if (depth === 0) {
				selector = stripped.slice(start, i).trim();
				start = i + 1;
			}
			depth += 1;
		} else if (ch === '}') {
			depth -= 1;
			if (depth === 0) {
				const body = stripped.slice(start, i).trim();
				rules.push({
					selectors: selector
						.split(',')
						.map((s) => s.trim())
						.filter(Boolean),
					body,
				});
				start = i + 1;
			}
		}
	}
	assert.equal(depth, 0, 'CSS braces must be balanced');
	return rules;
}

function getRulesForEra(rules, era, suffix = '') {
	const prefix = `.vibebox-invm-window[data-era="${era}"]${suffix}`;
	return rules.filter((r) => r.selectors.includes(prefix));
}

function createMockDom() {
	const listeners = new Map();

	function makeEventTarget(base) {
		const map = new Map();
		base.addEventListener = (type, fn, capture = false) => {
			const key = `${type}:${capture ? '1' : '0'}`;
			if (!map.has(key)) map.set(key, new Set());
			map.get(key).add(fn);
		};
		base.removeEventListener = (type, fn, capture = false) => {
			const key = `${type}:${capture ? '1' : '0'}`;
			map.get(key)?.delete(fn);
		};
		base.dispatch = (type, extra = {}) => {
			let stopped = false;
			const ev = {
				type,
				target: base,
				defaultPrevented: false,
				stopPropagation() {
					stopped = true;
				},
				preventDefault() {
					this.defaultPrevented = true;
				},
				...extra,
			};
			for (const capture of ['1', '0']) {
				const key = `${type}:${capture}`;
				for (const fn of [...(map.get(key) ?? [])]) {
					fn(ev);
				}
			}
			return { ev, stopped };
		};
		base._listenerMap = map;
		return base;
	}

	const doc = makeEventTarget({
		createElement(tag) {
			return makeElement(tag);
		},
	});
	void listeners;

	function makeElement(tag) {
		const attrs = new Map();
		const el = makeEventTarget({
			tagName: tag.toUpperCase(),
			ownerDocument: doc,
			parentNode: null,
			children: [],
			className: '',
			dataset: {},
			style: {},
			type: '',
			textContent: '',
			disabled: false,
			focused: false,
			appendChild(child) {
				if (child.parentNode) {
					const idx = child.parentNode.children.indexOf(child);
					if (idx >= 0) child.parentNode.children.splice(idx, 1);
				}
				child.parentNode = el;
				el.children.push(child);
				return child;
			},
			remove() {
				if (!el.parentNode) return;
				const idx = el.parentNode.children.indexOf(el);
				if (idx >= 0) el.parentNode.children.splice(idx, 1);
				el.parentNode = null;
			},
			contains(node) {
				if (node === el) return true;
				return el.children.some((c) => c.contains?.(node));
			},
			setAttribute(name, value) {
				attrs.set(name, String(value));
			},
			getAttribute(name) {
				return attrs.get(name) ?? null;
			},
			focus() {
				el.focused = true;
			},
		});
		return el;
	}

	return { doc, makeElement };
}

test('OVERLAY_CHROME_ERAS lists all 16 expected Windows eras', () => {
	assert.deepEqual(OVERLAY_CHROME_ERAS, [
		'win101',
		'win203',
		'win30',
		'win31',
		'winnt31',
		'winnt35',
		'win95',
		'winnt4',
		'win98',
		'winme',
		'win2k',
		'winxp',
		'win7',
		'win81',
		'win10',
		'win11',
	]);
});

test('resolveOverlayEra maps every preset key, alias, and case variant', () => {
	const cases = [
		['win101', 'win101'],
		['vibedos-win101', 'win101'],
		['WIN101', 'win101'],
		['Windows 1.01', 'win101'],
		['win203', 'win203'],
		['vibedos-win203', 'win203'],
		['Win203', 'win203'],
		['Windows 2.03', 'win203'],
		['win30', 'win30'],
		['vibedos-win30', 'win30'],
		['Windows 3.0', 'win30'],
		['win31', 'win31'],
		['vibedos-win31', 'win31'],
		['win311', 'win31'],
		['Windows 3.11', 'win31'],
		['winnt31', 'winnt31'],
		['vibedos-winnt31', 'winnt31'],
		['Windows NT 3.1', 'winnt31'],
		['winnt35', 'winnt35'],
		['winnt351', 'winnt35'],
		['vibedos-winnt35', 'winnt35'],
		['Windows NT 3.51 Workstation', 'winnt35'],
		['win95', 'win95'],
		['vibedos-win95', 'win95'],
		['WIN95', 'win95'],
		['Windows 95 OSR2', 'win95'],
		['winnt4', 'winnt4'],
		['vibedos-winnt4', 'winnt4'],
		['Windows NT 4.0', 'winnt4'],
		['win98', 'win98'],
		['vibedos-win98', 'win98'],
		['Windows 98 SE', 'win98'],
		['winme', 'winme'],
		['vibedos-winme', 'winme'],
		['Windows ME', 'winme'],
		['win2k', 'win2k'],
		['win2k-smp', 'win2k'],
		['vibedos-win2k-smp', 'win2k'],
		['vibedos_win2k_smp', 'win2k'],
		['WIN2000', 'win2k'],
		['Windows 2000 Professional', 'win2k'],
		['winxp', 'winxp'],
		['vibedos-winxp', 'winxp'],
		['Windows XP SP3', 'winxp'],
		['reactos', 'winxp'],
		['vibedos-reactos', 'winxp'],
		['ReactOS', 'winxp'],
		['win7', 'win7'],
		['tiny7', 'win7'],
		['vibedos-tiny7', 'win7'],
		['TINY7', 'win7'],
		['Windows 7', 'win7'],
		['win81', 'win81'],
		['tiny81', 'win81'],
		['vibedos-tiny81', 'win81'],
		['Windows 8.1', 'win81'],
		['win10', 'win10'],
		['tiny10', 'win10'],
		['vibedos-tiny10', 'win10'],
		['Windows 10', 'win10'],
		['win11', 'win11'],
		['tiny11', 'win11'],
		['vibedos-tiny11', 'win11'],
		['Windows 11', 'win11'],
		[undefined, 'winxp'],
		['', 'winxp'],
		['unknown-preset', 'winxp'],
	];

	for (const [input, expected] of cases) {
		assert.equal(resolveOverlayEra(input), expected, `resolveOverlayEra(${JSON.stringify(input)})`);
	}
});

test('getOverlayChromeSpec enforces exact structural parity for pre-Win95 vs Win95+ eras', () => {
	for (const era of PRE_WIN95_ERAS) {
		const spec = getOverlayChromeSpec(era);
		assert.equal(spec.era, era);
		assert.equal(spec.hasAppIcon, false, `${era} must not have an app icon`);
		assert.equal(spec.hasCloseButton, false, `${era} must not have a close button`);
		assert.equal(spec.hasSystemMenuBox, true, `${era} must have a system menu box`);
		assert.equal(spec.centerTitle, true, `${era} must center its title`);
		assert.ok(spec.systemMenuGlyph.startsWith('data:image/svg+xml,'), `${era} systemMenuGlyph must be inline SVG URI`);
		assert.ok(spec.minGlyph.startsWith('data:image/svg+xml,'), `${era} minGlyph must be inline SVG URI`);
		assert.ok(spec.maxGlyph.startsWith('data:image/svg+xml,'), `${era} maxGlyph must be inline SVG URI`);
		assert.ok(spec.restoreGlyph.startsWith('data:image/svg+xml,'), `${era} restoreGlyph must be inline SVG URI`);
		assert.equal(spec.closeGlyph, '', `${era} closeGlyph must be empty`);
	}

	for (const era of MODERN_ERAS) {
		const spec = getOverlayChromeSpec(era);
		assert.equal(spec.era, era);
		assert.equal(spec.hasAppIcon, true, `${era} must allow an app icon`);
		assert.equal(spec.hasCloseButton, true, `${era} must have a close button`);
		assert.equal(spec.hasSystemMenuBox, false, `${era} must not have a pre-Win95 system menu box`);
		assert.equal(spec.centerTitle, era === 'win81', `${era} centerTitle mismatch`);
		assert.ok(spec.minGlyph.startsWith('data:image/svg+xml,'), `${era} minGlyph must be inline SVG URI`);
		assert.ok(spec.maxGlyph.startsWith('data:image/svg+xml,'), `${era} maxGlyph must be inline SVG URI`);
		assert.ok(spec.restoreGlyph.startsWith('data:image/svg+xml,'), `${era} restoreGlyph must be inline SVG URI`);
		assert.ok(spec.closeGlyph.startsWith('data:image/svg+xml,'), `${era} closeGlyph must be inline SVG URI`);
	}
});

test('OVERLAY_ERA_CHROME_CSS defines all 16 eras without gradient leaks or forbidden punctuation', () => {
	assert.doesNotMatch(
		OVERLAY_ERA_CHROME_CSS,
		/[\u2013\u2014\u2018\u2019\u201c\u201d\u2026]/,
		'CSS must not contain em/en dashes, curly quotes, or ellipsis characters',
	);

	const rules = parseCssRules(OVERLAY_ERA_CHROME_CSS);

	for (const era of OVERLAY_CHROME_ERAS) {
		assert.ok(getRulesForEra(rules, era).length > 0, `Missing window rule for ${era}`);
		assert.ok(getRulesForEra(rules, era, ' .vibebox-invm-titlebar').length > 0, `Missing titlebar rule for ${era}`);
		assert.ok(
			getRulesForEra(rules, era, '[data-active="false"] .vibebox-invm-titlebar').length > 0,
			`Missing inactive titlebar rule for ${era}`,
		);
		assert.ok(getRulesForEra(rules, era, ' .vibebox-invm-ctrl-btn').length > 0, `Missing ctrl-btn rule for ${era}`);
	}

	// Solid-color eras must never leak Win98/XP gradients into their titlebars.
	for (const era of ['win101', 'win203', 'win30', 'win31', 'winnt31', 'winnt35', 'win95', 'winnt4']) {
		for (const suffix of [' .vibebox-invm-titlebar', '[data-active="false"] .vibebox-invm-titlebar']) {
			const matched = getRulesForEra(rules, era, suffix);
			for (const rule of matched) {
				assert.doesNotMatch(rule.body, /linear-gradient/i, `${era}${suffix} must not use linear-gradient`);
			}
		}
	}

	// Exact Windows 2.03 parity checks against reference screenshot.
	const win203Window = getRulesForEra(rules, 'win203')[0].body;
	assert.match(win203Window, /background:\s*#00ffff\b/i);
	assert.match(win203Window, /background-image:\s*linear-gradient\(#000000,\s*#000000\)/i);
	assert.match(win203Window, /padding:\s*4px\b/i);
	assert.match(win203Window, /border:\s*1px\s+solid\s+#000000\b/i);
	assert.match(win203Window, /box-shadow:\s*none\b/i);
	assert.match(win203Window, /border-radius:\s*0\b/i);
	assert.match(win203Window, /font-family:\s*"MS Sans Serif"/i);
	assert.match(win203Window, /font-size:\s*12px\b/i);
	assert.match(win203Window, /font-weight:\s*700\b/i);
	assert.match(win203Window, /-webkit-font-smoothing:\s*none\b/i);
	assert.match(win203Window, /font-smooth:\s*never\b/i);

	const win203Title = getRulesForEra(rules, 'win203', ' .vibebox-invm-titlebar')[0].body;
	assert.match(win203Title, /background:\s*#5555ff\b/i);

	const win203TitleText = getRulesForEra(rules, 'win203', ' .vibebox-invm-titlebar-text')[0].body;
	assert.match(win203TitleText, /background:\s*#000000\b/i);
	assert.match(win203TitleText, /color:\s*#ffffff\b/i);
	assert.match(win203TitleText, /flex:\s*0\s+1\s+auto\b/i);

	const win203Inactive = getRulesForEra(rules, 'win203', '[data-active="false"] .vibebox-invm-titlebar')[0].body;
	assert.match(win203Inactive, /background:\s*#ffffff\b/i);
	assert.match(win203Inactive, /color:\s*#000000\b/i);

	const win203InactiveText = getRulesForEra(rules, 'win203', '[data-active="false"] .vibebox-invm-titlebar-text')[0].body;
	assert.match(win203InactiveText, /background:\s*transparent\b/i);
	assert.match(win203InactiveText, /color:\s*#000000\b/i);

	const win203Close = getRulesForEra(rules, 'win203', ' .vibebox-invm-ctrl-close')[0].body;
	assert.match(win203Close, /display:\s*none\b/i);

	// No Courier New or generic monospace fallback in overlay chrome or classic system menus.
	assert.doesNotMatch(OVERLAY_ERA_CHROME_CSS, /Courier New/i, 'CSS must not fall back to Courier New');
	assert.doesNotMatch(OVERLAY_ERA_CHROME_CSS, /\bmonospace\b/i, 'CSS must not fall back to monospace');

	const sysMenuRule = rules.find((r) => r.selectors.includes('.vibebox-invm-sysmenu'));
	assert.ok(sysMenuRule, 'Missing .vibebox-invm-sysmenu rule');
	assert.match(sysMenuRule.body, /"MS Sans Serif",\s*"Microsoft Sans Serif",\s*"Tahoma",\s*sans-serif/);
	assert.match(sysMenuRule.body, /-webkit-font-smoothing:\s*none\b/i);
	assert.match(sysMenuRule.body, /font-smooth:\s*never\b/i);

	for (const era of ['win101', 'win203', 'win30', 'win31', 'winnt31', 'winnt35', 'win95', 'winnt4', 'win98', 'winme', 'win2k']) {
		const winBody = getRulesForEra(rules, era)[0].body;
		assert.match(winBody, /-webkit-font-smoothing:\s*none\b/i, `${era} must disable webkit font smoothing`);
		assert.match(winBody, /font-smooth:\s*never\b/i, `${era} must set font-smooth: never`);
		assert.match(winBody, /"Microsoft Sans Serif"/, `${era} must include Microsoft Sans Serif fallback`);
	}

	// Distinct key colors across later eras.
	assert.match(getRulesForEra(rules, 'win98', ' .vibebox-invm-titlebar')[0].body, /#000080[\s\S]*#1084d0/i);
	assert.match(getRulesForEra(rules, 'win2k', ' .vibebox-invm-titlebar')[0].body, /#0a246a[\s\S]*#a6caf0/i);
	assert.match(getRulesForEra(rules, 'winxp')[0].body, /#0054e3/i);
	assert.match(getRulesForEra(rules, 'winxp', ' .vibebox-invm-titlebar')[0].body, /height:\s*26px\b/i);
	assert.match(getRulesForEra(rules, 'win7')[0].body, /rgba\(185,\s*209,\s*234/i);
	assert.match(getRulesForEra(rules, 'win7')[0].body, /border-radius:\s*7px\b/i);
	assert.match(getRulesForEra(rules, 'win7', ' .vibebox-invm-ctrl-btn')[0].body, /width:\s*29px\b/i);
	assert.match(getRulesForEra(rules, 'win7', ' .vibebox-invm-ctrl-close')[0].body, /width:\s*49px\b/i);
	assert.match(getRulesForEra(rules, 'win81')[0].body, /#6bb3e8/i);
	assert.match(getRulesForEra(rules, 'win81', ' .vibebox-invm-ctrl-close')[0].body, /#c75050/i);
	assert.match(getRulesForEra(rules, 'win10')[0].body, /#1883d7/i);
	assert.match(getRulesForEra(rules, 'win10', ' .vibebox-invm-ctrl-close:hover')[0].body, /#e81123/i);
	assert.match(getRulesForEra(rules, 'win11')[0].body, /#f3f3f3/i);
	assert.match(getRulesForEra(rules, 'win11', ' .vibebox-invm-ctrl-close:hover')[0].body, /#c42b1c/i);
});

test('mountOverlaySystemMenu renders classic items, closes on Escape/outside click, and double-click closes once', () => {
	const { doc, makeElement } = createMockDom();
	const windowEl = makeElement('div');
	const anchorEl = makeElement('button');
	windowEl.appendChild(anchorEl);

	let closeCount = 0;
	let maxCount = 0;
	let minCount = 0;
	let restoreCount = 0;
	let isMax = false;
	let isMin = false;

	const handle = mountOverlaySystemMenu({
		era: 'win203',
		windowEl,
		anchorEl,
		isMaximized: () => isMax,
		isMinimized: () => isMin,
		isResizable: true,
		callbacks: {
			onRestore: () => {
				restoreCount += 1;
			},
			onMinimize: () => {
				minCount += 1;
			},
			onMaximize: () => {
				maxCount += 1;
			},
			onClose: () => {
				closeCount += 1;
			},
		},
		doubleClickMs: 300,
	});

	assert.equal(handle.isOpen(), false);
	handle.open();
	assert.equal(handle.isOpen(), true);
	const menu = windowEl.children.find((c) => c.className === 'vibebox-invm-sysmenu');
	assert.ok(menu, 'Menu element must be appended to windowEl');
	assert.equal(menu.dataset.era, 'win203');

	const labels = menu.children.map((c) =>
		c.className === 'vibebox-invm-sysmenu-sep' ? '---' : c.children[0].textContent,
	);
	assert.deepEqual(labels, ['Restore', 'Move', 'Size', 'Minimize', 'Maximize', '---', 'Close']);

	const restoreBtn = menu.children[0];
	const maxBtn = menu.children[4];
	const closeBtn = menu.children[6];
	assert.equal(restoreBtn.disabled, true);
	assert.equal(maxBtn.disabled, false);
	assert.equal(closeBtn.children[1].textContent, 'Alt+F4');

	// Clicking Maximize triggers callback and closes menu.
	maxBtn.dispatch('click');
	assert.equal(maxCount, 1);
	assert.equal(handle.isOpen(), false);

	// Escape closes menu and returns focus to anchorEl.
	isMax = true;
	handle.open();
	assert.equal(handle.isOpen(), true);
	const menuAfterMax = windowEl.children.find((c) => c.className === 'vibebox-invm-sysmenu');
	assert.equal(menuAfterMax.children[0].disabled, false, 'Restore enabled when maximized');
	assert.equal(menuAfterMax.children[4].disabled, true, 'Maximize disabled when maximized');
	anchorEl.focused = false;
	doc.dispatch('keydown', { key: 'Escape' });
	assert.equal(handle.isOpen(), false);
	assert.equal(anchorEl.focused, true);

	// Outside click closes menu.
	handle.open();
	assert.equal(handle.isOpen(), true);
	doc.dispatch('pointerdown', { target: makeElement('div') });
	assert.equal(handle.isOpen(), false);

	// Clicking Close item invokes onClose.
	isMax = false;
	isMin = false;
	handle.open();
	const closeItem = windowEl.children.find((c) => c.className === 'vibebox-invm-sysmenu').children[6];
	closeItem.dispatch('click');
	assert.equal(closeCount, 1);
	assert.equal(handle.isOpen(), false);

	// Double-click sequence (click detail 1 -> click detail 2 -> dblclick) invokes onClose once.
	anchorEl.dispatch('click', { detail: 1 });
	anchorEl.dispatch('click', { detail: 2 });
	anchorEl.dispatch('dblclick');
	assert.equal(closeCount, 2);
	assert.equal(handle.isOpen(), false);

	// Alt+F4 while menu is open closes menu and invokes onClose.
	handle.open();
	doc.dispatch('keydown', { key: 'F4', altKey: true });
	assert.equal(closeCount, 3);
	assert.equal(handle.isOpen(), false);

	// Standalone dblclick still works when dispatched without preceding detail >= 2 click.
	anchorEl.dispatch('dblclick');
	assert.equal(closeCount, 4);

	assert.equal(minCount, 0);
	assert.equal(restoreCount, 0);

	handle.dispose();
	anchorEl.dispatch('dblclick');
	assert.equal(closeCount, 4, 'No close events after dispose');
});

test('inVmAppHost prevents native contextmenu and preserves window-level keyboard/pointer propagation', async () => {
	const { readFileSync } = await import('node:fs');
	const src = readFileSync(new URL('./inVmAppHost.ts', import.meta.url), 'utf8');
	assert.ok(src.includes('OVERLAY_ERA_CHROME_CSS'), 'injects per-edition chrome CSS');
	assert.ok(src.includes('root.dataset.era = era'), 'tags overlay window with data-era');
	assert.ok(src.includes("ev.preventDefault()"), 'calls preventDefault on contextmenu');
	const bleedMatch = src.match(/function stopGuestEventBleed[\s\S]*?^\}/m);
	assert.ok(bleedMatch, 'stopGuestEventBleed exists');
	const bleedBody = bleedMatch[0];
	for (const evt of ['keydown', 'keyup', 'pointermove', 'pointerup', 'mousemove', 'mouseup']) {
		assert.ok(!bleedBody.includes(`'${evt}'`), `stopGuestEventBleed must not block ${evt}`);
	}
	assert.ok(bleedBody.includes('ev.preventDefault()'), 'stopGuestEventBleed calls ev.preventDefault() on contextmenu');
	assert.ok(src.includes('focusWindow(!insideContent)'), 'does not steal focus on pointerdown inside contentEl');
	assert.ok(src.includes('sysMenuHandle?.open()'), 'titlebar right-click opens era system menu');
});
