import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	CPL_INIT,
	CPL_GETCOUNT,
	CPL_DBLCLK,
	CPL_NEWINQUIRE,
	CPL_STARTWPARMSW,
	CONTROL_PANEL_ERAS,
	ControlPanelRegistry,
	createControlPanelWindow,
	getAvailableViewModesForEra,
	getControlPanelStylesheet,
	getDefaultSystemInfoForEra,
	getDefaultViewModeForEra,
	normalizeControlPanelEra,
	resolveControlPanelStyleMode,
} = await import('./controlPanelHost.ts');

const {
	Rundll32Dispatcher,
	parseControlRunDllArgs,
	parsePrintUIEntryArgs,
	parseRundll32CommandLine,
	runDll32,
} = await import('./rundll32.ts');

// ============================================================================
// rundll32.exe Command-Line Parsing Tests
// ============================================================================

test('parseRundll32CommandLine handles standard, quoted, spaced-comma, and suffixless forms', () => {
	const c1 = parseRundll32CommandLine('rundll32.exe shell32.dll,Control_RunDLL desk.cpl');
	assert.ok(c1);
	assert.equal(c1.dllName, 'shell32.dll');
	assert.equal(c1.entryPoint, 'Control_RunDLL');
	assert.equal(c1.argsString, 'desk.cpl');

	const c2 = parseRundll32CommandLine('"C:\\Program Files\\My App\\helper.dll" , RunEntry "hello world" 42');
	assert.ok(c2);
	assert.equal(c2.rawDllPath, 'C:\\Program Files\\My App\\helper.dll');
	assert.equal(c2.dllName, 'helper.dll');
	assert.equal(c2.entryPoint, 'RunEntry');
	assert.deepEqual(c2.args, ['hello world', '42']);

	const c3 = parseRundll32CommandLine('USER32, LockWorkStation');
	assert.ok(c3);
	assert.equal(c3.dllName, 'user32.dll');
	assert.equal(c3.entryPoint, 'LockWorkStation');
	assert.equal(c3.argsString, '');

	const c4 = parseRundll32CommandLine('"C:\\Windows\\System32\\rundll32.exe" sysdm.cpl,EditEnvironmentVariables');
	assert.ok(c4);
	assert.equal(c4.dllName, 'sysdm.cpl');
	assert.equal(c4.entryPoint, 'EditEnvironmentVariables');

	const c5 = parseRundll32CommandLine('mydll.dll,#42 arg1');
	assert.ok(c5);
	assert.equal(c5.dllName, 'mydll.dll');
	assert.equal(c5.entryPoint, '#42');
	assert.equal(c5.ordinal, 42);
	assert.deepEqual(c5.args, ['arg1']);

	assert.equal(parseRundll32CommandLine(''), null);
	assert.equal(parseRundll32CommandLine('rundll32.exe'), null);
	assert.equal(parseRundll32CommandLine('rundll32.exe onlydll.dll'), null);
});

test('parseControlRunDllArgs parses applet, @idx, and tab forms', () => {
	const p1 = parseControlRunDllArgs('desk.cpl,@0,1');
	assert.equal(p1.applet, 'desk.cpl');
	assert.equal(p1.subIndex, 0);
	assert.equal(p1.tab, 1);

	const p2 = parseControlRunDllArgs('"C:\\Windows\\System32\\main.cpl",@1');
	assert.equal(p2.applet, 'main.cpl');
	assert.equal(p2.subIndex, 1);
	assert.equal(p2.tab, undefined);

	const p3 = parseControlRunDllArgs('desk.cpl,,Settings');
	assert.equal(p3.applet, 'desk.cpl');
	assert.equal(p3.subIndex, 0);
	assert.equal(p3.tab, 'Settings');

	const p4 = parseControlRunDllArgs('');
	assert.equal(p4.applet, null);
});

// ============================================================================
// rundll32.exe HLE Dispatch & Guest Fallback Tests
// ============================================================================

test('runDll32 dispatches Control_RunDLL desk.cpl directly to Control Panel applet and tab', async () => {
	let openedEvent = null;
	const res = await runDll32('rundll32.exe shell32.dll,Control_RunDLL desk.cpl,@0,1', {
		era: 'winxp',
		onOpenControlPanel(ev) {
			openedEvent = ev;
		},
	});

	assert.equal(res.ok, true);
	assert.equal(res.handled, true);
	assert.equal(res.via, 'hle');
	assert.equal(res.exitCode, 0);
	assert.equal(res.action, 'Control_RunDLL');
	assert.ok(res.controlPanelWindow);
	assert.ok(res.cplResult?.ok);
	assert.equal(res.cplResult.applet?.id, 'desk.cpl');
	assert.equal(res.cplResult.tabIndex, 1);
	assert.equal(res.cplResult.tabId, 'settings');
	assert.ok(openedEvent);
	assert.equal(openedEvent.era, 'winxp');
	assert.equal(res.controlPanelWindow.getState().activeAppletId, 'desk.cpl');
});

