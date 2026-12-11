import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { WIN32_COMPAT_PROFILES } = await import('./win32Hle.ts');
const {
	KERNEL_OS_PROFILES,
	createKernelDesktop,
	getKernelOsTheme,
	resolveWin32CompatProfile,
	searchKernelStartApps,
} = await import('./kernelDesktop.ts');

test('all 10 Windows OS profiles return distinct authentic themes and version specs', () => {
	assert.deepEqual(KERNEL_OS_PROFILES, [
		'win95',
		'win98',
		'winme',
		'winnt4',
		'win2k',
		'winxp',
		'win7',
		'win81',
		'win10',
		'win11',
	]);

	const expected = {
		win95: {
			compatProfile: 'win95',
			title: 'Windows 95',
			desktopColor: '#008080',
			taskbarBackground: '#C0C0C0',
			taskbarHeightPx: 28,
			startBannerText: 'Windows 95',
			startBannerBackground: '#808080',
			hasQuickLaunch: false,
			startMenuLayout: 'classic',
			startButtonText: 'Start',
			icons: ['My Computer', 'Network Neighborhood', 'Recycle Bin', 'MS-DOS Prompt'],
		},
		win98: {
			compatProfile: 'win98',
			title: 'Windows 98',
			desktopColor: '#008080',
			taskbarBackground: '#C0C0C0',
			taskbarHeightPx: 28,
			startBannerText: 'Windows 98',
			startBannerBackground: 'linear-gradient(to top, #000080, #1084D0)',
			hasQuickLaunch: true,
			startMenuLayout: 'classic',
			startButtonText: 'Start',
			icons: ['My Computer', 'My Documents', 'Network Neighborhood', 'Internet Explorer', 'Recycle Bin', 'MS-DOS Prompt'],
		},
		winme: {
			compatProfile: 'winme',
			title: 'Windows Millennium Edition',
			desktopColor: '#008080',
			taskbarBackground: '#D4D0C8',
			taskbarHeightPx: 28,
			startBannerText: 'Windows Me',
			hasQuickLaunch: true,
			startMenuLayout: 'classic',
			startButtonText: 'Start',
			icons: ['My Documents', 'My Computer', 'My Network Places', 'Internet Explorer', 'Recycle Bin', 'MS-DOS Prompt'],
		},
		winnt4: {
			compatProfile: 'winnt4',
			title: 'Windows NT 4.0 Workstation',
			desktopColor: '#008080',
			taskbarBackground: '#C0C0C0',
			taskbarHeightPx: 28,
			startBannerText: 'Windows NT Workstation',
			hasQuickLaunch: false,
			startMenuLayout: 'classic',
			startButtonText: 'Start',
			icons: ['My Computer', 'Network Neighborhood', 'Recycle Bin', 'Command Prompt'],
		},
		win2k: {
			compatProfile: 'win2k',
			title: 'Windows 2000 Professional',
			desktopColor: '#3A6EA5',
			taskbarBackground: '#D4D0C8',
			taskbarHeightPx: 28,
			startBannerText: 'Windows 2000 Professional',
			hasQuickLaunch: true,
			startMenuLayout: 'classic',
			startButtonText: 'Start',
			icons: ['My Documents', 'My Computer', 'My Network Places', 'Recycle Bin', 'Command Prompt'],
		},
		winxp: {
			compatProfile: 'winxp',
			title: 'Windows XP Professional',
			desktopColor: '#3B6EA5',
			taskbarHeightPx: 30,
			startBannerText: 'Administrator',
			hasQuickLaunch: true,
			startMenuLayout: 'xpTwoColumn',
			startButtonText: 'start',
			icons: ['My Documents', 'My Computer', 'My Network Places', 'Recycle Bin', 'Command Prompt'],
		},
		win7: {
			compatProfile: 'win7',
			title: 'Windows 7 Ultimate',
			desktopColor: '#1B5E9E',
			taskbarHeightPx: 40,
			startBannerText: 'Windows 7 Ultimate',
			hasQuickLaunch: false,
			startMenuLayout: 'aero7',
			startButtonText: '',
			icons: ['Recycle Bin', 'Computer', 'Control Panel', 'Command Prompt'],
		},
		win81: {
			compatProfile: 'win81',
			title: 'Windows 8.1 Pro',
			desktopColor: '#0078D7',
			taskbarBackground: '#1B1B1B',
			taskbarHeightPx: 40,
			startBannerText: 'Windows 8.1 Pro',
			hasQuickLaunch: false,
			startMenuLayout: 'metro81',
			startButtonText: '',
			icons: ['Recycle Bin', 'This PC', 'Control Panel', 'Command Prompt'],
		},
		win10: {
			compatProfile: 'win10',
			title: 'Windows 10 Pro',
			desktopColor: '#004275',
			taskbarBackground: 'rgba(16, 16, 16, 0.85)',
			taskbarHeightPx: 40,
			startBannerText: 'Windows 10 Pro',
			hasQuickLaunch: false,
			startMenuLayout: 'fluent10',
			startButtonText: '',
			icons: ['Recycle Bin', 'This PC', 'Command Prompt'],
		},
		win11: {
			compatProfile: 'win11',
			title: 'Windows 11 Pro',
			desktopColor: '#0E4A8F',
			taskbarBackground: 'rgba(32, 32, 32, 0.78)',
			taskbarHeightPx: 48,
			startBannerText: 'Windows 11 Pro',
			hasQuickLaunch: false,
			startMenuLayout: 'mica11',
			startButtonText: '',
			icons: ['Recycle Bin', 'This PC', 'Terminal'],
		},
	};

	const seenTitles = new Set();
	const seenBanners = new Set();

	for (const profile of KERNEL_OS_PROFILES) {
		const theme = getKernelOsTheme(profile);
		const exp = expected[profile];
		const isClassic = !['win7', 'win81', 'win10', 'win11'].includes(profile);

		assert.equal(theme.profile, profile);
		assert.equal(theme.compatProfile, exp.compatProfile);
		assert.equal(resolveWin32CompatProfile(profile), exp.compatProfile);
		assert.equal(theme.title, exp.title);
		assert.equal(theme.desktopColor, exp.desktopColor);
		assert.equal(theme.taskbarHeightPx, exp.taskbarHeightPx);
		assert.equal(theme.startBannerText, exp.startBannerText);
		assert.equal(theme.hasQuickLaunch, exp.hasQuickLaunch);
		assert.equal(theme.startMenuLayout, exp.startMenuLayout);
		assert.equal(theme.startButtonText, exp.startButtonText);
		if (exp.taskbarBackground) {
			assert.equal(theme.taskbarBackground, exp.taskbarBackground);
		}
		if (exp.startBannerBackground) {
			assert.equal(theme.startBannerBackground, exp.startBannerBackground);
		}

		if (isClassic) {
			const compat = WIN32_COMPAT_PROFILES[profile];
			assert.deepEqual(theme.versionInfo, compat);
			assert.equal(theme.defaultRamMb, compat.totalPhysMb);
		} else {
			assert.equal(theme.versionInfo.profile, profile);
			assert.ok(theme.versionInfo.majorVersion >= 6, `${profile} has modern NT major version`);
			assert.equal(theme.defaultRamMb, theme.versionInfo.totalPhysMb);
		}

		assert.deepEqual(
			theme.desktopIcons.map((i) => i.label),
			exp.icons,
		);
		for (const icon of theme.desktopIcons) {
			assert.ok(icon.appId.length > 0, `${profile} icon ${icon.label} has appId`);
			const validIcon =
				profile === 'winxp'
					? icon.iconUrl.startsWith('/icons/windows-xp/') || icon.iconUrl.startsWith('/icons/windows-real/winxp/')
					: isClassic
						? icon.iconUrl.startsWith(`/icons/windows-real/${profile}/`)
						: icon.iconUrl.startsWith('/icons/windows-real/') || icon.iconUrl.startsWith('/icons/windows-modern/');
			assert.ok(
				validIcon,
				`${profile} icon ${icon.label} uses era-appropriate icon (${icon.iconUrl.slice(0, 48)})`,
			);
		}

		if (theme.hasQuickLaunch) {
			assert.ok(theme.quickLaunch.length >= 2, `${profile} has Quick Launch entries`);
		} else {
			assert.equal(theme.quickLaunch.length, 0, `${profile} has no Quick Launch bar`);
		}

		seenTitles.add(theme.title);
		seenBanners.add(theme.startBannerText);
	}

	assert.equal(seenTitles.size, 10, 'all 10 OS profiles have distinct titles');
	assert.equal(seenBanners.size, 10, 'all 10 OS profiles have distinct Start banners');
});

