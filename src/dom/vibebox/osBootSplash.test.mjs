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
	detectOsBootSplashKind,
	classifyBootFrame,
	isFatalBsodText,
	isNormalNtBootText,
	createWindowsBootSplash,
	createOsBootSplash,
} = await import('./osBootSplash.ts');
const {
	getBugcheckEra,
	mapBootErrorToBugcheck,
	generateWindowsStopcodeQr,
	WINDOWS_STOPCODE_URL,
} = await import('./windowsBugcheck.ts');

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

test('detectWindowsBootSplashKind recognizes all 17 Windows OS presets including Vista and returns null for WinCE and non-Windows', () => {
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
		[{ id: 'vibedos-tiny81', name: 'Windows 8.1 (Tiny 8.1 x64)' }, 'win81'],
		[{ id: 'vibedos-tiny10', name: 'Windows 10 (Tiny 10 x86)' }, 'win10'],
		[{ id: 'vibedos-tiny11', name: 'Windows 11 (Tiny 11 x64)' }, 'win11'],
		[{ id: 'vm-custom-xp', name: 'My Workbox', presetKey: 'vibedos-winxp', osFamily: 'win2k' }, 'winxp'],
		[{ id: 'vm-custom-10', name: 'Custom Box', osFamily: 'win10', osLabel: 'Windows 10 (64-bit)' }, 'win10'],
		[{ id: 'vm-custom-7', name: 'Renamed VM', osFamily: 'win7' }, 'win7'],
		[{ id: 'vibedos-tinyvista', name: 'Windows Vista (TinyVista Rev02)', osFamily: 'win7', osLabel: 'Windows Vista SP1 (Build 6001, 32-bit)' }, 'vista'],
		[{ id: 'vm-custom-vista', name: 'Custom Vista', osFamily: 'vista' }, 'vista'],
		[{ id: 'vibedos-wince3', name: 'Windows CE 3.0', osFamily: 'win2k', osLabel: 'Windows CE 3.0 (Platform Builder)' }, null],
		[{ id: 'vibedos-wince420', name: 'Windows CE 4.20', osFamily: 'win2k', osLabel: 'Windows CE 4.20' }, null],
		[{ id: 'vibedos-wince500', name: 'Windows CE 5.00', osFamily: 'win2k', osLabel: 'Windows CE 5.00' }, null],
		[{ id: 'vibedos-wince600', name: 'Windows CE 6.00', osFamily: 'win2k', osLabel: 'Windows CE 6.00' }, null],
		[{ id: 'vibedos-wince700', name: 'Windows Embedded Compact 7 (CE 7.00)', osFamily: 'win2k', osLabel: 'Windows Embedded Compact 7 (CE 7.00)' }, null],
		[{ id: 'vibedos-wince800', name: 'Windows Embedded Compact 2013 (CE 8.00)', osFamily: 'win2k', osLabel: 'Windows Embedded Compact 2013 (CE 8.00)' }, null],
		[{ id: 'vm-generic-wince', name: 'Handheld Box', osFamily: 'wince' }, null],
		[{ id: 'vibedos-msdos', name: 'MS-DOS 6.22', osFamily: 'dos' }, null],
		[{ id: 'vibedos-reactos', name: 'ReactOS', osFamily: 'reactos' }, null],
		[{ id: 'vibedos-tinycore', name: 'TinyCore Linux', osFamily: 'linux' }, null],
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

	const makeEl = (tag) => {
		const attrs = new Map();
		return {
			tagName: tag.toUpperCase(),
			className: '',
			hidden: false,
			textContent: '',
			style: {},
			dataset: {},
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
			remove() {},
			getContext() {
				return null;
			},
			clientWidth: 640,
			clientHeight: 480,
		};
	};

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
			'vista',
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
		const canvasKinds = new Set(['winxp', 'vista', 'win7', 'win81', 'win10', 'win11']);

		for (const kind of allKinds) {
			const ctrl = createWindowsBootSplash(kind);
			assert.equal(ctrl.kind, kind);
			assert.equal(ctrl.isVisible(), false, `${kind} starts hidden`);
			assert.equal(ctrl.element.hidden, true, `${kind} root starts hidden`);
			assert.equal(ctrl.element.style.display, 'none', `${kind} root display starts none`);
			assert.equal(ctrl.element.style.pointerEvents, 'none', `${kind} root pointerEvents`);
			assert.equal(ctrl.element.style.cursor, 'inherit', `${kind} root cursor`);
			const stage = ctrl.element.children[0];
			assert.equal(stage.hidden, true, `${kind} stage starts hidden`);
			assert.equal(stage.style.display, 'none', `${kind} stage display starts none`);
			assert.equal(stage.style.pointerEvents, 'none', `${kind} stage pointerEvents`);
			assert.equal(stage.style.cursor, 'inherit', `${kind} stage cursor`);
			// Boot, resume, and suspend splash transitions visibly uncover the stage and never block pointer/cursor
			ctrl.setResumeMode(true);
			ctrl.show('Booting...');
			assert.equal(ctrl.isVisible(), true, `${kind} becomes visible after show`);
			assert.equal(ctrl.element.hidden, false, `${kind} root unhides on show`);
			assert.equal(ctrl.element.style.display, '', `${kind} root clears display:none on show`);
			assert.equal(stage.hidden, false, `${kind} stage unhides on show`);
			assert.equal(stage.style.display, '', `${kind} stage clears display:none on show`);
			const splashBox = stage.children[0];
			assert.equal(splashBox.style.width, '100%', `${kind} splash fills viewport width`);
			assert.equal(splashBox.style.height, '100%', `${kind} splash fills viewport height`);
			assert.equal(ctrl.element.getAttribute('data-mode'), 'resume', `${kind} tracks resume mode`);
			ctrl.setSuspendMode(true);
			assert.equal(ctrl.element.getAttribute('data-mode'), 'suspend', `${kind} tracks suspend mode`);
			ctrl.hideImmediate();
			assert.equal(ctrl.isVisible(), false, `${kind} hides cleanly on hideImmediate`);
			assert.equal(ctrl.element.hidden, true, `${kind} root hidden after hideImmediate`);
			assert.equal(ctrl.element.style.display, 'none', `${kind} root display none after hideImmediate`);
			// Windows NT splashes must never use a #0000aa bluescreen background
			if (kind === 'winnt4' || kind === 'winnt35' || kind === 'winnt31') {
				assert.notEqual(
					String(stage.style.background ?? '').toLowerCase(),
					'#0000aa',
					`${kind} must not render a #0000aa bluescreen`
				);
			}
			// Every non-canvas splash must reference a real extracted PNG asset in public/vibedos-boot/.
			// Canvas splashes must render a real <canvas> with no invented CSS art divs.
			if (!canvasKinds.has(kind)) {
				const imgs = collectImgs(stage);
				assert.ok(imgs.length >= 1, `${kind} must render a real extracted PNG <img>`);
				for (const img of imgs) {
					assert.ok(String(img.src).startsWith('/vibedos-boot/'), `${kind} img src must be in /vibedos-boot/`);
					const rel = String(img.src).replace(/^\/vibedos-boot\//, '');
					assert.ok(existsSync(join(bootAssetDir, rel)), `${kind} asset must exist on disk: ${rel}`);
					assert.equal(img.loading, 'eager', `${kind} img must preload eagerly`);
				}
			} else {
				assert.equal(splashBox.tagName, 'CANVAS', `${kind} must render a real <canvas>`);
				if (kind === 'vista') {
					assert.equal(splashBox.width, 640, 'vista canvas width is 640');
					assert.equal(splashBox.height, 480, 'vista canvas height is 480');
					for (const rel of ['vista-boot.png', 'vista-bar.png', 'vista-fade.png']) {
						assert.ok(existsSync(join(bootAssetDir, rel)), `vista asset must exist on disk: ${rel}`);
					}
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

test('osBootSplash.setError renders era-accurate Windows BugCheck screens for all 17 editions', () => {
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
			['vista', 'winxp'],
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
				assert.ok(
					fullText.includes('ntoskrnl.exe') &&
						fullText.includes('hal.dll') &&
						fullText.includes('atapi.sys') &&
						fullText.includes('pci.sys') &&
						fullText.includes('disk.sys') &&
						fullText.includes('ntfs.sys'),
					`${kind} has full NT driver table`
				);
				assert.ok(fullText.includes('Address  dword dump   Build ['), `${kind} has NT stack dump`);
				assert.equal(svgs.length, 0, `${kind} has no QR SVG`);
			} else if (expectedEra === 'win2k') {
				assert.ok(fullText.includes('*** STOP: 0x0000007B'), `${kind} has Win2k STOP header`);
				assert.ok(fullText.includes('Beginning dump of physical memory'), `${kind} has Win2k dump line`);
				assert.equal(svgs.length, 0, `${kind} has no QR SVG`);
			} else if (expectedEra === 'winxp') {
				assert.ok(fullText.includes('A problem has been detected and Windows has been shut down'), `${kind} has XP/7 headline`);
				assert.ok(fullText.includes('Technical information:'), `${kind} has Technical information`);
				assert.ok(fullText.includes('*** STOP: 0x0000007B'), `${kind} has XP/7 STOP hex`);
				assert.ok(fullText.includes('DateStamp 4802539d'), `${kind} has module DateStamp`);
				assert.ok(fullText.includes('Collecting data for crash dump ...'), `${kind} has crash dump line`);
				assert.ok(fullText.includes('Initializing disk for crash dump ...'), `${kind} has init dump line`);
				assert.ok(fullText.includes('Beginning dump of physical memory.'), `${kind} has physical memory dump line`);
				assert.equal(svgs.length, 0, `${kind} has no QR SVG`);
			} else if (expectedEra === 'win81') {
				assert.ok(fullText.includes(':('), `${kind} has sad emoticon`);
				assert.ok(fullText.includes('Your PC ran into a problem and needs to restart.'), `${kind} has Win8.1 headline`);
				assert.ok(fullText.includes('(0% complete)'), `${kind} has Win8.1 inline progress`);
				assert.ok(fullText.includes('search online later for this error: INACCESSIBLE_BOOT_DEVICE'), `${kind} has Win8.1 search text`);
				assert.equal(svgs.length, 0, `${kind} has no QR code (authentic Win8.1)`);
			} else if (expectedEra === 'win10') {
				assert.ok(fullText.includes(':('), `${kind} has sad emoticon`);
				assert.ok(fullText.includes('Your PC ran into a problem and needs to restart.'), `${kind} has Win10 headline`);
				assert.ok(fullText.includes('0% complete'), `${kind} has Win10 initial progress`);
				assert.ok(fullText.includes('Stop code: INACCESSIBLE_BOOT_DEVICE'), `${kind} has Win10 stop code`);
				assert.ok(fullText.includes('What failed: Failed to fetch boot disk image (HTTP 404)'), `${kind} has Win10 What failed`);
				assert.equal(svgs.length, 1, `${kind} renders crisp SVG QR code`);
				assert.equal(svgs[0].getAttribute('viewBox'), '0 0 37 37', `${kind} QR SVG has 29x29 + 4-module quiet zone`);
				assert.equal(svgs[0].getAttribute('shape-rendering'), 'crispEdges', `${kind} QR SVG uses crispEdges`);
				assert.equal(svgs[0].getAttribute('data-qr-version'), '3', `${kind} QR SVG is Version 3`);
			} else if (expectedEra === 'win11') {
				assert.ok(fullText.includes(':('), `${kind} has sad emoticon`);
				assert.ok(fullText.includes('Your device ran into a problem and needs to restart.'), `${kind} has Win11 headline`);
				assert.ok(fullText.includes('0% complete'), `${kind} has Win11 initial progress`);
				assert.ok(fullText.includes('Stop code: INACCESSIBLE_BOOT_DEVICE'), `${kind} has Win11 stop code`);
				assert.ok(fullText.includes('What failed: Failed to fetch boot disk image (HTTP 404)'), `${kind} has Win11 What failed`);
				assert.equal(svgs.length, 1, `${kind} renders crisp SVG QR code`);
				assert.equal(svgs[0].getAttribute('viewBox'), '0 0 37 37', `${kind} QR SVG has 29x29 + 4-module quiet zone`);
				assert.equal(svgs[0].getAttribute('shape-rendering'), 'crispEdges', `${kind} QR SVG uses crispEdges`);
				assert.equal(svgs[0].getAttribute('data-qr-version'), '3', `${kind} QR SVG is Version 3`);
			}

			// Clearing the error restores the normal splash stage
			ctrl.setError('');
			assert.equal(errorEl.hidden, true, `${kind} hides error container when cleared`);
			assert.equal(stage.hidden, false, `${kind} restores normal splash stage when cleared`);
			assert.equal(ctrl.element.hidden, false, `${kind} keeps root visible when restoring stage`);
			assert.equal(ctrl.element.style.display, '', `${kind} clears display none when restoring stage`);
			assert.equal(ctrl.isVisible(), true, `${kind} isVisible stays true when restoring stage`);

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

test('generateWindowsStopcodeQr produces a standards-compliant ISO/IEC 18004 Version 3-M QR code', () => {
	const qr = generateWindowsStopcodeQr();
	assert.equal(qr.version, 3);
	assert.equal(qr.size, 29);
	assert.equal(qr.quietZone, 4);
	assert.equal(qr.modules.length, 29 * 29);
	assert.ok(qr.mask >= 0 && qr.mask <= 7);

	const at = (x, y) => qr.modules[y * qr.size + x];

	// 1. Verify 7x7 finder patterns + 1-module white separators at (0,0), (22,0), (0,22)
	for (const [ox, oy] of [
		[0, 0],
		[22, 0],
		[0, 22],
	]) {
		for (let dy = -1; dy <= 7; dy++) {
			for (let dx = -1; dx <= 7; dx++) {
				const x = ox + dx;
				const y = oy + dy;
				if (x < 0 || x >= 29 || y < 0 || y >= 29) continue;
				const inFinder = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
				const expected =
					inFinder &&
					(dx === 0 ||
						dx === 6 ||
						dy === 0 ||
						dy === 6 ||
						(dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4))
						? 1
						: 0;
				assert.equal(at(x, y), expected, `finder/separator (${ox},${oy}) at (${x},${y})`);
			}
		}
	}

	// 2. Verify 5x5 Version 3 alignment pattern centered at (22, 22)
	for (let dy = -2; dy <= 2; dy++) {
		for (let dx = -2; dx <= 2; dx++) {
			const expected = Math.max(Math.abs(dx), Math.abs(dy)) !== 1 ? 1 : 0;
			assert.equal(at(22 + dx, 22 + dy), expected, `alignment at (${22 + dx},${22 + dy})`);
		}
	}

	// 3. Verify alternating timing patterns on row 6 and col 6 (indices 8..20)
	for (let i = 8; i <= 20; i++) {
		const expected = (i & 1) === 0 ? 1 : 0;
		assert.equal(at(i, 6), expected, `horizontal timing at (${i},6)`);
		assert.equal(at(6, i), expected, `vertical timing at (6,${i})`);
	}

	// 4. Verify dark module at (8, 21)
	assert.equal(at(8, 21), 1, 'dark module at (8,21) must be 1');

	// 5. Verify both copies of 15-bit BCH(15,5) format info match and decode cleanly
	let copy1 = 0;
	for (let i = 0; i <= 5; i++) copy1 |= at(8, i) << i;
	copy1 |= at(8, 7) << 6;
	copy1 |= at(8, 8) << 7;
	copy1 |= at(7, 8) << 8;
	for (let i = 9; i < 15; i++) copy1 |= at(14 - i, 8) << i;

	let copy2 = 0;
	for (let i = 0; i < 8; i++) copy2 |= at(28 - i, 8) << i;
	for (let i = 8; i < 15; i++) copy2 |= at(8, 14 + i) << i;

	assert.equal(copy1, qr.formatBits, 'format info copy 1 matches formatBits');
	assert.equal(copy2, qr.formatBits, 'format info copy 2 matches formatBits');

	const unmaskedFormat = copy1 ^ 0x5412;
	let bchRem = unmaskedFormat;
	for (let i = 14; i >= 10; i--) {
		if (bchRem & (1 << i)) bchRem ^= 0x537 << (i - 10);
	}
	assert.equal(bchRem, 0, 'format info must be a valid BCH(15,5) codeword mod 0x537');
	assert.equal((unmaskedFormat >>> 13) & 3, 0, 'EC level indicator must be M (00)');
	assert.equal((unmaskedFormat >>> 10) & 7, qr.mask, 'format mask must match selected mask');

	// 6. Unmask matrix, extract 70 codewords in zigzag order, verify all 26 RS syndromes == 0,
	//    and decode the byte-mode payload back to https://www.windows.com/stopcode
	const isFunc = new Uint8Array(29 * 29);
	const markRect = (x0, y0, x1, y1) => {
		for (let y = Math.max(0, y0); y <= Math.min(28, y1); y++) {
			for (let x = Math.max(0, x0); x <= Math.min(28, x1); x++) isFunc[y * 29 + x] = 1;
		}
	};
	markRect(0, 0, 8, 8);
	markRect(21, 0, 28, 8);
	markRect(0, 21, 8, 28);
	markRect(20, 20, 24, 24);
	markRect(6, 0, 6, 28);
	markRect(0, 6, 28, 6);

	const maskFn = (m, r, c) => {
		switch (m) {
			case 0:
				return ((r + c) & 1) === 0;
			case 1:
				return (r & 1) === 0;
			case 2:
				return c % 3 === 0;
			case 3:
				return (r + c) % 3 === 0;
			case 4:
				return (((r >> 1) + Math.floor(c / 3)) & 1) === 0;
			case 5:
				return ((r * c) & 1) + ((r * c) % 3) === 0;
			case 6:
				return ((((r * c) & 1) + ((r * c) % 3)) & 1) === 0;
			default:
				return ((((r + c) & 1) + ((r * c) % 3)) & 1) === 0;
		}
	};

	const extractedBits = [];
	let upward = true;
	for (let rightCol = 28; rightCol >= 1; rightCol -= 2) {
		if (rightCol === 6) rightCol--;
		for (let step = 0; step < 29; step++) {
			const y = upward ? 28 - step : step;
			for (let dx = 0; dx < 2; dx++) {
				const x = rightCol - dx;
				if (isFunc[y * 29 + x]) continue;
				const bit = at(x, y) ^ (maskFn(qr.mask, y, x) ? 1 : 0);
				extractedBits.push(bit);
			}
		}
		upward = !upward;
	}
	assert.equal(extractedBits.length, 567, 'Version 3 has 567 data+EC+remainder modules');

	const codewords = new Uint8Array(70);
	for (let i = 0; i < 70; i++) {
		let b = 0;
		for (let j = 0; j < 8; j++) b = (b << 1) | extractedBits[i * 8 + j];
		codewords[i] = b;
	}

	// Verify GF(256) Reed-Solomon syndromes at alpha^0 .. alpha^25 are all 0
	const gfExp = new Uint8Array(512);
	const gfLog = new Uint8Array(256);
	for (let i = 0, x = 1; i < 255; i++) {
		gfExp[i] = x;
		gfLog[x] = i;
		x <<= 1;
		if (x & 0x100) x ^= 0x11d;
	}
	for (let i = 255; i < 512; i++) gfExp[i] = gfExp[i - 255];
	const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : gfExp[gfLog[a] + gfLog[b]]);

	for (let rootIdx = 0; rootIdx < 26; rootIdx++) {
		const root = gfExp[rootIdx];
		let acc = 0;
		for (let i = 0; i < 70; i++) {
			acc = gfMul(acc, root) ^ codewords[i];
		}
		assert.equal(acc, 0, `RS syndrome at alpha^${rootIdx} must be 0`);
	}

	// Decode Byte-mode header + payload from the 44 data codewords
	const readBits = (offset, count) => {
		let val = 0;
		for (let i = 0; i < count; i++) val = (val << 1) | extractedBits[offset + i];
		return val;
	};
	assert.equal(readBits(0, 4), 0b0100, 'Byte mode indicator 0100');
	const charCount = readBits(4, 8);
	assert.equal(charCount, WINDOWS_STOPCODE_URL.length, 'Byte count matches stopcode URL');
	const decodedBytes = new Uint8Array(charCount);
	for (let i = 0; i < charCount; i++) {
		decodedBytes[i] = readBits(12 + i * 8, 8);
	}
	assert.equal(new TextDecoder().decode(decodedBytes), WINDOWS_STOPCODE_URL);
});

test('detectOsBootSplashKind and createOsBootSplash cover real ReactOS and DSL splashes and skip text-only OSes', () => {
	const cases = [
		[{ id: 'vibedos-reactos', name: 'ReactOS', osFamily: 'reactos' }, 'reactos'],
		[{ id: 'vibedos-dsl', name: 'Damn Small Linux', osFamily: 'linux' }, 'dsl'],
		[{ id: 'vibedos-kolibri', name: 'KolibriOS', osFamily: 'kolibri' }, null],
		[{ id: 'vibedos-freegem', name: 'FreeDOS 1.1 + FreeGEM', osFamily: 'dos' }, null],
		[{ id: 'vibedos-drdos', name: 'DR-DOS', osFamily: 'dos' }, null],
		[{ id: 'vibedos-tinycore', name: 'TinyCore Linux', osFamily: 'linux' }, null],
		[{ id: 'vibedos-msdos622', name: 'MS-DOS 6.22', osFamily: 'dos' }, null],
		[{ id: 'vibedos-msdos710', name: 'MS-DOS 7.10', osFamily: 'dos' }, 'msdos710'],
		[{ id: 'vibedos-winxp', name: 'Windows XP' }, 'winxp'],
	];
	for (const [vm, expected] of cases) {
		assert.equal(detectOsBootSplashKind(vm), expected, `detectOsBootSplashKind ${vm.id}`);
	}

	const prevDoc = globalThis.document;
	const prevWin = globalThis.window;
	const makeEl = (tag) => {
		const attrs = new Map();
		return {
			tagName: tag.toUpperCase(),
			className: '',
			hidden: false,
			textContent: '',
			style: {},
			dataset: {},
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
	};
	globalThis.document = { createElement: makeEl };
	globalThis.window = { devicePixelRatio: 1, setTimeout: () => 1, clearTimeout: () => {} };

	try {
		const bootAssetDir = resolve(process.cwd(), 'public/vibedos-boot');
		// ReactOS uses 640x480 canvas with real extracted ntoskrnl.exe bitmaps.
		const ros = createOsBootSplash('reactos');
		assert.equal(ros.kind, 'reactos');
		ros.show();
		const rosStage = ros.element.children[0];
		const rosCanvas = rosStage.children[0];
		assert.equal(rosCanvas.tagName, 'CANVAS');
		assert.equal(rosCanvas.width, 640);
		assert.equal(rosCanvas.height, 480);
		for (const rel of ['reactos-boot.png', 'reactos-bar.png']) {
			assert.ok(existsSync(join(bootAssetDir, rel)), `reactos asset missing: ${rel}`);
		}
		ros.setError('Boot error: test');
		const rosErr = ros.element.children[1].children[0];
		assert.equal(rosErr.className, 'vb-os-boot-error-plain');
		assert.equal(rosErr.textContent, 'Boot error: test');
		ros.dispose();

		// Damn Small Linux uses real extracted boot/isolinux/logo.16 (640x400).
		const dsl = createOsBootSplash('dsl');
		assert.equal(dsl.kind, 'dsl');
		dsl.show();
		const dslFrame = dsl.element.children[0].children[0];
		const dslImg = dslFrame.children[0];
		assert.equal(dslImg.tagName, 'IMG');
		assert.equal(dslImg.src, '/vibedos-boot/dsl-boot.png');
		assert.ok(existsSync(join(bootAssetDir, 'dsl-boot.png')), 'dsl asset missing: dsl-boot.png');
		dsl.setError('Boot error: dsl test');
		const dslErr = dsl.element.children[1].children[0];
		assert.equal(dslErr.className, 'vb-os-boot-error-plain');
		assert.equal(dslErr.textContent, 'Boot error: dsl test');
		dsl.dispose();

		// MS-DOS 7.10 uses real C:\LOGO.SYS PNG (640x400) placed by msdos710-builder.
		const dos710 = createOsBootSplash('msdos710');
		assert.equal(dos710.kind, 'msdos710');
		dos710.show();
		const dos710Img = dos710.element.children[0].children[0].children[0];
		assert.equal(dos710Img.tagName, 'IMG');
		assert.equal(dos710Img.src, '/vibedos-boot/msdos710-boot.png');
		assert.ok(existsSync(join(bootAssetDir, 'msdos710-boot.png')), 'msdos710 asset missing: msdos710-boot.png');
		dos710.dispose();
	} finally {
		globalThis.document = prevDoc;
		globalThis.window = prevWin;
	}
});