test('runDll32 dispatches LockWorkStation, FileProtocolHandler, SetSuspendState, EditEnvironmentVariables, PrintUIEntry', async () => {
	let locked = false;
	const lockRes = await runDll32('rundll32.exe user32.dll,LockWorkStation', {
		onLockWorkStation() {
			locked = true;
		},
	});
	assert.equal(lockRes.ok, true);
	assert.equal(lockRes.action, 'LockWorkStation');
	assert.equal(locked, true);

	const openedTargets = [];
	const urlRes = await runDll32('rundll32 url.dll,FileProtocolHandler https://holyunb.locker', {
		onFileProtocolHandler(req) {
			openedTargets.push(req);
		},
	});
	assert.equal(urlRes.ok, true);
	assert.equal(openedTargets[0].kind, 'url');
	assert.equal(openedTargets[0].scheme, 'https');
	assert.equal(openedTargets[0].target, 'https://holyunb.locker');

	const fileRes = await runDll32('rundll32.exe url,FileProtocolHandler "C:\\Windows\\win.ini"', {
		onFileProtocolHandler(req) {
			openedTargets.push(req);
		},
	});
	assert.equal(fileRes.ok, true);
	assert.equal(openedTargets[1].kind, 'file');
	assert.equal(openedTargets[1].scheme, null);
	assert.equal(openedTargets[1].target, 'C:\\Windows\\win.ini');

	let suspendReq = null;
	const suspRes = await runDll32('rundll32.exe powrprof.dll,SetSuspendState 1,1,0', {
		onSetSuspendState(req) {
			suspendReq = req;
		},
	});
	assert.equal(suspRes.ok, true);
	assert.deepEqual(suspendReq, {
		hibernate: true,
		forceCritical: true,
		disableWakeEvent: false,
	});

	let envHookCalled = false;
	const envRes = await runDll32('rundll32.exe sysdm.cpl,EditEnvironmentVariables', {
		era: 'win10',
		onEditEnvironmentVariables(_win, cplResult) {
			envHookCalled = true;
			assert.equal(cplResult.applet?.id, 'sysdm.cpl');
			assert.equal(cplResult.tabId, 'advanced');
		},
	});
	assert.equal(envRes.ok, true);
	assert.equal(envHookCalled, true);

	let printReq = null;
	const printRes = await runDll32(
		'rundll32.exe printui.dll,PrintUIEntry /p /n "Microsoft Print to PDF" /q',
		{
			onPrintUIEntry(req) {
				printReq = req;
			},
		},
	);
	assert.equal(printRes.ok, true);
	assert.equal(printReq.action, 'properties');
	assert.equal(printReq.printerName, 'Microsoft Print to PDF');
	assert.equal(printReq.quiet, true);
});

test('runDll32 falls back to guest PE loader callback for unknown DLLs and handles parse errors', async () => {
	const fallbackCalls = [];
	const res = await runDll32('rundll32.exe "C:\\App\\custom.dll",CustomEntry foo bar', {
		fallbackGuestLoader(req) {
			fallbackCalls.push(req);
			return {
				ok: true,
				handled: true,
				via: 'guest-fallback',
				exitCode: 0,
				command: req.command,
				payload: { guestLoaded: true },
			};
		},
	});
	assert.equal(res.ok, true);
	assert.equal(res.via, 'guest-fallback');
	assert.equal(fallbackCalls.length, 1);
	assert.equal(fallbackCalls[0].dllName, 'custom.dll');
	assert.equal(fallbackCalls[0].entryPoint, 'CustomEntry');
	assert.deepEqual(fallbackCalls[0].args, ['foo', 'bar']);

	const unhandled = await runDll32('rundll32.exe mystery.dll,MissingEntry');
	assert.equal(unhandled.ok, false);
	assert.equal(unhandled.handled, false);
	assert.equal(unhandled.via, 'unhandled');

	const parseErr = await runDll32('   ');
	assert.equal(parseErr.ok, false);
	assert.equal(parseErr.via, 'parse-error');
});

test('Rundll32Dispatcher supports registering custom HLE handlers', async () => {
	const dispatcher = new Rundll32Dispatcher();
	dispatcher.registerHandler('demo.dll', 'Ping', (cmd) => ({
		ok: true,
		handled: true,
		via: 'hle',
		exitCode: 0,
		command: cmd,
		action: 'Ping',
		payload: { echo: cmd.argsString },
	}));

	assert.equal(dispatcher.hasHandler('DEMO', 'ping'), true);
	const res = await dispatcher.dispatch('rundll32 demo,Ping hello');
	assert.equal(res.ok, true);
	assert.equal(res.payload?.echo, 'hello');
});

