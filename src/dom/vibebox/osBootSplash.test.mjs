import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	detectWindowsBootSplashKind,
	classifyBootFrame,
	isFatalBsodText,
	isNormalNtBootText,
	createWindowsBootSplash,
} = await import('./osBootSplash.ts');
const { getBugcheckEra, mapBootErrorToBugcheck } = await import('./windowsBugcheck.ts');

function makeFrame(width, height, r, g, b) {
	const rgba = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < rgba.length; i += 4) {
		rgba[i] = r;
		rgba[i + 1] = g;
		rgba[i + 2] = b;
		rgba[i + 3] = 255;
	}
	return { width, height, rgba };
}

function drawTextStripes(frame, yStart, yEnd, rowStep = 14) {
	const { width, height, rgba } = frame;
	for (let y = yStart; y < Math.min(height, yEnd); y += rowStep) {
		for (let dy = 0; dy < 3 && y + dy < height; dy++) {
			for (let x = 24; x < width - 24; x += 4) {
				const idx = ((y + dy) * width + x) * 4;
				rgba[idx] = 245;
				rgba[idx + 1] = 245;
				rgba[idx + 2] = 245;
				rgba[idx + 3] = 255;
			}
		}
	}
}

test('detectWindowsBootSplashKind recognizes all 16 Windows OS presets and rejects non-Windows', () => {
	const cases = [
		[{ id: 'vibedos-win101', name: 'Windows 1.01' }, 'win1'],
		[{ id: 'vibedos-win203', name: 'Windows 2.03' }, 'win2'],
		[{ id: 'vibedos-win30', name: 'Windows 3.0' }, 'win30'],
		[{ id: 'vibedos-win31', name: 'Windows 3.1' }, 'win31'],
		[{ id: 'vibedos-win95', name: 'Windows 95' }, 'win95'],
		[{ id: 'vibedos-win98', name: 'Windows 98' }, 'win98'],
		[{ id: 'vibedos-winme', name: 'Windows ME' }, 'winme'],
		[{ id: 'vibedos-winnt31', name: 'Windows NT 3.1' }, 'winnt31'],
		[{ id: 'vibedos-winnt35', name: 'Windows NT 3.51' }, 'winnt35'],
		[{ id: 'vibedos-winnt4', name: 'Windows NT 4.0' }, 'winnt4'],
		[{ id: 'vibedos-win2k', name: 'Windows 2000' }, 'win2k'],
		[{ id: 'vibedos-win2k-smp', name: 'Windows 2000 (SMP 4-CPU)' }, 'win2k'],
		[{ id: 'vibedos-winxp', name: 'Windows XP' }, 'winxp'],
		[{ id: 'vibedos-tiny7', name: 'Windows 7 (Tiny 7 x86)' }, 'win7'],
		[{ id: 'vibedos-tiny81', name: 'Windows 8.1 (Tiny 8.1 x86)' }, 'win81'],
		[{ id: 'vibedos-tiny10', name: 'Windows 10 (Tiny 10 x86)' }, 'win10'],
		[{ id: 'vibedos-tiny11', name: 'Windows 11 (Tiny 11 x64)' }, 'win11'],
		[{ id: 'vibedos-msdos', name: 'MS-DOS 6.22' }, null],
		[{ id: 'vibedos-tinycore', name: 'TinyCore Linux' }, null],
	];
	for (const [vm, expected] of cases) {
		assert.equal(detectWindowsBootSplashKind(vm), expected, `preset ${vm.id}`);
	}
});