test('Start menu tree exposes Programs (Accessories, Games, System Tools), Run, Help, and Shut Down for all 10 profiles', () => {
	for (const profile of KERNEL_OS_PROFILES) {
		const theme = getKernelOsTheme(profile);
		const programs = theme.startMenu.find((e) => e.id === 'start-programs');
		assert.ok(programs && Array.isArray(programs.children), `${profile} has Programs submenu`);

		const childLabels = programs.children.map((c) => c.label);
		assert.ok(childLabels.includes('Accessories'), `${profile} has Accessories`);
		assert.ok(childLabels.includes('Games'), `${profile} has Games`);
		assert.ok(childLabels.includes('System Tools'), `${profile} has System Tools`);

		const accessories = programs.children.find((c) => c.label === 'Accessories');
		const games = programs.children.find((c) => c.label === 'Games');
		const sysTools = programs.children.find((c) => c.label === 'System Tools');

		assert.ok(accessories.children.some((a) => a.appId === 'win2k-notepad'), `${profile} Accessories has Notepad`);
		assert.ok(accessories.children.some((a) => a.appId === 'win2k-calc'), `${profile} Accessories has Calculator`);
		assert.ok(games.children.some((g) => g.appId === 'win2k-sol'), `${profile} Games has Solitaire`);
		assert.ok(games.children.some((g) => g.appId === 'win2k-winmine'), `${profile} Games has Minesweeper`);
		assert.ok(sysTools.children.some((s) => s.appId === 'win2k-taskmgr'), `${profile} System Tools has Task Manager`);

		assert.ok(theme.startMenu.some((e) => e.action === 'run'), `${profile} Start menu has Run...`);
		assert.ok(theme.startMenu.some((e) => e.action === 'help'), `${profile} Start menu has Help`);
		assert.ok(theme.startMenu.some((e) => e.action === 'shutdown'), `${profile} Start menu has Shut Down...`);
	}
});

