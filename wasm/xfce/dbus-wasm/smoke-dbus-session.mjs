// Real session regression: activate Thunar from its D-Bus interface, then
// exercise the opt-in notification and menu helpers without a wasm worker.
// Run via the browser slot, with a built private session runtime.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const probe = fileURLToPath(new URL('../vibeos-session-wasm/smoke-vibeos-session.mjs', import.meta.url));
const expression = `(async () => {
	const api = window.vibeosSession;
	await api.ready;
	const assert = (ok, label) => { if (!ok) throw Error(label); };
	const { DBusClient } = await import('./dbus-js-client.mjs');
	const client = await DBusClient.connect(api.kernel.dbusRouter);
	const name = 'org.xfce.FileManager';
	const wait = async (predicate, label) => {
		for (let i = 0; i < 200; i++) {
			const result = await predicate();
			if (result) return result;
			await new Promise(r => setTimeout(r, 100));
		}
		throw Error(label);
	};
	try {
		assert(!(await client.busCall('NameHasOwner', 's', [name]))[0], 'Thunar already owned its name before activation');
		await client.call({ destination: name, path: '/org/xfce/FileManager', interface: name,
			member: 'DisplayFolder', signature: 'sss', values: ['file:///home/user', '', ''] });
		assert((await client.busCall('NameHasOwner', 's', [name]))[0], 'Thunar did not acquire its name');
		assert(api.processes().some(p => p.name === 'thunar'), 'No Thunar process');
		const windows = () => JSON.parse(window.vibeosDaemon.UTF8ToString(window.vibeosDaemon._broadway_wasm_toplevels_json()));
		await wait(() => windows().some(w => w.visible && /Thunar/.test(w.title)), 'No visible Thunar window');
		const before = new Set(windows().filter(w => w.visible).map(w => w.id));
		const notification = await api.run(['notify-send', '-p', 'JS D-Bus smoke', 'notification body']);
		assert(notification.code === 0 && /^\\d+$/.test(notification.stdout.trim()), 'notify-send failed: ' + JSON.stringify(notification));
		assert(api.kernel.procs.get(notification.pid)?.worker === null, 'notify-send used a wasm worker');
		await wait(() => windows().some(w => w.visible && w.type_hint === 11 && !before.has(w.id)), 'No notification popup');
		await wait(async () => (await client.busCall('NameHasOwner', 's', ['org.xfce.Panel']))[0], 'Panel did not start');
		const menu = await api.run(['xfce4-popup-applicationsmenu']);
		assert(menu.code === 0, 'Applications menu helper failed: ' + JSON.stringify(menu));
		assert(api.kernel.procs.get(menu.pid)?.worker === null, 'Applications menu helper used a wasm worker');
		await wait(() => windows().some(w => w.temp && w.visible && w.x < 60 && w.height > 100), 'No applications menu popup');
		return { pass: 'Thunar activation, real notification and applications menu, JS helper exits without wasm', notification, menu };
	} finally { client.close(); }
})()`;
const result = spawnSync(process.execPath, [probe, '--probe'], {
	stdio: 'inherit',
	env: {
		...process.env,
		VIBEOS_PROBE_APPS: 'xfce4-panel&bus=js&helpers=js',
		VIBEOS_PROBE_WAIT: process.env.VIBEOS_PROBE_WAIT ?? '15000',
		VIBEOS_PROBE_EVAL: expression,
	},
});
process.exit(result.status ?? 1);