test('isFatalBsodText and isNormalNtBootText separate STOP errors from normal NT boot banners', () => {
	const normalScreens = [
		'Microsoft (R) Windows NT (TM) Version 4.0 (Build 1381)\n1 System Processor [256 MB Memory]',
		'Microsoft (R) Windows NT (TM) Version 3.51 (Build 1057: Service Pack 5)\n1 System Processor [64 MB Memory]',
		'OS Loader V4.00\nNTDETECT V4.0 Checking Hardware ...',
		'Starting Windows NT...',
	];
	for (const text of normalScreens) {
		assert.equal(isFatalBsodText(text), false, `must not flag normal NT boot as BSOD: ${text}`);
		assert.equal(isNormalNtBootText(text), true, `must recognize normal NT boot text: ${text}`);
	}

	const fatalScreens = [
		'*** STOP: 0x0000007B (0xF78D2524, 0xC0000034, 0x00000000, 0x00000000)\nINACCESSIBLE_BOOT_DEVICE',
		'A problem has been detected and Windows has been shut down to prevent damage.\nIRQL_NOT_LESS_OR_EQUAL',
		'PAGE_FAULT_IN_NONPAGED_AREA\n*** STOP: 0x00000050',
		':(\nYour PC ran into a problem and needs to restart.\nStop code: CRITICAL_PROCESS_DIED',
		'A fatal exception 0E has occurred at 0028:C0011E36 in VXD VMM(01).',
		'Windows Boot Manager\nWindows failed to start. A recent hardware or software change might be the cause.',
	];
	for (const text of fatalScreens) {
		assert.equal(isFatalBsodText(text), true, `must detect fatal BSOD text: ${text}`);
	}
});

test('classifyBootFrame never false-triggers BSOD on normal Windows NT blue kernel init screen', () => {
	// Normal NT 4.0 / NT 3.51 blue #0000AA screen with 2 lines of text at the top (y=16..52)
	const ntBoot = makeFrame(640, 480, 0, 0, 170);
	drawTextStripes(ntBoot, 16, 56, 18);

	for (const kind of ['winnt31', 'winnt35', 'winnt4']) {
		assert.equal(classifyBootFrame(ntBoot, false, kind), 'boot-splash', `${kind} text-mode blue init`);
		assert.equal(classifyBootFrame(ntBoot, true, kind), 'boot-splash', `${kind} graphical blue init`);
	}

	// Same screen with explicit normal NT boot text
	assert.equal(
		classifyBootFrame(
			ntBoot,
			false,
			'winnt4',
			'Microsoft (R) Windows NT (TM) Version 4.0 (Build 1381)\n1 System Processor [256 MB Memory]'
		),
		'boot-splash'
	);
});

test('classifyBootFrame immediately detects real STOP BSOD dumps on NT, XP/7 and 8.1/10/11', () => {
	// Real NT 4.0 / NT 3.51 BSOD: #0000AA with text spanning top + body (register & driver dump)
	const ntBsod = makeFrame(640, 480, 0, 0, 170);
	drawTextStripes(ntBsod, 16, 400, 16);
	assert.equal(classifyBootFrame(ntBsod, false, 'winnt4'), 'bsod-or-error');
	assert.equal(classifyBootFrame(ntBsod, true, 'winnt35'), 'bsod-or-error');

	// Real WinXP / Win7 BSOD
	const xpBsod = makeFrame(640, 480, 0, 0, 128);
	drawTextStripes(xpBsod, 32, 340, 18);
	assert.equal(classifyBootFrame(xpBsod, true, 'winxp'), 'bsod-or-error');
	assert.equal(classifyBootFrame(xpBsod, true, 'win7'), 'bsod-or-error');

	// Real Win10 / Win11 modern blue BSOD (#0078D7)
	const win10Bsod = makeFrame(1024, 768, 0, 120, 215);
	drawTextStripes(win10Bsod, 180, 560, 28);
	assert.equal(classifyBootFrame(win10Bsod, true, 'win10'), 'bsod-or-error');
	assert.equal(classifyBootFrame(win10Bsod, true, 'win11'), 'bsod-or-error');

	// Explicit fatal STOP text always triggers bsod-or-error even on sparse pixels
	const sparseBlue = makeFrame(640, 480, 0, 0, 170);
	assert.equal(
		classifyBootFrame(sparseBlue, false, 'winnt4', '*** STOP: 0x0000007B\nINACCESSIBLE_BOOT_DEVICE'),
		'bsod-or-error'
	);
});