test('Windows XP uses Luna Blue taskbar, green start button, Bliss wallpaper, and two-column Start menu', () => {
	const xp = getKernelOsTheme('winxp');
	assert.equal(xp.chromeStyle, 'lunaXp');
	assert.equal(xp.startMenuLayout, 'xpTwoColumn');
	assert.match(xp.taskbarBackground, /#245EDC/i);
	assert.match(xp.taskbarBackground, /#3F8CF3/i);
	assert.match(xp.startButtonBackground, /#3C9B3C/i);
	assert.match(xp.startButtonBackground, /#297A29/i);
	assert.match(xp.desktopBackground, /winxp-bliss\.jpg/);
	assert.ok(xp.xpPinnedApps && xp.xpPinnedApps.length >= 5, 'XP has pinned apps left column');
	assert.ok(xp.xpPlaces && xp.xpPlaces.length >= 5, 'XP has places right column');
	assert.ok(
		xp.xpPinnedApps.some((e) => e.label === 'All Programs' && e.children && e.children.length > 0),
		'XP left column includes All Programs flyout',
	);
});

test('Windows 7 Ultimate configures Aero Glass taskbar, Start Orb, Aero Start menu, search, and Aero Peek', () => {
	const w7 = getKernelOsTheme('win7');
	assert.equal(w7.chromeStyle, 'aero7');
	assert.equal(w7.startMenuLayout, 'aero7');
	assert.equal(w7.taskbarHeightPx, 40);
	assert.equal(w7.versionInfo.majorVersion, 6);
	assert.equal(w7.versionInfo.minorVersion, 1);
	assert.equal(w7.versionInfo.buildNumber, 7601);
	assert.match(w7.desktopBackground, /win7-img0\.jpg/);
	assert.ok(w7.pinnedTaskbarApps && w7.pinnedTaskbarApps.length >= 3, 'Win7 has Superbar pinned icons');
	assert.ok(w7.aero7, 'Win7 exposes aero7 config');
	assert.equal(w7.aero7.hasAeroPeek, true);
	assert.equal(w7.aero7.searchPlaceholder, 'Search programs and files');
	assert.equal(w7.aero7.shutdownLabel, 'Shut down');

	const placeLabels = w7.aero7.places.map((p) => p.label);
	for (const required of [
		'Administrator',
		'Documents',
		'Pictures',
		'Music',
		'Games',
		'Computer',
		'Control Panel',
		'Devices and Printers',
		'Default Programs',
		'Help and Support',
	]) {
		assert.ok(placeLabels.includes(required), `Win7 right Aero column includes ${required}`);
	}
});

test('Windows 8.1 Pro configures Metro taskbar, Live Tile Start Screen, and Charms Bar', () => {
	const w81 = getKernelOsTheme('win81');
	assert.equal(w81.chromeStyle, 'metro81');
	assert.equal(w81.startMenuLayout, 'metro81');
	assert.equal(w81.taskbarHeightPx, 40);
	assert.equal(w81.taskbarBackground, '#1B1B1B');
	assert.equal(w81.versionInfo.majorVersion, 6);
	assert.equal(w81.versionInfo.minorVersion, 3);
	assert.equal(w81.versionInfo.buildNumber, 9600);
	assert.match(w81.desktopBackground, /win81-img0\.jpg/);
	assert.ok(w81.metro81, 'Win8.1 exposes metro81 config');
	assert.equal(w81.metro81.accentColor, '#0078D7');

	const tileLabels = w81.metro81.tiles.map((t) => t.label);
	for (const required of [
		'Desktop',
		'File Explorer',
		'Notepad',
		'Calculator',
		'Paint',
		'Task Manager',
		'Registry Editor',
		'Command Prompt',
		'Control Panel',
	]) {
		assert.ok(tileLabels.includes(required), `Win8.1 Start Screen includes ${required} tile`);
	}

	assert.deepEqual(w81.metro81.charms, ['Search', 'Share', 'Start', 'Devices', 'Settings']);
});

test('Windows 10 Pro configures Fluent Acrylic taskbar, Search filtering, Action Center, and 3-part Start Menu', () => {
	const w10 = getKernelOsTheme('win10');
	assert.equal(w10.chromeStyle, 'fluent10');
	assert.equal(w10.startMenuLayout, 'fluent10');
	assert.equal(w10.taskbarHeightPx, 40);
	assert.equal(w10.versionInfo.majorVersion, 10);
	assert.equal(w10.versionInfo.buildNumber, 19045);
	assert.match(w10.desktopBackground, /win10-img0\.jpg/);
	assert.ok(w10.fluent10, 'Win10 exposes fluent10 config');
	assert.equal(w10.fluent10.searchPlaceholder, 'Type here to search');
	assert.equal(w10.fluent10.hasTaskView, true);
	assert.equal(w10.fluent10.hasActionCenter, true);
	assert.equal(w10.fluent10.hasShowDesktopSliver, true);
	assert.deepEqual(w10.fluent10.quickActions, [
		'All settings',
		'Network',
		'Focus assist',
		'Night light',
		'Location',
	]);
	assert.deepEqual(
		w10.fluent10.tileGroups.map((g) => g.title),
		['Productivity', 'Explore'],
	);

	const noteMatches = searchKernelStartApps(w10, 'notepad');
	assert.ok(noteMatches.some((m) => m.appId === 'win2k-notepad'), 'Win10 search finds Notepad');
	const calcMatches = searchKernelStartApps(w10, 'calc');
	assert.ok(calcMatches.some((m) => m.appId === 'win2k-calc'), 'Win10 search finds Calculator');
});

test('Windows 11 Pro configures 48px centered Mica taskbar, floating rounded Start menu, and Quick Settings', () => {
	const w11 = getKernelOsTheme('win11');
	assert.equal(w11.chromeStyle, 'mica11');
	assert.equal(w11.startMenuLayout, 'mica11');
	assert.equal(w11.taskbarHeightPx, 48);
	assert.equal(w11.versionInfo.majorVersion, 10);
	assert.equal(w11.versionInfo.buildNumber, 22631);
	assert.match(w11.desktopBackground, /win11-img0\.jpg/);
	assert.ok(w11.mica11, 'Win11 exposes mica11 config');
	assert.equal(w11.mica11.centeredTaskbar, true);
	assert.equal(w11.mica11.searchPlaceholder, 'Search for apps, settings, and documents');
	assert.equal(w11.mica11.pinnedApps.length, 10, 'Win11 Pinned grid has 10 built-in apps');

	const pinnedLabels = w11.mica11.pinnedApps.map((a) => a.label);
	for (const required of [
		'File Explorer',
		'Notepad',
		'Calculator',
		'Paint',
		'Task Manager',
		'Terminal',
		'Registry Editor',
		'Control Panel',
		'Solitaire',
		'Minesweeper',
	]) {
		assert.ok(pinnedLabels.includes(required), `Win11 Pinned grid includes ${required}`);
	}

	assert.ok(w11.mica11.recommended.length >= 4, 'Win11 Recommended section has recent items');
	assert.deepEqual(w11.mica11.quickSettingsToggles, [
		'Wi-Fi',
		'Bluetooth',
		'Airplane mode',
		'Night light',
	]);
});

test('clicking the close button on a framed window invokes onClose, removes the frame, and clears the taskbar button', () => {
	class MockElement {
		constructor(tagName) {
			this.tagName = tagName.toUpperCase();
			this.className = '';
			this.dataset = {};
			this.attributes = new Map();
			this.children = [];
			this.parentNode = null;
			this.textContent = '';
			this.hidden = false;
			this.type = '';
			this.title = '';
			this.src = '';
			this.alt = '';
			this.srcdoc = '';
			this.draggable = false;
			this.disabled = false;
			this.offsetWidth = 220;
			this.offsetHeight = 200;
			this.listeners = new Map();
			const props = new Map();
			const self = this;
			this.style = {
				setProperty(k, v) {
					props.set(k, String(v));
				},
				removeProperty(k) {
					props.delete(k);
				},
				getPropertyValue(k) {
					return props.get(k) ?? '';
				},
			};
			this.classList = {
				add(...cls) {
					const set = new Set(self.className.split(/\s+/).filter(Boolean));
					for (const c of cls) set.add(c);
					self.className = Array.from(set).join(' ');
				},
				remove(...cls) {
					const set = new Set(self.className.split(/\s+/).filter(Boolean));
					for (const c of cls) set.delete(c);
					self.className = Array.from(set).join(' ');
				},
				toggle(c, force) {
					const set = new Set(self.className.split(/\s+/).filter(Boolean));
					const has = force === undefined ? !set.has(c) : Boolean(force);
					if (has) set.add(c);
					else set.delete(c);
					self.className = Array.from(set).join(' ');
					return has;
				},
				contains(c) {
					return self.className.split(/\s+/).filter(Boolean).includes(c);
				},
			};
		}
		get innerHTML() {
			return '';
		}
		set innerHTML(_v) {
			for (const c of this.children) c.parentNode = null;
			this.children = [];
		}
		get childElementCount() {
			return this.children.length;
		}
		appendChild(child) {
			if (child.parentNode) child.parentNode.removeChild(child);
			child.parentNode = this;
			this.children.push(child);
			return child;
		}
		append(...nodes) {
			for (const n of nodes) this.appendChild(n);
		}
		removeChild(child) {
			const idx = this.children.indexOf(child);
			if (idx >= 0) {
				this.children.splice(idx, 1);
				child.parentNode = null;
			}
			return child;
		}
		remove() {
			if (this.parentNode) this.parentNode.removeChild(this);
		}
		setAttribute(k, v) {
			this.attributes.set(k, String(v));
		}
		getAttribute(k) {
			return this.attributes.get(k) ?? null;
		}
		removeAttribute(k) {
			this.attributes.delete(k);
		}
		addEventListener(type, fn) {
			if (!this.listeners.has(type)) this.listeners.set(type, []);
			this.listeners.get(type).push(fn);
		}
		removeEventListener(type, fn) {
			const list = this.listeners.get(type);
			if (!list) return;
			const idx = list.indexOf(fn);
			if (idx >= 0) list.splice(idx, 1);
		}
		dispatchEvent(type, ev = {}) {
			const event = {
				type,
				target: this,
				stopPropagation() {},
				preventDefault() {},
				...ev,
			};
			for (const fn of this.listeners.get(type) ?? []) {
				fn(event);
			}
		}
		contains(node) {
			if (node === this) return true;
			for (const c of this.children) {
				if (c.contains(node)) return true;
			}
			return false;
		}
		closest() {
			return null;
		}
		getBoundingClientRect() {
			return { left: 0, top: 0, right: 1024, bottom: 768, width: 1024, height: 768 };
		}
		querySelector(selector) {
			const stack = [...this.children];
			while (stack.length > 0) {
				const node = stack.shift();
				if (selector.startsWith('.')) {
					const cls = selector.slice(1);
					if (node.className.split(/\s+/).filter(Boolean).includes(cls)) return node;
				} else if (selector === 'iframe') {
					if (node.tagName === 'IFRAME') return node;
				} else if (selector.startsWith('[data-action="')) {
					const val = selector.slice('[data-action="'.length, -2);
					if (node.dataset.action === val) return node;
				}
				stack.unshift(...node.children);
			}
			return null;
		}
		querySelectorAll(selector) {
			const out = [];
			const stack = [...this.children];
			while (stack.length > 0) {
				const node = stack.shift();
				if (selector.startsWith('.')) {
					const cls = selector.slice(1);
					if (node.className.split(/\s+/).filter(Boolean).includes(cls)) out.push(node);
				}
				stack.unshift(...node.children);
			}
			return out;
		}
	}

	const prevDoc = globalThis.document;
	const prevWin = globalThis.window;
	globalThis.document = {
		createElement(tag) {
			return new MockElement(tag);
		},
		addEventListener() {},
		removeEventListener() {},
		body: new MockElement('body'),
	};
	globalThis.window = {
		addEventListener() {},
		removeEventListener() {},
	};

	try {
		const host = new MockElement('div');
		const launched = [];
		const session = createKernelDesktop({
			container: host,
			profile: 'win11',
			onLaunchApp(appId, compatProfile) {
				launched.push({ appId, compatProfile });
			},
		});

		let closedCount = 0;
		const surface = session.openFramedWindow({
			title: 'Notepad',
			width: 480,
			height: 320,
			onClose() {
				closedCount++;
			},
		});

		assert.ok(surface.frameElement, 'framed window element created');
		assert.equal(
			host.querySelectorAll('.w32-kdesk-taskbtn').length,
			1,
			'taskbar shows one button for open framed window',
		);

		const closeBtn = surface.frameElement.querySelector('.w32-dwm-btn-close');
		assert.ok(closeBtn, 'close button exists on DWM window frame');
		assert.equal(closeBtn.dataset.action, 'close', 'close button carries data-action="close"');

		closeBtn.dispatchEvent('click');

		assert.equal(closedCount, 1, 'clicking close button immediately invokes onClose');
		assert.equal(session.dwm.getWindow(surface.hwnd), undefined, 'DWM window removed from compositor');
		assert.equal(
			host.querySelectorAll('.w32-kdesk-taskbtn').length,
			0,
			'taskbar button removed after closing framed window',
		);

		session.launchApp('winxp-explorer');
		assert.deepEqual(
			launched,
			[{ appId: 'explorer:win11', compatProfile: 'win11' }],
			'File Explorer launches edition-specific explorer:win11',
		);

		session.dispose();
	} finally {
		globalThis.document = prevDoc;
		globalThis.window = prevWin;
	}
});
