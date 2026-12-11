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
	cmdEraInfoFor,
	controlPanelEraFor,
	mmcThemeFor,
	parseCmdSwitches,
	routeControlArgs,
	routeNtUtilityCommand,
	splitFirstToken,
} = await import('./ntUtilityRoute.ts');

const inSession = { windowsSession: true };
const outside = { windowsSession: false };

test('control.exe opens the Control Panel host only inside a Windows session', () => {
	assert.deepEqual(routeNtUtilityCommand('control', '', inSession), {
		kind: 'control-panel',
		applet: null,
		subIndex: 0,
	});
	assert.deepEqual(routeNtUtilityCommand('C:\\WINDOWS\\system32\\control.exe', '', inSession), {
		kind: 'control-panel',
		applet: null,
		subIndex: 0,
	});
	assert.equal(routeNtUtilityCommand('control', '', outside), null);
	assert.equal(routeNtUtilityCommand('control.exe', 'desk.cpl', outside), null);
});

test('control.exe applet arguments pick the applet, sub-applet and tab', () => {
	assert.deepEqual(routeNtUtilityCommand('control.exe', 'desk.cpl', inSession), {
		kind: 'control-panel',
		applet: 'desk.cpl',
		subIndex: 0,
		tab: undefined,
	});
	assert.deepEqual(routeNtUtilityCommand('control sysdm.cpl,,3', '', inSession), {
		kind: 'control-panel',
		applet: 'sysdm.cpl',
		subIndex: 0,
		tab: 3,
	});
	assert.deepEqual(routeControlArgs('main.cpl @1'), {
		kind: 'control-panel',
		applet: 'main.cpl',
		subIndex: 1,
		tab: undefined,
	});
	assert.deepEqual(routeControlArgs('/name Microsoft.System /page advanced'), {
		kind: 'control-panel',
		applet: 'Microsoft.System',
		subIndex: 0,
		tab: 'advanced',
	});
	assert.deepEqual(routeControlArgs('keyboard'), {
		kind: 'control-panel',
		applet: 'main.cpl',
		subIndex: 1,
	});
	assert.deepEqual(routeControlArgs('printers'), { kind: 'control-panel', applet: null, subIndex: 0 });
	assert.deepEqual(routeControlArgs('admintools'), { kind: 'admin-tools' });
	assert.deepEqual(routeControlArgs('/name Microsoft.DeviceManager'), { kind: 'mmc', snapIn: 'devmgmt.msc' });
});

test('a bare .cpl name is a control.exe request', () => {
	assert.deepEqual(routeNtUtilityCommand('timedate.cpl', '', inSession), {
		kind: 'control-panel',
		applet: 'timedate.cpl',
		subIndex: 0,
		tab: undefined,
	});
	assert.equal(routeNtUtilityCommand('timedate.cpl', '', outside), null);
});

test('Control Panel and Administrative Tools shell folders route to the hosts', () => {
	const cp = { kind: 'control-panel', applet: null, subIndex: 0 };
	assert.deepEqual(routeNtUtilityCommand('explorer.exe', '::{21EC2020-3AEA-1069-A2DD-08002B30309D}', inSession), cp);
	assert.deepEqual(routeNtUtilityCommand('::{26EE0668-A00A-44D7-9371-BEB064C98683}', '', inSession), cp);
	assert.deepEqual(routeNtUtilityCommand('shell:ControlPanelFolder', '', inSession), cp);
	assert.deepEqual(
		routeNtUtilityCommand('explorer', 'shell:::{D20EA4E1-3957-11d2-A40B-0C5020524153}', inSession),
		{ kind: 'admin-tools' },
	);
	assert.equal(routeNtUtilityCommand('explorer.exe', 'C:\\', inSession), null);
	assert.equal(routeNtUtilityCommand('explorer.exe', '::{21EC2020-3AEA-1069-A2DD-08002B30309D}', outside), null);
});

test('rundll32 keeps its whole argument string for the dispatcher', () => {
	assert.deepEqual(routeNtUtilityCommand('rundll32.exe shell32.dll,Control_RunDLL desk.cpl,,3', '', inSession), {
		kind: 'rundll32',
		commandLine: 'shell32.dll,Control_RunDLL desk.cpl,,3',
	});
	assert.deepEqual(routeNtUtilityCommand('rundll32.exe', 'url.dll,FileProtocolHandler https://example.com', inSession), {
		kind: 'rundll32',
		commandLine: 'url.dll,FileProtocolHandler https://example.com',
	});
	assert.equal(routeNtUtilityCommand('rundll32 user32.dll,LockWorkStation', '', outside), null);
});