test('classifyBootFrame reveals NT4 teal desktop and Win2k desktop while holding Win2k/Win9x/Win16 splashes', () => {
	// NT 4.0 teal desktop (#008080)
	const ntDesktop = makeFrame(800, 600, 0, 128, 128);
	assert.equal(classifyBootFrame(ntDesktop, true, 'winnt4'), 'desktop-or-ui');

	// Win2k white 640x480 splash vs Win2k #3A6EA5 desktop
	const win2kSplash = makeFrame(640, 480, 255, 255, 255);
	assert.equal(classifyBootFrame(win2kSplash, true, 'win2k'), 'boot-splash');
	const win2kDesktop = makeFrame(800, 600, 58, 110, 165);
	assert.equal(classifyBootFrame(win2kDesktop, true, 'win2k'), 'desktop-or-ui');

	// Win95/98/ME Mode 13h 320x200 LOGO.SYS
	const win9xLogo = makeFrame(320, 200, 100, 160, 230);
	assert.equal(classifyBootFrame(win9xLogo, true, 'win98'), 'boot-splash');
	assert.equal(classifyBootFrame(win9xLogo, true, 'winme'), 'boot-splash');

	// Win1.01 / Win3.0 blue startup frame must never trigger bsod-or-error
	const win16Blue = makeFrame(640, 480, 0, 0, 170);
	assert.notEqual(classifyBootFrame(win16Blue, true, 'win1'), 'bsod-or-error');
	assert.notEqual(classifyBootFrame(win16Blue, true, 'win30'), 'bsod-or-error');
});

