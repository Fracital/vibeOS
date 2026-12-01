// Behavior differential: the wasm xfce4-notifyd 0.9.7 against the native JS
// port, in a real vibeOS session. Each arm boots a fresh browser profile,
// joins the session bus as a plain client (dbus-js-client.mjs on the bus
// Worker's router), drives the same script of D-Bus calls, xfconf writes,
// popup clicks and settings dialog clicks, and records replies, signals,
// xfconf state and the history database. The arms must produce the same
// normalized transcript.
//
// Run through the coordinator's browser slot. Firefox needs a private Xvfb:
//   slot browser xvfb-run -a -s '-screen 0 1600x1000x24' \
//     node src/xfce/notifyd/tests/differential.mjs [--engine=chromium|firefox] [--dpr=1|2]
// VIBEOS_CANDIDATE is the built dist to serve (default dist).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { chromium, firefox, freePort, pause, poll } from './browsers.mjs';

const engineFilter = process.argv.find(arg => arg.startsWith('--engine='))?.slice(9);
const dprFilter = Number(process.argv.find(arg => arg.startsWith('--dpr='))?.slice(6) || 0);
const out = resolve(process.env.NOTIFYD_CAPTURE_DIR ?? '.parity/notifyd-differential');
const root = resolve(process.env.VIBEOS_CANDIDATE ?? 'dist');
await mkdir(out, { recursive: true });

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.data': 'application/octet-stream', '.ico': 'image/x-icon' };
const server = createServer(async (req, res) => {
	res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
	res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
	res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
	res.setHeader('Cache-Control', 'no-store');
	try {
		const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
		let file = resolve(root, '.' + path);
		if (file !== root && !file.startsWith(root + sep)) throw Error('bad path');
		if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
		res.setHeader('Content-Type', mime[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream');
		res.end(await readFile(file));
	} catch (error) { res.statusCode = 404; res.end(String(error)); }
});
// NOTIFYD_PORT_BASE: HTTP on the base, the browser's debug port on base+1,
// inside a stream's assigned range; unset picks free ports
const portBase = Number(process.env.NOTIFYD_PORT_BASE || 0);
await new Promise(resolve => server.listen(portBase, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port + '/';

const FDO = { destination: 'org.freedesktop.Notifications', path: '/org/freedesktop/Notifications', interface: 'org.freedesktop.Notifications' };
const LOG = { destination: 'org.xfce.Notifyd', path: '/org/xfce/Notifyd', interface: 'org.xfce.Notifyd.Log' };
const v = (signature, value) => ({ signature, value });

// in-page steps: each runs in the top document with W, the session frame
const steps = {
	async setup(w) {
		const s = w.vibeosSession;
		await s.ready;
		const router = s.services.bus?.router;
		if (!router) throw Error('the session bus does not run in its Worker; no router to join');
		const { DBusClient } = await w.Function("return import('./dbus-js-client.mjs')")();
		const c = await DBusClient.connect(router);
		const t0 = performance.now();
		const events = [];
		c.onSignal(sig => {
			const notifyName = sig.member === 'NameOwnerChanged' && /^org\.(freedesktop\.Notifications|xfce\.Notifyd)$/.test(sig.values[0]);
			if (sig.interface === 'org.freedesktop.Notifications' || sig.interface === 'org.xfce.Notifyd.Log' || notifyName)
				events.push({ t: Math.round(performance.now() - t0), member: sig.member, values: sig.values.map(x => typeof x === 'bigint' ? String(x) : x) });
		});
		for (const rule of ["type='signal',interface='org.freedesktop.Notifications'", "type='signal',interface='org.xfce.Notifyd.Log'", "type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged'"])
			await c.busCall('AddMatch', 's', [rule]);
		w.__nd = { c, events, s };
		return true;
	},
	async call(w, msg) {
		const plain = x => typeof x === 'bigint' ? String(x) : Array.isArray(x) ? x.map(plain) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, plain(y)])) : x;
		try { return { values: plain(await w.__nd.c.call(msg)) }; }
		catch (error) { return { error: error.name, message: String(error.message) }; }
	},
	async owner(w, name) {
		try { return (await w.__nd.c.busCall('NameHasOwner', 's', [name]))[0]; } catch (error) { return String(error); }
	},
	events(w) { return w.__nd.events.splice(0); },
	// the channel as xfconfd holds it: each property's D-Bus type and value
	async xfconfTyped(w) {
		const plain = x => typeof x === 'bigint' ? String(x) : Array.isArray(x) ? x.map(plain) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, plain(y)])) : x;
		try {
			const [all] = await w.__nd.c.call({ destination: 'org.xfce.Xfconf', path: '/org/xfce/Xfconf', interface: 'org.xfce.Xfconf', member: 'GetAllProperties', signature: 'ss', values: ['xfce4-notifyd', '/'] });
			const entries = Array.isArray(all) ? all : Object.entries(all);
			return plain(entries).sort((a, b) => a[0] < b[0] ? -1 : 1);
		} catch (error) { return { error: error.name, message: String(error.message) }; }
	},
	async xfconf(w, args) { const r = await w.__nd.s.xfconfQuery(args); return { code: r.code, stdout: r.stdout.trim(), stderr: r.stderr.trim() }; },
	async run(w, argv) { const r = await w.__nd.s.run(argv); return { code: r.code, stdout: r.stdout, stderr: r.stderr.trim() }; },
	// popups and toplevels: native bubbles are DOM, wasm popups are Broadway surfaces
	markSurfaces() {
		for (const e of document.querySelectorAll('.xfce-notifyd-bubble,canvas.vo-gtk-surface,.vo-window')) e.__ndSeen = true;
		return true;
	},
	newSurfaces() {
		return [...document.querySelectorAll('.xfce-notifyd-bubble,canvas.vo-gtk-surface')].filter(e => !e.__ndSeen && e.getClientRects().length && getComputedStyle(e).visibility === 'visible').map(e => {
			const r = e.getBoundingClientRect();
			return { kind: e.classList.contains('xfce-notifyd-bubble') ? 'bubble' : 'surface', x: r.x, y: r.y, width: r.width, height: r.height, text: e.classList.contains('xfce-notifyd-bubble') ? e.textContent.trim() : null };
		}).filter(r => r.width > 30 && r.height > 20 && r.x >= 0 && r.y >= 0 && r.x + r.width <= innerWidth + 1 && r.y + r.height <= innerHeight + 1);
	},
	// screen region of a popup: thirds across, halves down. Placement is
	// behavior (/notify-location); exact pixels are parity territory
	region(_, r) {
		const col = r.x + r.width / 2 < innerWidth / 3 ? 'left' : r.x + r.width / 2 > innerWidth * 2 / 3 ? 'right' : 'center';
		return (r.y + r.height / 2 < innerHeight / 2 ? 'top' : 'bottom') + '-' + col;
	},
	// notify-send runs to its end; a hung client is a result, not a stuck run
	async runFor(w, [argv, ms]) {
		const timeout = new Promise(resolve => setTimeout(() => resolve({ timeout: true }), ms));
		const r = await Promise.race([w.__nd.s.run(argv), timeout]);
		return r.timeout ? r : { code: r.code, signal: r.signal, stdout: r.stdout.trim(), stderr: r.stderr.trim() };
	},
	bubbleButtons(_, summary) {
		const bubble = [...document.querySelectorAll('.xfce-notifyd-bubble')].find(e => e.textContent.includes(summary));
		if (!bubble) return null;
		const b = bubble.getBoundingClientRect();
		return [...bubble.querySelectorAll('button,.g-button')].filter(e => e.getClientRects().length).map(e => {
			const r = e.getBoundingClientRect();
			return { text: e.textContent.trim(), fromRight: b.right - (r.x + r.width / 2), fromBottom: b.bottom - (r.y + r.height / 2) };
		});
	},
	configWindow() {
		const win = [...document.querySelectorAll('.vo-window')].find(e => e.querySelector('.vo-window-title')?.textContent === 'Notifications');
		const client = win?.querySelector('.xfce-notifyd-config') ?? win?.querySelector('.vo-gtk-holder canvas');
		if (!client || !client.getClientRects().length) return null;
		const r = client.getBoundingClientRect();
		return { x: r.x, y: r.y, width: r.width, height: r.height, native: client.classList.contains('xfce-notifyd-config') };
	},
	configPoints(_, ids) {
		const root = document.querySelector('.xfce-notifyd-config');
		const result = {};
		for (const [key, selector, text] of ids) {
			const e = [...root.querySelectorAll(selector)].find(e => e.getClientRects().length && (text == null || e.textContent.trim() === text));
			if (!e) { result[key] = null; continue; }
			const r = e.getBoundingClientRect();
			result[key] = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
		}
		return result;
	},
	// the page fs returns raw bytes; a guest base64 through process stdout
	// lost bytes at chunk joins
	async readFile(w, path) {
		try {
			const bytes = new Uint8Array(await w.__nd.s.fs('read', path));
			let text = '';
			for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
			return btoa(text);
		} catch { return null; }
	},
	// introspection reduced to interface, member and argument signatures, so
	// generated GDBus XML and the JS exporter compare on what clients see
	async introspect(w, path) {
		try {
			const [xml] = await w.__nd.c.call({ destination: 'org.freedesktop.Notifications', path, interface: 'org.freedesktop.DBus.Introspectable', member: 'Introspect' });
			const doc = new DOMParser().parseFromString(xml, 'text/xml');
			return [...doc.querySelectorAll('node > interface')].map(i => ({
				name: i.getAttribute('name'),
				members: [...i.children].map(m => m.tagName + ' ' + m.getAttribute('name') + '(' + [...m.querySelectorAll('arg')].map(a => (a.getAttribute('direction') ?? (m.tagName === 'signal' ? 'out' : 'in')) + ':' + a.getAttribute('type')).join(',') + ')').sort(),
			})).filter(i => !i.name.startsWith('org.freedesktop.DBus.')).sort((a, b) => a.name < b.name ? -1 : 1);
		} catch (error) { return { error: error.name }; }
	},
};

