import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const DESKTOP_TS = path.join(ROOT, 'src/dom/desktop.ts');
const DESKTOP_CSS = path.join(ROOT, 'src/dom/desktop.css');

test('desktop.ts hides shade, stick, min, and max with style.display = none on transient and tool windows', () => {
	const src = fs.readFileSync(DESKTOP_TS, 'utf8');

	// hideWindowButton must set hidden, dataset.xfwmHidden, AND style.display = 'none'
	// so xfwmTheme.ts usable() never reserves phantom slots for hidden buttons.
	assert.match(
		src,
		/const\s+hideWindowButton\s*=\s*\(button:\s*HTMLButtonElement\):\s*void\s*=>\s*\{[\s\S]*?button\.hidden\s*=\s*true;[\s\S]*?button\.dataset\.xfwmHidden\s*=\s*'true';[\s\S]*?button\.style\.display\s*=\s*'none';[\s\S]*?\}/,
		'hideWindowButton must set hidden, dataset.xfwmHidden, and style.display = none',
	);

	// applyToolWindowButtons must hide all 4 non-close buttons.
	assert.match(
		src,
		/const\s+applyToolWindowButtons\s*=\s*\(\):\s*void\s*=>\s*\{[\s\S]*?hideWindowButton\(minButton\);[\s\S]*?hideWindowButton\(maxButton\);[\s\S]*?hideWindowButton\(shadeButton\);[\s\S]*?hideWindowButton\(stickButton\);[\s\S]*?\}/,
		'applyToolWindowButtons must hide min, max, shade, and stick buttons',
	);

	// setTransientFor must tag vo-transient-dialog and invoke applyToolWindowButtons.
	assert.match(
		src,
		/setTransientFor\(parent\)\s*\{[\s\S]*?vo-transient-dialog[\s\S]*?applyToolWindowButtons\(\);[\s\S]*?\}/,
		'setTransientFor must apply tool-window buttons on non-resizable transient dialogs',
	);

	// MutationObserver must enforce applyToolWindowButtons whenever .vo-win32-toolwindow is added.
	assert.match(
		src,
		/element\.classList\.contains\('vo-win32-toolwindow'\)[\s\S]*?applyToolWindowButtons\(\)/,
		'windowGeometryObserver must apply tool-window button hiding when .vo-win32-toolwindow is attached',
	);
});

test('desktop.css hides shade/min/max/stick cleanly, right-aligns close, and prevents toolwindow clipping', () => {
	const css = fs.readFileSync(DESKTOP_CSS, 'utf8');

	// Hidden buttons must never occupy space in .vo-window-controls.
	assert.match(
		css,
		/\.vo-window-controls\s+button\[hidden\][\s\S]*?\.vo-window-controls\s+button\[data-xfwm-hidden='true'\][\s\S]*?display:\s*none\s*!important;/,
		'hidden titlebar buttons must always have display: none !important',
	);

	// .vo-win32-toolwindow and .vo-transient-dialog must hide min, max, shade, stick.
	assert.match(
		css,
		/\.vo-window\.vo-win32-toolwindow\s*>\s*\.vo-titlebar\s+\.vo-window-controls\s*>\s*:is\(\.vo-window-minimize,\s*\.vo-window-maximize,\s*\.vo-window-shade,\s*\.vo-window-stick\)\s*\{\s*display:\s*none\s*!important;\s*\}/,
		'.vo-win32-toolwindow must hide minimize, maximize, shade, and stick buttons',
	);

	// Close button must stay right-aligned with zero floating gap under custom xfwm layout.
	assert.match(
		css,
		/\.vo-window\.vo-win32-toolwindow\[data-xfwm-layout='custom'\]\s*>\s*\.vo-titlebar\s+\.vo-window-controls\s*>\s*\.vo-window-close\s*\{[\s\S]*?left:\s*auto\s*!important;[\s\S]*?right:\s*6px\s*!important;/,
		'.vo-win32-toolwindow close button must be right-aligned with left: auto !important',
	);

	// Slim compact titlebar for tool windows.
	assert.match(
		css,
		/\.vo-window\.vo-win32-toolwindow\s*>\s*\.vo-titlebar\s*\{[\s\S]*?height:\s*24px;/,
		'.vo-win32-toolwindow titlebar must use compact 24px height',
	);

	// Content area must not clip toolbar buttons on the right edge.
	assert.match(
		css,
		/\.vo-window\.vo-win32-toolwindow\s*>\s*\.vo-window-content\s*\{[\s\S]*?padding:\s*0;[\s\S]*?overflow:\s*visible;[\s\S]*?box-sizing:\s*border-box;/,
		'.vo-win32-toolwindow content must prevent right-edge clipping',
	);

	// Native <select> inside tool windows must strip ugly browser chevrons.
	assert.match(
		css,
		/\.vo-window\.vo-win32-toolwindow\s*>\s*\.vo-window-content\s+select\s*\{[\s\S]*?appearance:\s*none;/,
		'.vo-win32-toolwindow select must use appearance: none',
	);
});

test('win32Runner.ts enforces statusbar size-grip clearance and 11px Tahoma ListView and common control metrics', () => {
	const runnerSrc = fs.readFileSync(path.join(ROOT, 'src/dom/win32Runner.ts'), 'utf8');

	// Status bar must reserve right clearance when .w32-statusbar-grip is present and center text at 11px Tahoma.
	assert.match(
		runnerSrc,
		/\.w32-desktop \.w32-statusbar:has\(\.w32-statusbar-grip\)[\s\S]*?padding-right:\s*18px\s*!important;/,
		'statusbar with size grip must reserve 18px right clearance so last pane never clips into grip',
	);
	assert.match(
		runnerSrc,
		/\.w32-desktop \.w32-statusbar-pane[\s\S]*?display:\s*flex\s*!important;[\s\S]*?align-items:\s*center\s*!important;[\s\S]*?padding:\s*0 4px\s*!important;[\s\S]*?font-family:\s*Tahoma, "MS Sans Serif", Arial, sans-serif\s*!important;[\s\S]*?font-size:\s*11px\s*!important;/,
		'statusbar panes must vertically center 11px Tahoma text with 0 4px padding',
	);

	// ListView headers and cells must use 11px Tahoma, 0 4px padding, and flush continuous bottom border (no trailing step).
	assert.match(
		runnerSrc,
		/\.w32-desktop \.w32-lv-col,[\s\S]*?padding:\s*0 4px\s*!important;[\s\S]*?font-family:\s*Tahoma, "MS Sans Serif", Arial, sans-serif\s*!important;[\s\S]*?font-size:\s*11px\s*!important;[\s\S]*?border-bottom:\s*0\s*!important;/,
		'ListView column headers must use 11px Tahoma, 0 4px padding, and flush border-bottom: 0',
	);
	assert.match(
		runnerSrc,
		/\.w32-desktop \.w32-lv-cell[\s\S]*?padding:\s*0 4px\s*!important;[\s\S]*?font-family:\s*Tahoma, "MS Sans Serif", Arial, sans-serif\s*!important;[\s\S]*?font-size:\s*11px\s*!important;/,
		'ListView cells must use 11px Tahoma with compact 0 4px padding',
	);
});