test('createWindowsBootSplash creates non-BSOD splashes with pointer-events none and inherited cursor', () => {
	const prevDoc = globalThis.document;
	const prevWin = globalThis.window;

	const makeEl = (tag) => ({
		tagName: tag.toUpperCase(),
		className: '',
		hidden: false,
		textContent: '',
		style: {},
		children: [],
		classList: { toggle() {} },
		setAttribute() {},
		append(...nodes) {
			this.children.push(...nodes);
		},
		appendChild(node) {
			this.children.push(node);
			return node;
		},
		remove() {},
		getContext() {
			return null;
		},
		clientWidth: 640,
		clientHeight: 480,
	});

	globalThis.document = { createElement: makeEl };
	globalThis.window = {
		devicePixelRatio: 1,
		setTimeout: () => 1,
		clearTimeout: () => {},
	};

	try {
		const allKinds = [
			'win1',
			'win2',
			'win30',
			'win31',
			'win95',
			'win98',
			'winme',
			'winnt31',
			'winnt35',
			'winnt4',
			'win2k',
			'winxp',
			'win7',
			'win81',
			'win10',
			'win11',
		];
		const collectImgs = (node, out = []) => {
			if (!node) return out;
			if (node.tagName === 'IMG') out.push(node);
			for (const c of node.children ?? []) collectImgs(c, out);
			return out;
		};
		const bootAssetDir = resolve(process.cwd(), 'public/vibedos-boot');
		const canvasKinds = new Set(['winxp', 'win7', 'win81', 'win10', 'win11']);

		for (const kind of allKinds) {
			const ctrl = createWindowsBootSplash(kind);
			assert.equal(ctrl.kind, kind);
			assert.equal(ctrl.isVisible(), false, `${kind} starts absent`);
			assert.equal(ctrl.element.hidden, true, `${kind} root starts hidden`);
			assert.equal(ctrl.element.style.display, 'none', `${kind} root display starts none`);
			assert.equal(ctrl.element.style.pointerEvents, 'none', `${kind} root pointerEvents`);
			assert.equal(ctrl.element.style.cursor, 'inherit', `${kind} root cursor`);
			const stage = ctrl.element.children[0];
			assert.equal(stage.hidden, true, `${kind} stage starts hidden`);
			assert.equal(stage.style.display, 'none', `${kind} stage display starts none`);
			assert.equal(stage.style.pointerEvents, 'none', `${kind} stage pointerEvents`);
			assert.equal(stage.style.cursor, 'inherit', `${kind} stage cursor`);
			// Normal boot and resume splash calls are clean no-ops and never cover the viewport
			ctrl.show('Booting...');
			ctrl.setResumeMode(true);
			assert.equal(ctrl.isVisible(), false, `${kind} stays absent after show/setResumeMode`);
			assert.equal(ctrl.element.hidden, true, `${kind} root stays hidden after show/setResumeMode`);
			assert.equal(ctrl.element.style.display, 'none', `${kind} root display stays none after show/setResumeMode`);
			// Windows NT splashes must never use a #0000aa bluescreen background
			if (kind === 'winnt4' || kind === 'winnt35' || kind === 'winnt31') {
				assert.notEqual(
					String(stage.style.background ?? '').toLowerCase(),
					'#0000aa',
					`${kind} must not render a #0000aa bluescreen`
				);
			}
			// Every non-canvas splash must reference a real extracted PNG asset in public/vibedos-boot/
			if (!canvasKinds.has(kind)) {
				const imgs = collectImgs(stage);
				assert.ok(imgs.length >= 1, `${kind} must render a real extracted PNG <img>`);
				for (const img of imgs) {
					assert.ok(String(img.src).startsWith('/vibedos-boot/'), `${kind} img src must be in /vibedos-boot/`);
					const rel = String(img.src).replace(/^\/vibedos-boot\//, '');
					assert.ok(existsSync(join(bootAssetDir, rel)), `${kind} asset must exist on disk: ${rel}`);
					assert.equal(img.loading, 'eager', `${kind} img must preload eagerly`);
				}
			}
			ctrl.dispose();
		}
	} finally {
		globalThis.document = prevDoc;
		globalThis.window = prevWin;
	}
});

test('mapBootErrorToBugcheck maps real boot, restore, memory, worker and explicit STOP errors', () => {
	const diskErr = mapBootErrorToBugcheck('Boot error: HTTP 404 loading winxp.vpack disk image');
	assert.equal(diskErr.stopCodeName, 'INACCESSIBLE_BOOT_DEVICE');
	assert.equal(diskErr.stopCodeHex, '0x0000007B');
	assert.equal(diskErr.detail, 'HTTP 404 loading winxp.vpack disk image');

	const restoreErr = mapBootErrorToBugcheck('Restore failed: VDS1 snapshot checksum mismatch');
	assert.equal(restoreErr.stopCodeName, 'KERNEL_DATA_INPAGE_ERROR');
	assert.equal(restoreErr.stopCodeHex, '0x0000007A');

	const oomErr = mapBootErrorToBugcheck('WebAssembly.Memory allocation failed: out of memory');
	assert.equal(oomErr.stopCodeName, 'MEMORY_MANAGEMENT');
	assert.equal(oomErr.stopCodeHex, '0x0000001A');

	const wasmErr = mapBootErrorToBugcheck('WASM worker panic: unreachable instruction');
	assert.equal(wasmErr.stopCodeName, 'KMODE_EXCEPTION_NOT_HANDLED');
	assert.equal(wasmErr.stopCodeHex, '0x0000001E');

	const timeoutErr = mapBootErrorToBugcheck('Boot watchdog timed out waiting for worker');
	assert.equal(timeoutErr.stopCodeName, 'CLOCK_WATCHDOG_TIMEOUT');
	assert.equal(timeoutErr.stopCodeHex, '0x00000101');

	const explicitErr = mapBootErrorToBugcheck('Guest crashed with CRITICAL_PROCESS_DIED in lsass.exe');
	assert.equal(explicitErr.stopCodeName, 'CRITICAL_PROCESS_DIED');
	assert.equal(explicitErr.stopCodeHex, '0x000000EF');
});

test('osBootSplash.setError renders era-accurate Windows BugCheck screens for all 16 editions', () => {
	const prevDoc = globalThis.document;
	const prevWin = globalThis.window;

	const makeEl = (tag) => {
		const attrs = new Map();
		const el = {
			tagName: tag.toUpperCase(),
			className: '',
			hidden: false,
			textContent: '',
			style: {},
			children: [],
			classList: { toggle() {} },
			setAttribute(name, value) {
				attrs.set(name, String(value));
			},
			getAttribute(name) {
				return attrs.get(name) ?? null;
			},
			append(...nodes) {
				this.children.push(...nodes);
			},
			appendChild(node) {
				this.children.push(node);
				return node;
			},
			replaceChildren(...nodes) {
				this.children = [...nodes];
			},
			remove() {},
			getContext() {
				return null;
			},
			clientWidth: 640,
			clientHeight: 480,
		};
		return el;
	};

	globalThis.document = {
		createElement: makeEl,
		createElementNS: (_ns, tag) => makeEl(tag),
	};
	globalThis.window = {
		devicePixelRatio: 1,
		setTimeout: () => 1,
		clearTimeout: () => {},
	};

	const collectText = (node) => {
		if (!node) return '';
		const parts = [];
		if (node.textContent) parts.push(node.textContent);
		for (const c of node.children ?? []) {
			const t = collectText(c);
			if (t) parts.push(t);
		}
		return parts.join('\n');
	};

	const findByTag = (node, tag, out = []) => {
		if (!node) return out;
		if (node.tagName === tag) out.push(node);
		for (const c of node.children ?? []) findByTag(c, tag, out);
		return out;
	};

	try {
		const expectedEras = [
			['win1', 'win9x'],
			['win2', 'win9x'],
			['win30', 'win9x'],
			['win31', 'win9x'],
			['win95', 'win9x'],
			['win98', 'win9x'],
			['winme', 'win9x'],
			['winnt31', 'winnt'],
			['winnt35', 'winnt'],
			['winnt4', 'winnt'],
			['win2k', 'win2k'],
			['winxp', 'winxp'],
			['win7', 'winxp'],
			['win81', 'win81'],
			['win10', 'win10'],
			['win11', 'win11'],
		];

		const sampleError = 'Boot error: Failed to fetch boot disk image (HTTP 404)';

		for (const [kind, expectedEra] of expectedEras) {
			assert.equal(getBugcheckEra(kind), expectedEra, `era for ${kind}`);
			const ctrl = createWindowsBootSplash(kind);
			ctrl.setError(sampleError);

			assert.equal(ctrl.isVisible(), true, `${kind} splash becomes visible on error`);
			assert.equal(ctrl.element.hidden, false, `${kind} root unhidden on error`);
			const stage = ctrl.element.children[0];
			const errorEl = ctrl.element.children[1];
			assert.equal(stage.hidden, true, `${kind} normal splash stage hidden during BugCheck`);
			assert.equal(errorEl.hidden, false, `${kind} error container visible`);
			assert.equal(errorEl.children.length, 1, `${kind} renders one BugCheck root`);

			const bsodRoot = errorEl.children[0];
			assert.equal(bsodRoot.getAttribute('data-era'), expectedEra, `${kind} data-era`);
			assert.equal(bsodRoot.getAttribute('data-kind'), kind, `${kind} data-kind`);
			assert.equal(bsodRoot.getAttribute('data-stop-code'), 'INACCESSIBLE_BOOT_DEVICE', `${kind} stop code`);
			assert.equal(bsodRoot.getAttribute('data-stop-hex'), '0x0000007B', `${kind} stop hex`);

			const fullText = collectText(bsodRoot);
			assert.ok(fullText.includes('Failed to fetch boot disk image (HTTP 404)'), `${kind} includes error detail`);
			assert.ok(fullText.includes('INACCESSIBLE_BOOT_DEVICE'), `${kind} includes symbolic stop code`);
			assert.equal(isFatalBsodText(fullText), true, `${kind} BugCheck text matches isFatalBsodText`);

			const svgs = findByTag(bsodRoot, 'SVG');
			if (expectedEra === 'win9x') {
				assert.ok(fullText.includes('Windows'), `${kind} has Windows badge`);
				assert.ok(fullText.includes('A fatal exception 0E has occurred at 0028:'), `${kind} has fatal exception line`);
				assert.ok(fullText.includes('Press any key to continue'), `${kind} has continue prompt`);
				assert.equal(svgs.length, 0, `${kind} has no QR SVG`);
			} else if (expectedEra === 'winnt') {
				assert.ok(fullText.includes('*** STOP: 0x0000007B'), `${kind} has NT STOP header`);
				assert.ok(fullText.includes('CPUID:GenuineIntel'), `${kind} has CPUID line`);
				assert.ok(fullText.includes('ntoskrnl.exe') && fullText.includes('hal.dll') && fullText.includes('atapi.sys'), `${kind} has driver table`);
				assert.equal(svgs.length, 0, `${kind} has no QR SVG`);
			} else if (expectedEra === 'win2k') {
				assert.ok(fullText.includes('*** STOP: 0x0000007B'), `${kind} has Win2k STOP header`);
				assert.ok(fullText.includes('Beginning dump of physical memory'), `${kind} has Win2k dump line`);
				assert.equal(svgs.length, 0, `${kind} has no QR SVG`);
			} else if (expectedEra === 'winxp') {
				assert.ok(fullText.includes('A problem has been detected and Windows has been shut down'), `${kind} has XP/7 headline`);
				assert.ok(fullText.includes('Technical information:'), `${kind} has Technical information`);
				assert.ok(fullText.includes('*** STOP: 0x0000007B'), `${kind} has XP/7 STOP hex`);
				assert.ok(fullText.includes('Collecting data for crash dump ...'), `${kind} has crash dump line`);
				assert.equal(svgs.length, 0, `${kind} has no QR SVG`);
			} else if (expectedEra === 'win81') {
				assert.ok(fullText.includes(':('), `${kind} has sad emoticon`);
				assert.ok(fullText.includes('Your PC ran into a problem and needs to restart.'), `${kind} has Win8.1 headline`);
				assert.ok(fullText.includes('search online later for this error: INACCESSIBLE_BOOT_DEVICE'), `${kind} has Win8.1 search text`);
				assert.equal(svgs.length, 0, `${kind} has no QR code (authentic Win8.1)`);
			} else if (expectedEra === 'win10') {
				assert.ok(fullText.includes(':('), `${kind} has sad emoticon`);
				assert.ok(fullText.includes('Your PC ran into a problem and needs to restart.'), `${kind} has Win10 headline`);
				assert.ok(fullText.includes('Stop code: INACCESSIBLE_BOOT_DEVICE'), `${kind} has Win10 stop code`);
				assert.ok(fullText.includes('What failed: Failed to fetch boot disk image (HTTP 404)'), `${kind} has Win10 What failed`);
				assert.equal(svgs.length, 1, `${kind} renders crisp SVG QR code`);
			} else if (expectedEra === 'win11') {
				assert.ok(fullText.includes(':('), `${kind} has sad emoticon`);
				assert.ok(fullText.includes('Your device ran into a problem and needs to restart.'), `${kind} has Win11 headline`);
				assert.ok(fullText.includes('Stop code: INACCESSIBLE_BOOT_DEVICE'), `${kind} has Win11 stop code`);
				assert.ok(fullText.includes('What failed: Failed to fetch boot disk image (HTTP 404)'), `${kind} has Win11 What failed`);
				assert.equal(svgs.length, 1, `${kind} renders crisp SVG QR code`);
			}

			// Clearing the error returns the splash to absent (hidden)
			ctrl.setError('');
			assert.equal(errorEl.hidden, true, `${kind} hides error container when cleared`);
			assert.equal(stage.hidden, true, `${kind} keeps normal splash stage hidden when cleared`);
			assert.equal(ctrl.element.hidden, true, `${kind} hides root when error cleared`);
			assert.equal(ctrl.element.style.display, 'none', `${kind} sets root display none when cleared`);
			assert.equal(ctrl.isVisible(), false, `${kind} isVisible is false when cleared`);

			ctrl.dispose();
		}
	} finally {
		globalThis.document = prevDoc;
		globalThis.window = prevWin;
	}
});

test('classifyBootFrame reveals dark-wallpaper Windows 10 desktop with bottom taskbar while holding centered black boot splash', () => {
	const fillRect = (frame, x0, y0, rw, rh, r, g, b) => {
		for (let y = y0; y < Math.min(frame.height, y0 + rh); y++) {
			for (let x = x0; x < Math.min(frame.width, x0 + rw); x++) {
				const i = (y * frame.width + x) * 4;
				frame.rgba[i] = r;
				frame.rgba[i + 1] = g;
				frame.rgba[i + 2] = b;
				frame.rgba[i + 3] = 255;
			}
		}
	};

	// Centered black boot splash: logo + spinner in center, both bottom corners pure black.
	const splash = makeFrame(1024, 768, 0, 0, 0);
	fillRect(splash, 460, 290, 104, 104, 0, 164, 239);
	fillRect(splash, 500, 520, 24, 24, 255, 255, 255);
	assert.equal(classifyBootFrame(splash, true, 'win10'), 'boot-splash');

	// Tiny 10 desktop: pure black wallpaper and black taskbar with bottom-left Start flag and bottom-right clock.
	const darkDesktop = makeFrame(1024, 768, 0, 0, 0);
	fillRect(darkDesktop, 14, 740, 20, 20, 245, 245, 245); // Start button flag
	fillRect(darkDesktop, 960, 736, 52, 26, 235, 235, 235); // System clock
	assert.equal(classifyBootFrame(darkDesktop, true, 'win10'), 'desktop-or-ui');
});