function stepExpression(name, arg) {
	// method shorthand sources are valid members of an object literal
	return `(async()=>{const w=document.querySelector("iframe.vo-native-session-frame")?.contentWindow;const steps={${steps[name].toString()}};return await steps[${JSON.stringify(name)}](w,${JSON.stringify(arg ?? null)});})()`;
}

// TRANSCRIPT is filled in place, so a failing step keeps what came before
async function runArm(browser, arm, shared, transcript) {
	const { page } = browser;
	const step = (name, arg) => page.eval(stepExpression(name, arg));
	const rec = (label, value) => { transcript.push({ label, value }); return value; };
	// per-bucket signals are timing evidence; the async log-write drain and
	// synchronous NotificationClosed/ActionInvoked interleave differently per
	// run (idle scheduling), so the gate is the full signal multiset, not the
	// per-bucket order. Evidence is saved beside the transcript.
	const evidence = [];
	const signalLog = [];
	const ev = (label, value) => { evidence.push({ label, value }); return value; };
	const notify = (label, [app, replaces, icon, summary, body, actions, hints, timeout]) => step('call', { ...FDO, member: 'Notify', signature: 'susssasa{sv}i', values: [app, replaces, icon, summary, body, actions, Object.entries(hints), timeout] }).then(r => rec(label, r));
	const settle = async (label, ms) => { await pause(ms); const s = await step('events'); signalLog.push(...s); return ev(label + ' signals', s); };
	const xfset = (prop, type, value) => step('xfconf', ['-c', 'xfce4-notifyd', '-p', prop, '-n', '-t', type, '-s', value]);
	const popup = async (label, timeout = 8000) => {
		try { return await poll(label, () => step('newSurfaces'), r => r.length > 0, timeout); } catch { return []; }
	};
	// a popup to be clicked: its rectangle read until two reads 250 ms apart
	// agree, so a click lands where a user would see the control. In headed
	// Firefox at DPR 2 the action bubble was still laying out when its
	// buttons were measured, and the "No" click dismissed the body instead.
	const settledPopup = async label => {
		let last = (await popup(label))[0];
		for (let i = 0; last && i < 20; i++) {
			await pause(250);
			const next = (await step('newSurfaces'))[0];
			if (!next) break;
			if (['x', 'y', 'width', 'height'].every(k => Math.abs(next[k] - last[k]) < 0.5)) return next;
			last = next;
		}
		return last;
	};
	const shot = async label => writeFile(join(out, browser.engine + '-' + shared.dpr + '-' + arm + '-' + label + '.png'), await page.screenshot());

	// the default kernel mode, as the live site runs; NOTIFYD_EXTRA_QUERY adds
	// selectors such as kernel=worker for both arms alike
	const extra = process.env.NOTIFYD_EXTRA_QUERY ? '&' + process.env.NOTIFYD_EXTRA_QUERY : '';
	// native is the default URL; NOTIFYD_NATIVE_QUERY makes it explicit for a
	// build where the ports are still opt-in. wasm is the documented opt-out.
	const nativeQuery = process.env.NOTIFYD_NATIVE_QUERY ?? '';
	const url = origin + (arm === 'native' ? '?' + nativeQuery : '?native-notifyd=0&native-notifyd-config=0') + extra;
	await page.goto(url);
	if (browser.engine === 'firefox') { await pause(350); await page.scale(shared.dpr); }
	await poll('desktop boot', () => page.eval('document.querySelector("#vibeos-root")?.dataset.booted'), v => v === 'true', 120000);
	await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await poll('loader gone', () => page.eval('!document.querySelector("#vo-loader")'), Boolean, 120000);
	await poll('session ready', () => page.eval('(async()=>{const s=document.querySelector("iframe.vo-native-session-frame")?.contentWindow.vibeosSession;if(!s?.kernel)return false;await s.ready;return !!window.vibeosGtkWm?.sessions().length;})()'), Boolean, 120000);
	await page.focus();
	const runtime = await page.eval('(()=>{const s=document.querySelector("iframe.vo-native-session-frame").contentWindow.vibeosSession;return {wasmPid:s.services.notifyd??null,procs:s.processes().filter(p=>p.name==="xfce4-notifyd").map(p=>p.runtime??null)};})()');
	assert.equal(runtime.wasmPid !== null, arm === 'wasm', 'arm ' + arm + ' runtime ' + JSON.stringify(runtime));
	await step('setup');
	await poll('notifyd owner', () => step('owner', 'org.freedesktop.Notifications'), v => v === true, 60000);
	await pause(500);
	await step('events');

	rec('GetServerInformation', await step('call', { ...FDO, member: 'GetServerInformation' }));
	rec('GetCapabilities', await step('call', { ...FDO, member: 'GetCapabilities' }));
	rec('introspect fdo', await step('introspect', '/org/freedesktop/Notifications'));
	rec('introspect xfce', await step('introspect', '/org/xfce/Notifyd'));
	rec('owner org.xfce.Notifyd', await step('owner', 'org.xfce.Notifyd'));
	rec('xfconf log on', [await xfset('/notification-log', 'bool', 'true'), await xfset('/log-level', 'string', 'always')]);
	await pause(1000);

	// ids, replace, close
	await step('markSurfaces');
	const first = await notify('Notify first', ['diff-app', 0, 'dialog-information', 'First', 'Body <b>bold</b> &amp; <i>it</i>', [], { urgency: v('y', 1) }, 0]);
	// a popup appears for both; exact count/geometry is pixel territory
	rec('first popup shown', (await popup('first popup')).length > 0);
	const id1 = first.values?.[0];
	await notify('Notify replace', ['diff-app', id1, 'dialog-information', 'First updated', 'Second body', [], {}, 0]);
	await notify('Notify replace unknown 777', ['diff-app', 777, '', 'Unknown replace', 'x', [], {}, 0]);
	rec('Close first', await step('call', { ...FDO, member: 'CloseNotification', signature: 'u', values: [id1] }));
	rec('Close 777', await step('call', { ...FDO, member: 'CloseNotification', signature: 'u', values: [777] }));
	rec('Close unknown 424242', await step('call', { ...FDO, member: 'CloseNotification', signature: 'u', values: [424242] }));
	await settle('close', 1500);

	// expiry, and hover holding the expiry
	await notify('Notify expires 1500', ['diff-app', 0, '', 'Expires', 'soon', [], {}, 1500]);
	await settle('expiry', 6000);
	await step('markSurfaces');
	await notify('Notify hover 2500', ['diff-app', 0, '', 'Hover', 'held', [], {}, 2500]);
	const hover = await settledPopup('hover popup');
	rec('hover popup', !!hover);
	if (hover) {
		// several motion events, as a real pointer gives: upstream pauses the
		// expiry on motion-notify, not on enter
		for (let i = 0; i < 4; i++) { await page.move(hover.x + hover.width / 2 + i * 3, hover.y + hover.height / 2); await pause(100); }
		await settle('hovering', 5000);
		await page.move(20, 400);
	}
	await settle('after hover', 7000);

	// clicks: default action, dismiss, action button
	await step('markSurfaces');
	const def = await notify('Notify default action', ['diff-app', 0, '', 'Default', 'click body', ['default', 'Open'], {}, 0]);
	const defPopup = await settledPopup('default popup');
	rec('default popup', !!defPopup);
	if (defPopup) { await page.click(defPopup.x + defPopup.width / 2, defPopup.y + defPopup.height / 2); }
	await settle('default click', 2000);
	await step('markSurfaces');
	await notify('Notify dismiss', ['diff-app', 0, '', 'Dismiss', 'click me', [], {}, 0]);
	const dis = await settledPopup('dismiss popup');
	if (dis) await page.click(dis.x + dis.width / 2, dis.y + dis.height / 2);
	await settle('dismiss click', 2000);
	await step('markSurfaces');
	const act = await notify('Notify actions', ['diff-app', 0, '', 'Actions', 'press No', ['yes', 'Yes', 'no', 'No'], {}, 0]);
	const actPopup = await settledPopup('actions popup');
	if (arm === 'native') shared.buttons = await step('bubbleButtons', 'Actions');
	const no = shared.buttons?.find(b => b.text === 'No');
	rec('action buttons', shared.buttons?.map(b => b.text) ?? null);
	if (actPopup && no) await page.click(actPopup.x + actPopup.width - no.fromRight, actPopup.y + actPopup.height - no.fromBottom);
	await settle('action click', 2000);
	await shot('after-action');
	rec('Close actions', await step('call', { ...FDO, member: 'CloseNotification', signature: 'u', values: [act.values?.[0] ?? 0] }));
	rec('Close default', await step('call', { ...FDO, member: 'CloseNotification', signature: 'u', values: [def.values?.[0] ?? 0] }));
	await settle('click cleanup', 1000);

	// do not disturb, critical and gauge
	await step('markSurfaces');
	const before = await notify('Notify before dnd', ['diff-app', 0, '', 'Before DnD', 'closed by DnD', [], {}, 0]);
	await popup('before dnd popup');
	rec('dnd on', await xfset('/do-not-disturb', 'bool', 'true'));
	await settle('dnd on', 1500);
	await step('markSurfaces');
	await notify('Notify normal in dnd', ['diff-app', 0, '', 'Quiet', 'suppressed', [], { urgency: v('y', 1) }, 0]);
	rec('normal in dnd popup', (await popup('normal in dnd', 2000)).length);
	const crit = await notify('Notify critical in dnd', ['diff-app', 0, '', 'Critical', 'shown', [], { urgency: v('y', 2) }, 0]);
	rec('critical in dnd popup', (await popup('critical in dnd', 3000)).length);
	await step('markSurfaces');
	const gauge = await notify('Notify gauge in dnd', ['diff-app', 0, '', 'Volume', '', [], { value: v('i', 40) }, 0]);
	rec('gauge in dnd popup', (await popup('gauge in dnd', 3000)).length);
	rec('gauge ignores off', await xfset('/gauge-ignores-dnd', 'bool', 'false'));
	await pause(500);
	await step('markSurfaces');
	await notify('Notify gauge blocked', ['diff-app', 0, '', 'Volume blocked', '', [], { value: v('i', 60) }, 0]);
	rec('gauge blocked popup', (await popup('gauge blocked', 2000)).length);
	await xfset('/gauge-ignores-dnd', 'bool', 'true');
	rec('dnd off', await xfset('/do-not-disturb', 'bool', 'false'));
	for (const n of [crit, gauge, before]) await step('call', { ...FDO, member: 'CloseNotification', signature: 'u', values: [n.values?.[0] ?? 0] });
	await settle('dnd', 1500);

	// transient, muted, low urgency, desktop-entry, gauge text
	await notify('Notify transient', ['diff-app', 0, '', 'Transient', 'not logged', [], { transient: v('b', true) }, 1000]);
	rec('mute', await step('xfconf', ['-c', 'xfce4-notifyd', '-p', '/applications/muted_applications', '-n', '-t', 'string', '-s', 'muted-app', '--force-array']));
	await pause(500);
	await step('markSurfaces');
	await notify('Notify muted', ['muted-app', 0, '', 'Muted', 'suppressed', [], {}, 0]);
	rec('muted popup', (await popup('muted', 2000)).length);
	await notify('Notify low', ['low-app', 0, '', 'Low', 'urgency 0', [], { urgency: v('y', 0) }, 1000]);
	await notify('Notify desktop-entry', ['Display Name', 0, '', 'Desktop', 'entry hint', [], { 'desktop-entry': v('s', 'org.example.diff') }, 1000]);
	await notify('Notify bad hint type', ['diff-app', 0, '', 'Bad hint', 'urgency as string', [], { urgency: v('s', 'high') }, 1000]);
	await settle('misc', 4000);
	rec('known applications', await step('xfconf', ['-c', 'xfce4-notifyd', '-p', '/applications/known_applications']));

	// settings that change what the daemon does, each seen through its
	// signals, popups and later the history log
	const closedBy = (sigs, named) => Object.fromEntries(Object.entries(named).map(([name, n]) => [name, sigs.filter(x => x.member === 'NotificationClosed' && x.values[0] === n.values?.[0]).map(x => x.values[1])]));
	const closeAll = async list => { for (const n of list) await step('call', { ...FDO, member: 'CloseNotification', signature: 'u', values: [n.values?.[0] ?? 0] }); };
	rec('expire settings', [await xfset('/expire-timeout-enabled', 'bool', 'true'), await xfset('/expire-timeout', 'int', '2'), await xfset('/expire-timeout-allow-override', 'bool', 'false')]);
	await pause(500);
	const expNamed = {
		def: await notify('Notify expire -1, default 2 s', ['diff-app', 0, '', 'Exp default', 'minus one', [], {}, -1]),
		never: await notify('Notify expire 0, no override', ['diff-app', 0, '', 'Exp zero', 'zero', [], {}, 0]),
		long: await notify('Notify expire 20000, no override', ['diff-app', 0, '', 'Exp long', 'long', [], {}, 20000]),
	};
	rec('closed within 5 s, override off', closedBy(await settle('expire override off', 5000), expNamed));
	await closeAll(Object.values(expNamed));
	await settle('expire override off cleanup', 1000);
	rec('override on', await xfset('/expire-timeout-allow-override', 'bool', 'true'));
	await pause(500);
	const ovNamed = {
		def: await notify('Notify expire -1, override on', ['diff-app', 0, '', 'Ov default', 'minus one', [], {}, -1]),
		never: await notify('Notify expire 0, override on', ['diff-app', 0, '', 'Ov zero', 'zero', [], {}, 0]),
		short: await notify('Notify expire 1000, override on', ['diff-app', 0, '', 'Ov short', 'one second', [], {}, 1000]),
	};
	rec('closed within 5 s, override on', closedBy(await settle('expire override on', 5000), ovNamed));
	await closeAll(Object.values(ovNamed));
	rec('expire restore', [await xfset('/expire-timeout-enabled', 'bool', 'false'), await xfset('/expire-timeout', 'int', '10')]);
	await settle('expire restore', 1000);

	// placement
	for (const where of ['bottom-right', 'top-center', 'bottom-left', 'top-left']) {
		await xfset('/notify-location', 'string', where);
		await pause(500);
		await step('markSurfaces');
		const n = await notify('Notify at ' + where, ['diff-app', 0, '', 'Placed ' + where, 'where', [], {}, 0]);
		const shown = await popup('placed ' + where);
		rec('popup region ' + where, shown.length ? await step('region', shown[0]) : null);
		ev('popup geometry ' + where, shown);
		await closeAll([n]);
		await settle('placement ' + where, 1000);
	}

	// display fields and minimum width change what the popup holds
	// no icon, so the height is the text's; measured once the popup has
	// settled (the first frame of a popup can still be growing)
	const sized = async label => {
		await step('markSurfaces');
		const n = await notify('Notify ' + label, ['diff-app', 0, '', 'Sized ' + label, 'A body line that only the full display shows', [], {}, 0]);
		await popup(label);
		await pause(1500);
		const shown = (await step('newSurfaces'))[0] ?? null;
		ev('popup geometry ' + label, shown);
		await closeAll([n]);
		await settle(label, 1000);
		return shown;
	};
	const full = await sized('fields full');
	await xfset('/notification-display-fields', 'string', 'icon-summary');
	await pause(500);
	const iconSummary = await sized('fields icon-summary');
	rec('icon-summary popup is shorter than full', !!(full && iconSummary && iconSummary.height < full.height));
	await xfset('/notification-display-fields', 'string', 'full');
	// /min-width is a uint upstream: an int value is the 150 default
	rec('min width int', [await xfset('/min-width-enabled', 'bool', 'true'), await xfset('/min-width', 'int', '420')]);
	await pause(500);
	const intWide = await sized('min width int 420');
	rec('int min width popup is under 420 wide', !!(intWide && intWide.width < 419));
	rec('min width uint', [await step('xfconf', ['-c', 'xfce4-notifyd', '-p', '/min-width', '-r']), await xfset('/min-width', 'uint', '420')]);
	await pause(500);
	const wide = await sized('min width uint 420');
	rec('uint min width popup is at least 420 wide', !!(wide && wide.width >= 419));
	await xfset('/min-width-enabled', 'bool', 'false');
	await settle('fields restore', 500);

	// application lists: critical denied in DnD, log exclusion, log level
	rec('deny critical', await step('xfconf', ['-c', 'xfce4-notifyd', '-p', '/applications/denied-critical-notifications', '-n', '-t', 'string', '-s', 'denied-app', '--force-array']));
	await xfset('/do-not-disturb', 'bool', 'true');
	await pause(500);
	await step('markSurfaces');
	const denied = await notify('Notify critical denied in dnd', ['denied-app', 0, '', 'Denied critical', 'not shown', [], { urgency: v('y', 2) }, 0]);
	rec('denied critical popup', (await popup('denied critical', 2500)).length);
	await xfset('/do-not-disturb', 'bool', 'false');
	await closeAll([denied]);
	rec('exclude from log', await step('xfconf', ['-c', 'xfce4-notifyd', '-p', '/applications/excluded-from-log', '-n', '-t', 'string', '-s', 'excluded-app', '--force-array']));
	await pause(500);
	await notify('Notify excluded app', ['excluded-app', 0, '', 'Excluded', 'not logged', [], {}, 1000]);
	rec('log level apps only-blocked', await xfset('/log-level-apps', 'string', 'only-blocked'));
	await pause(500);
	await notify('Notify unblocked, only-blocked', ['diff-app', 0, '', 'Unblocked', 'not logged', [], {}, 1000]);
	await notify('Notify muted, only-blocked', ['muted-app', 0, '', 'Muted logged', 'logged', [], {}, 1000]);
	rec('log level apps except-blocked', await xfset('/log-level-apps', 'string', 'except-blocked'));
	await pause(500);
	await notify('Notify muted, except-blocked', ['muted-app', 0, '', 'Muted dropped', 'not logged', [], {}, 1000]);
	await xfset('/log-level-apps', 'string', 'all');
	rec('log level not-fully-shown', await xfset('/log-level', 'string', 'not-fully-shown'));
	await pause(500);
	await notify('Notify shown, not-fully-shown', ['diff-app', 0, '', 'Shown fully', 'not logged', [], {}, 1000]);
	// every 1 s popup above expires before do-not-disturb closes what is
	// open, so the close reason does not depend on how fast a popup maps
	await settle('log levels before dnd', 4000);
	await xfset('/do-not-disturb', 'bool', 'true');
	await pause(500);
	await notify('Notify hidden by dnd, not-fully-shown', ['diff-app', 0, '', 'Hidden by DnD', 'logged', [], {}, 1000]);
	await xfset('/do-not-disturb', 'bool', 'false');
	await xfset('/log-level', 'string', 'always');
	await settle('log levels', 4000);

	// libnotify's notify-send is the same wasm client in both arms; its
	// output and exit status show what the server answered
	const ns = (label, argv, ms = 20000) => step('runFor', [['notify-send', ...argv], ms]).then(r => rec('notify-send ' + label, r));
	await step('markSurfaces');
	const plain = await ns('plain', ['-p', 'NS plain', 'plain body']);
	rec('notify-send plain popup', (await popup('notify-send plain')).length > 0);
	const printed = await ns('print id', ['-p', '-u', 'critical', '-a', 'ns-app', '-i', 'dialog-warning', '-c', 'im.received', 'NS printed', 'printed id']);
	await ns('replace printed', ['-p', '-r', printed.stdout || '0', 'NS replaced', 'replaced body']);
	await ns('transient', ['-e', '-t', '1000', 'NS transient', 'not logged']);
	const gaugeNs = await ns('gauge hint', ['-p', '-h', 'int:value:55', 'NS gauge', '']);
	await ns('desktop-entry hint', ['-h', 'string:desktop-entry:org.example.ns', '-t', '1000', 'NS hint', 'hinted']);
	await ns('bad hint', ['-h', 'int:value:nope', 'NS bad hint', 'x']);
	await ns('bad urgency', ['-u', 'bogus', 'NS bad urgency', 'x']);
	await ns('no summary', []);
	await ns('bad option', ['--no-such-option']);
	await ns('wait expires', ['-w', '-t', '1500', 'NS wait', 'waits for close']);
	await ns('action expires', ['-A', 'yes=Yes', '-t', '1500', 'NS action', 'expires unanswered']);
	await settle('notify-send', 3000);
	// nothing stays open into the settings dialog, whose native-arm evidence
	// clicks toggle do-not-disturb (which would close open popups)
	rec('Close printed', await step('call', { ...FDO, member: 'CloseNotification', signature: 'u', values: [Number(printed.stdout) || 0] }));
	for (const r of [plain, gaugeNs]) await step('call', { ...FDO, member: 'CloseNotification', signature: 'u', values: [Number(r.stdout) || 0] });
	await settle('notify-send cleanup', 1500);

	// history log over D-Bus
	const list = await step('call', { ...LOG, member: 'List', signature: 'sub', values: ['', 100, false] });
	rec('Log List', list);
	const ids = (list.values?.[0] ?? []).map(e => e[0]);
	rec('Log List page 2 after first', await step('call', { ...LOG, member: 'List', signature: 'sub', values: [ids[0] ?? '', 2, false] }));
	rec('Log HasUnread', await step('call', { ...LOG, member: 'HasUnread' }));
	rec('Log GetAppIdCounts', await step('call', { ...LOG, member: 'GetAppIdCounts' }));
	rec('Log MarkRead', await step('call', { ...LOG, member: 'MarkRead', signature: 'as', values: [[ids[0] ?? 'none']] }));
	rec('Log List unread', await step('call', { ...LOG, member: 'List', signature: 'sub', values: ['', 100, true] }));
	rec('Log Get', await step('call', { ...LOG, member: 'Get', signature: 's', values: [ids[1] ?? 'none'] }));
	rec('Log Get bad id', await step('call', { ...LOG, member: 'Get', signature: 's', values: ['no-such-id'] }));
	rec('Log Delete', await step('call', { ...LOG, member: 'Delete', signature: 'as', values: [[ids[1] ?? 'none']] }));
	await settle('log edits', 1000);
	// a List reflects every queued write (reads drain the queue first); then
	// poll the guest file until two reads match, so the async file write has
	// settled and the snapshot is deterministic
	await step('call', { ...LOG, member: 'List', signature: 'sub', values: ['', 1, false] });
	let db = null;
	for (let i = 0, prev = null; i < 20; i++) {
		db = await step('readFile', '/home/user/.cache/xfce4/notifyd/log.sqlite');
		if (db !== null && db === prev) break;
		prev = db;
		await pause(500);
	}
	rec('history db', db === null ? null : sqliteDump(Buffer.from(db, 'base64'), join(out, browser.engine + '-' + shared.dpr + '-' + arm + '-log.sqlite')));
	rec('Log Truncate 2', await step('call', { ...LOG, member: 'Truncate', signature: 'u', values: [2] }));
	rec('Log MarkAllRead', await step('call', { ...LOG, member: 'MarkAllRead' }));
	rec('Log HasUnread after', await step('call', { ...LOG, member: 'HasUnread' }));
	rec('Log Clear', await step('call', { ...LOG, member: 'Clear' }));
	rec('Log List after clear', await step('call', { ...LOG, member: 'List', signature: 'sub', values: ['', 100, false] }));
	await settle('log', 1000);

	// the gated xfconf state, before the dialog (whose only writes are the
	// native arm's evidence clicks)
	rec('xfconf dump', await step('xfconf', ['-c', 'xfce4-notifyd', '-l', '-v']));

	// settings dialog: launch and size are gated; native arm's control clicks
	// are evidence (see settingsDialog)
	await settingsDialog(browser, arm, shared, step, rec, shot);
	await settle('settings', 1500);

	// Quit releases both names; the next Notify activates the daemon again
	// upstream completes the call and then leaves gtk_main; whether the
	// reply leaves the process before it exits is a race in the wasm build
	// (a reply in one Chromium DPR1 run, a client timeout in the next, the
	// names released both times). The gate is that both names go away.
	ev('Quit reply', await step('call', { destination: 'org.xfce.Notifyd', path: '/org/xfce/Notifyd', interface: 'org.xfce.Notifyd', member: 'Quit' }));
	await pause(3000);
	rec('owner after quit', await step('owner', 'org.freedesktop.Notifications'));
	const again = await notify('Notify after quit', ['diff-app', 0, '', 'Again', 'activated', [], {}, 1000]);
	rec('owner after notify', await step('owner', 'org.freedesktop.Notifications'));
	rec('notify after quit ok', !again.error);
	await settle('quit', 3000);
	// the gated signal check: the whole run's D-Bus signal traffic. normalize()
	// maps its log ids with the transcript's shared map, then collapses it to a
	// sorted multiset, so idle-vs-sync interleaving is not a false diff
	rec('signal multiset', signalLog);
	await writeFile(join(out, browser.engine + '-' + shared.dpr + '-' + arm + '-evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
	return transcript;
}

async function settingsDialog(browser, arm, shared, step, rec, shot) {
	const { page } = browser;
	await step('markSurfaces');
	const launched = arm === 'native'
		? await page.eval('document.querySelector("iframe.vo-native-session-frame").contentWindow.vibeosSession.launchNative(["xfce4-notifyd-config"])')
		: await page.eval('document.querySelector("iframe.vo-native-session-frame").contentWindow.vibeosSession.spawn(["xfce4-notifyd-config"]).pid>0');
	rec('config launched', launched);
	let client;
	try { client = await poll('settings window', () => step('configWindow'), r => r && r.width > 100 && r.height > 100, 60000); }
	catch { rec('config window', null); return; }
	rec('config window size', { width: client.width, height: client.height });
	rec('xfconf typed before dialog', await step('xfconfTyped'));
	// The same clicks on both dialogs: the native arm finds each control in
	// its DOM and records where it sits in the client; the wasm dialog is a
	// Broadway canvas of the same size, clicked at those offsets. What the
	// clicks write to xfconf, with each value's type, is the gated result.
	await page.click(client.x + client.width / 2, client.y - 14);
	await pause(1000);
	// Only controls that keep the dialog's layout: do-not-disturb and the
	// log switch change the info bar's lines and move every control under
	// it, so offsets taken from one arm would miss in the other (2026-12-01,
	// Chromium DPR1: the wasm arm's later clicks all landed beside their
	// controls). Their xfconf writes are gated by the xfconf steps above.
	const plan = [
		['General', '#gauge_ignores_dnd'],
		['General', '#do_fadeout'], ['General', '#do_slideout'],
		['Appearance', '#expire_timeout_enabled'], ['Appearance', '#expire_timeout_allow_override'], ['Appearance', '#expire_timeout_sbtn .g-button.up'],
		['Appearance', '#show_text_with_gauge'],
		['Appearance', '#min_width_enabled'], ['Appearance', '#min_width .g-button.up'],
		['Log', '#log_max_size_enabled'],
	];
	if (arm === 'native') {
		shared.dialogClicks = [];
		for (const [tab, selector] of plan) {
			const t = (await step('configPoints', [['t', '#stack_switcher button', tab]])).t;
			if (!t) { shared.dialogClicks.push(null); continue; }
			await page.click(t.x, t.y);
			await pause(800);
			const c = (await step('configPoints', [['c', selector]])).c;
			if (c) { await page.click(c.x, c.y); await pause(800); }
			shared.dialogClicks.push({ tab: [t.x - client.x, t.y - client.y], control: c && [c.x - client.x, c.y - client.y] });
		}
	} else {
		for (const click of shared.dialogClicks ?? []) {
			if (!click) continue;
			await page.click(client.x + click.tab[0], client.y + click.tab[1]);
			await pause(800);
			if (click.control) { await page.click(client.x + click.control[0], client.y + click.control[1]); await pause(800); }
		}
	}
	await pause(1000);
	rec('dialog controls found', (shared.dialogClicks ?? []).map((c, i) => plan[i][1] + ':' + !!c?.control));
	rec('xfconf typed after dialog clicks', await step('xfconfTyped'));
	await shot('settings-after-clicks');
}

// schema and rows with ids and times reduced to order, through python's own
// sqlite3, so the JS writer is checked by an independent reader
function sqliteDump(bytes, file) {
	execFileSync('python3', ['-I', '-c', 'import sys;open(sys.argv[1],"wb").write(sys.stdin.buffer.read())', file], { input: bytes });
	const script = [
		'import sqlite3,sys,json',
		'c=sqlite3.connect("file:"+sys.argv[1]+"?mode=ro",uri=True)',
		'schema=[r[0] for r in c.execute("select sql from sqlite_master where sql is not null order by type,name")]',
		'tables=[r[0] for r in c.execute("select name from sqlite_master where type=\'table\' order by name")]',
		'rows={t:[[str(type(x).__name__) if k in (0,1) else x for k,x in enumerate(r)] for r in c.execute("select * from \\""+t+"\\"")] for t in tables}',
		'print(json.dumps({"schema":schema,"rows":rows,"user_version":c.execute("pragma user_version").fetchone()[0],"integrity":c.execute("pragma integrity_check").fetchone()[0]},default=lambda b:"blob:"+str(len(b))))',
	].join('\n');
	return JSON.parse(execFileSync('python3', ['-I', '-c', script, file], { encoding: 'utf8' }));
}

// replace values that legitimately differ between runs (unique names, log
// ids, timestamps) with stable placeholders, then compare
function normalize(transcript) {
	const logIds = new Map();
	const logId = id => { if (!logIds.has(id)) logIds.set(id, 'log#' + logIds.size); return logIds.get(id); };
	const walk = (x, key) => {
		if (typeof x === 'string' && /^:\d+\.\d+$/.test(x)) return ':unique';
		if (typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x)) return logId(x);
		if (Array.isArray(x)) {
			// a log entry tuple (sxssssssa(ss)ib): id and timestamp vary per run
			if (x.length === 11 && typeof x[0] === 'string' && typeof x[1] === 'string' && /^-?\d+$/.test(x[1])) return [logId(x[0]), 'time', ...x.slice(2).map(y => walk(y))];
			return x.map(y => walk(y));
		}
		if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, k === 't' ? undefined : walk(y, k)]).filter(([, y]) => y !== undefined));
		return x;
	};
	// a{su} replies come from a GHashTable upstream: order carries no meaning
	return transcript.map(({ label, value }) => {
		if (label === 'Log GetAppIdCounts' && Array.isArray(value?.values?.[0])) value = { values: [[...value.values[0]].sort((a, b) => a[0] < b[0] ? -1 : 1)] };
		let walked = walk(value);
		// history rows are keyed by content; order of equal-content rows and the
		// moment an in-flight delete lands are not behavioral, so sort them
		if (label === 'history db' && walked?.rows?.notifications) {
			walked = { ...walked, rows: { ...walked.rows, notifications: [...walked.rows.notifications].sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1) } };
		}
		// the whole-run signal stream compared as a sorted multiset
		if (label === 'signal multiset' && Array.isArray(walked)) {
			const counts = {};
			for (const sig of walked) { const k = sig.member + '(' + JSON.stringify(sig.values) + ')'; counts[k] = (counts[k] ?? 0) + 1; }
			walked = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a < b ? -1 : 1));
		}
		return { label, value: walked };
	});
}