// ============================================================================
// Control Panel Host Era, Discovery, Applet & Plugin Tests
// ============================================================================

test('Control Panel eras map to authentic styles, view modes, and system info across Win95 to Win11', () => {
	const expectedStyle = {
		win95: 'classic',
		win98: 'classic',
		winme: 'classic',
		winnt4: 'classic',
		win2k: 'classic',
		winxp: 'xp-luna',
		win7: 'win7-aero',
		win81: 'win81-metro',
		win10: 'win10-fluent',
		win11: 'win11-mica',
	};

	for (const era of CONTROL_PANEL_ERAS) {
		assert.equal(resolveControlPanelStyleMode(era), expectedStyle[era], `${era} styleMode`);
		const defaultView = getDefaultViewModeForEra(era);
		if (expectedStyle[era] === 'classic') {
			assert.equal(defaultView, 'classic', `${era} default view`);
		} else {
			assert.equal(defaultView, 'category', `${era} default view`);
		}
		const sysInfo = getDefaultSystemInfoForEra(era);
		assert.ok(sysInfo.osName.length > 0);
		assert.ok(sysInfo.buildNumber.length > 0);
	}

	// Alias normalization
	assert.equal(normalizeControlPanelEra('NT4'), 'winnt4');
	assert.equal(normalizeControlPanelEra('Win2K'), 'win2k');
	assert.equal(normalizeControlPanelEra('WinXP'), 'winxp');
	assert.equal(normalizeControlPanelEra('Win8.1'), 'win81');
	assert.equal(normalizeControlPanelEra('Win11'), 'win11');

	// XP Luna Category <-> Classic toggle
	const xpHost = createControlPanelWindow('WinXP');
	assert.equal(xpHost.styleMode, 'xp-luna');
	assert.equal(xpHost.getViewMode(), 'category');
	assert.equal(xpHost.toggleClassicView(), 'classic');
	assert.equal(xpHost.getViewMode(), 'classic');
	assert.equal(xpHost.toggleClassicView(), 'category');

	// Win7+ supports Category, Large icons, Small icons
	assert.deepEqual(getAvailableViewModesForEra('win7'), ['category', 'large-icons', 'small-icons']);
	assert.deepEqual(getAvailableViewModesForEra('win11'), ['category', 'large-icons', 'small-icons']);
});

test('All 10 built-in .cpl applets are discoverable and invocable across all Windows eras', () => {
	const requiredApplets = [
		'desk.cpl',
		'timedate.cpl',
		'sysdm.cpl',
		'appwiz.cpl',
		'mmsys.cpl',
		'main.cpl',
		'ncpa.cpl',
		'intl.cpl',
		'powercfg.cpl',
		'useraccounts',
	];

	for (const era of CONTROL_PANEL_ERAS) {
		const host = createControlPanelWindow(era);
		const listed = host.listVisibleApplets();
		assert.ok(listed.length >= requiredApplets.length, `${era}: at least 10 applets`);

		for (const id of requiredApplets) {
			const res = host.openApplet(id);
			assert.equal(res.ok, true, `${era}: openApplet(${id}) should succeed`);
			assert.ok(res.applet, `${era}: applet object returned for ${id}`);
			assert.equal(host.getState().activeAppletId, res.applet.id);
		}
		host.openHome();
		assert.equal(host.getState().activeAppletId, null);
	}

	// Era-authentic display names
	const reg = new ControlPanelRegistry(true);
	const appwiz = reg.getApplet('appwiz.cpl');
	assert.ok(appwiz);
	assert.equal(reg.getAppletDisplayName(appwiz, 'win98'), 'Add/Remove Programs');
	assert.equal(reg.getAppletDisplayName(appwiz, 'winxp'), 'Add or Remove Programs');
	assert.equal(reg.getAppletDisplayName(appwiz, 'win7'), 'Programs and Features');
});