test('cmd.exe goes to the command processor inside a session', () => {
	assert.deepEqual(routeNtUtilityCommand('cmd', '', inSession), { kind: 'cmd', argsString: '' });
	assert.deepEqual(routeNtUtilityCommand('C:\\Windows\\System32\\cmd.exe', '/k dir', inSession), {
		kind: 'cmd',
		argsString: '/k dir',
	});
	assert.equal(routeNtUtilityCommand('cmd.exe', '', outside), null);
	assert.equal(routeNtUtilityCommand('command.com', '', inSession), null);
});

test('.msi packages go to msiexec with or without a session', () => {
	assert.deepEqual(routeNtUtilityCommand('C:\\setup.msi', '', outside), {
		kind: 'msiexec',
		argsString: '/i C:\\setup.msi',
	});
	assert.deepEqual(routeNtUtilityCommand('C:\\Documents and Settings\\user\\My App.msi', '', inSession), {
		kind: 'msiexec',
		argsString: '/i "C:\\Documents and Settings\\user\\My App.msi"',
	});
	assert.deepEqual(routeNtUtilityCommand('"D:\\pkg\\tool.msi"', '/qn', inSession), {
		kind: 'msiexec',
		argsString: '/i D:\\pkg\\tool.msi /qn',
	});
	assert.deepEqual(routeNtUtilityCommand('msiexec.exe', '/x {1234} /qn', inSession), {
		kind: 'msiexec',
		argsString: '/x {1234} /qn',
	});
	assert.deepEqual(routeNtUtilityCommand('msiexec /i "C:\\a b\\x.msi"', '', inSession), {
		kind: 'msiexec',
		argsString: '/i "C:\\a b\\x.msi"',
	});
});

test('MMC snap-ins and Administrative Tools go to the MMC host', () => {
	for (const snap of ['devmgmt.msc', 'services.msc', 'eventvwr.msc', 'diskmgmt.msc']) {
		assert.deepEqual(routeNtUtilityCommand(snap, '', inSession), { kind: 'mmc', snapIn: snap });
		assert.deepEqual(routeNtUtilityCommand('mmc.exe', `C:\\Windows\\System32\\${snap}`, inSession), {
			kind: 'mmc',
			snapIn: snap,
		});
		assert.equal(routeNtUtilityCommand(snap, '', outside), null);
	}
	assert.deepEqual(routeNtUtilityCommand('compmgmt.msc', '', inSession), { kind: 'admin-tools' });
	assert.deepEqual(routeNtUtilityCommand('mmc', '', inSession), { kind: 'admin-tools' });
	assert.equal(routeNtUtilityCommand('gpedit.msc', '', inSession), null);
});

test('other programs are left to the existing launcher', () => {
	for (const cmd of ['notepad', 'calc.exe', 'regedit', 'ms-settings:', 'https://example.com']) {
		assert.equal(routeNtUtilityCommand(cmd, '', inSession), null, cmd);
	}
});

test('era helpers map each Windows edition to its host look', () => {
	assert.equal(controlPanelEraFor('win31'), 'win95');
	assert.equal(controlPanelEraFor('win7'), 'win7');
	assert.equal(mmcThemeFor('win2k'), 'classic');
	assert.equal(mmcThemeFor('winxp'), 'xp');
	assert.equal(mmcThemeFor('win7'), 'win7');
	assert.equal(mmcThemeFor('win11'), 'win10');
	assert.match(cmdEraInfoFor('winxp').banner, /Windows XP \[Version 5\.1\.2600\]/);
	assert.equal(cmdEraInfoFor('win10').cwd, 'C:\\Users\\user');
});

test('cmd switches and token splitting', () => {
	assert.deepEqual(parseCmdSwitches('/c "dir C:\\"'), { initial: 'dir C:\\', closeAfter: true });
	assert.deepEqual(parseCmdSwitches('/K echo hi'), { initial: 'echo hi', closeAfter: false });
	assert.deepEqual(parseCmdSwitches(''), { initial: null, closeAfter: false });
	assert.deepEqual(splitFirstToken('"C:\\Program Files\\x.exe" -a'), { target: 'C:\\Program Files\\x.exe', rest: '-a' });
});