function diff(a, b) {
	const rows = [];
	const n = Math.max(a.length, b.length);
	for (let i = 0; i < n; i++) {
		const x = JSON.stringify(a[i]?.value), y = JSON.stringify(b[i]?.value);
		rows.push({ label: a[i]?.label ?? b[i]?.label, same: x === y && a[i]?.label === b[i]?.label, wasm: a[i]?.value, native: b[i]?.value });
	}
	return rows;
}

const results = [];
try {
	for (const [engine, launch] of [['chromium', chromium], ['firefox', firefox]]) {
		if (engineFilter && engineFilter !== engine) continue;
		for (const dpr of dprFilter ? [dprFilter] : [1, 2]) {
			const shared = { dpr };
			const arms = {};
			// native first: it records the DOM coordinates the wasm arm reuses
			for (const arm of ['native', 'wasm']) {
				const browser = await launch(portBase ? portBase + 1 : await freePort(), dpr, out);
				const transcript = [];
				try { await runArm(browser, arm, shared, transcript); arms[arm] = normalize(transcript); }
				catch (error) {
					arms[arm] = [...normalize(transcript), { label: 'error', value: String(error.stack ?? error) }];
					console.error(engine, dpr, arm, error);
					try { await writeFile(join(out, engine + '-' + dpr + '-' + arm + '-error.png'), await browser.page.screenshot()); } catch {}
				} finally { await browser.close(); }
				await writeFile(join(out, engine + '-' + dpr + '-' + arm + '.json'), JSON.stringify(arms[arm], null, 2) + '\n');
			}
			const rows = diff(arms.wasm, arms.native);
			const failed = rows.filter(r => !r.same);
			results.push({ engine, dpr, steps: rows.length, same: rows.length - failed.length, failed: failed.map(r => r.label) });
			await writeFile(join(out, engine + '-' + dpr + '-diff.json'), JSON.stringify(rows, null, 2) + '\n');
			console.log(engine, dpr, (rows.length - failed.length) + '/' + rows.length, 'same', failed.length ? 'differ: ' + failed.map(r => r.label).join(', ') : '');
		}
	}
} finally {
	server.close();
	await writeFile(join(out, 'summary.json'), JSON.stringify(results, null, 2) + '\n');
}
assert.ok(results.length > 0 && results.every(r => r.failed.length === 0), 'notifyd differential: ' + JSON.stringify(results));
