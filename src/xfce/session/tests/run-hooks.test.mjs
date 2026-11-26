import test from 'node:test';
import assert from 'node:assert/strict';
import { launchDesktopFilesOnLogin, launchDesktopFilesOnShutdown, checkValidExec } from '../xfsm-run-hooks.ts';

test('guest run hooks obey config priority, desktop filters, TryExec and hook type', async () => {
	const files = new Map(Object.entries({
		'/home/user/.config/autostart/hidden.desktop': 'Hidden=true\nExec=bad',
		'/etc/xdg/autostart/hidden.desktop': 'Exec=bad',
		'/etc/xdg/autostart/login.desktop': 'Exec=ok %u\nOnlyShowIn=XFCE;\nTryExec=ok\nTerminal=true',
		'/etc/xdg/autostart/not.desktop': 'Exec=bad\nNotShowIn=Xfce;',
		'/etc/xdg/autostart/override.desktop': 'Exec=ok\nOnlyShowIn=GNOME;\nX-XFCE-Autostart-Override=true',
		'/etc/xdg/autostart/missing.desktop': 'Exec=bad\nTryExec=missing',
		'/etc/xdg/autostart/logout.desktop': 'Exec=bye\nRunHook=1',
		'/etc/xdg/autostart/at-spi-foo.desktop': 'Exec=at-spi\nOnlyShowIn=GNOME;',
		'/etc/xdg/autostart/link.desktop': 'Exec=bad\nType=Link',
	}));
	const launched=[];
	const services={
		env:{HOME:'/home/user',PATH:'/usr/bin'},
		fs:{
			readDir:async folder=>[...files.keys()].filter(p=>p.startsWith(folder+'/')).map(p=>p.slice(folder.length+1)),
			readFile:async path=>new TextEncoder().encode('[Desktop Entry]\n'+files.get(path)),
			stat:async path=>{if(path!=='/usr/bin/ok')throw Error('missing');return {directory:false,executable:true};},
		},
		launcher:{launch:async entry=>launched.push(entry)},
	};
	assert.equal(await checkValidExec('ok --arg',services),true);
	assert.equal(await launchDesktopFilesOnLogin(services),2);
	assert.deepEqual(launched.map(e=>e.id),['login.desktop','override.desktop']);
	assert.equal(launched[0].terminal,true);
	assert.equal(await launchDesktopFilesOnLogin(services,true),1);
	assert.equal(launched.at(-1).id,'at-spi-foo.desktop');
	assert.equal(await launchDesktopFilesOnShutdown(services,'logout'),1);
	assert.equal(launched.at(-1).id,'logout.desktop');
});