test('ControlPanelRegistry supports custom CPlApplet plugin registration and CPL_* message protocol', () => {
	const reg = new ControlPanelRegistry(true);
	const messages = [];

	reg.registerApplet({
		id: 'customaudio.cpl',
		cplFile: 'customaudio.cpl',
		canonicalName: 'Vendor.CustomAudio',
		name: 'Custom DSP Mixer',
		description: 'Third-party DSP mixer applet.',
		category: 'hardware-sound',
		iconSvg: 'data:image/svg+xml,<svg/>',
		aliases: ['dspmixer'],
		subApplets: ['Mixer', 'Equalizer'],
		tabs: [
			{ id: 'mixer', label: 'Mixer' },
			{ id: 'eq', label: 'Equalizer' },
		],
		onCPlMessage(msg, lParam1, lParam2) {
			messages.push({ msg, lParam1, lParam2 });
			if (msg === CPL_INIT) return 1;
			if (msg === CPL_GETCOUNT) return 2;
			return 0;
		},
	});

	assert.ok(reg.getApplet('customaudio.cpl'));
	assert.ok(reg.getApplet('dspmixer'));
	assert.ok(reg.getApplet('C:\\Windows\\System32\\CUSTOMAUDIO.CPL'));

	const res = reg.invokeCPlApplet('customaudio.cpl', { subIndex: 1, params: '/eq' });
	assert.equal(res.ok, true);
	assert.equal(res.cplCount, 2);
	assert.equal(res.subIndex, 1);
	assert.equal(res.tabId, 'eq');
	assert.deepEqual(
		messages.map((m) => m.msg),
		[CPL_INIT, CPL_GETCOUNT, CPL_NEWINQUIRE, CPL_STARTWPARMSW],
	);

	messages.length = 0;
	const dblRes = reg.invokeCPlApplet('dspmixer', { subIndex: 0 });
	assert.equal(dblRes.ok, true);
	assert.deepEqual(
		messages.map((m) => m.msg),
		[CPL_INIT, CPL_GETCOUNT, CPL_NEWINQUIRE, CPL_DBLCLK],
	);

	assert.equal(reg.unregisterApplet('customaudio.cpl'), true);
	assert.equal(reg.getApplet('customaudio.cpl'), undefined);
});

test('ControlPanelWindow search, settings callbacks, and pure CSS stylesheet', () => {
	const changes = [];
	const host = createControlPanelWindow('win7', {
		onSettingChange(key, value) {
			changes.push({ key, value });
		},
	});

	const hits = host.setSearchQuery('network');
	assert.ok(hits.some((a) => a.id === 'Microsoft.NetworkAndSharingCenter'));

	host.updateSetting('wallpaper', 'Harmony (Aero)');
	host.updateSetting('volume', 42);
	assert.equal(host.getSettings().volume, 42);
	assert.equal(changes.length, 2);
	assert.equal(changes[1].key, 'volume');
	assert.equal(changes[1].value, 42);

	const css = getControlPanelStylesheet();
	assert.ok(css.includes('.vcp-classic'));
	assert.ok(css.includes('.vcp-xp-luna'));
	assert.ok(css.includes('.vcp-win7-aero'));
	assert.ok(css.includes('.vcp-win11-mica'));

	const printParsed = parsePrintUIEntryArgs('/il /f "C:\\inf\\prn.inf" /n "Office Laser"');
	assert.equal(printParsed.action, 'install-local');
	assert.equal(printParsed.infPath, 'C:\\inf\\prn.inf');
	assert.equal(printParsed.printerName, 'Office Laser');
});

test('Control Panel lists the items found on each era disk, with icons from their modules', () => {
	const expected = { win95: 20, win98: 23, winme: 24, winnt4: 28, win2k: 25, winxp: 19, win7: 40, win81: 21, win10: 18, win11: 35 };
	const reg = new ControlPanelRegistry(true);
	for (const era of CONTROL_PANEL_ERAS) {
		const listed = reg.listApplets(era);
		assert.equal(listed.length, expected[era], `${era} item count`);
		for (const ap of listed) {
			assert.ok(ap.iconUrl?.startsWith(`/icons/windows-real/cpl/${era}/`), `${era}/${ap.name} icon`);
			assert.ok(ap.iconUrlSmall?.endsWith('-16.png'), `${era}/${ap.name} small icon`);
		}
	}
	const xp = reg.listApplets('winxp').map((a) => a.name);
	assert.ok(xp.includes('Printers and Faxes'));
	assert.ok(xp.includes('Taskbar and Start Menu'));
	assert.ok(reg.listApplets('win95').some((a) => a.name === 'Add New Hardware'));

	// main.cpl,@1 is Keyboard; the era item opens the built-in Keyboard page
	const kbd = reg.invokeCPlApplet('main.cpl', { era: 'winxp', subIndex: 1 });
	assert.equal(kbd.ok, true);
	assert.equal(kbd.applet.name, 'Keyboard');
	assert.equal(kbd.tabId, 'keyboard');

	// XP category view files Fonts and Add Hardware under Other Control Panel Options
	const xpHost = createControlPanelWindow('winxp');
	xpHost.selectCategory('other');
	const other = xpHost.listVisibleApplets().map((a) => a.name);
	assert.ok(other.includes('Fonts'));
	assert.ok(other.includes('Add Hardware'));
});
