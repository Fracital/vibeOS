// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2010 Nick Schermer
// Copyright (C) 2021-2023 Graeme Gott
// Copyright (C) 2004 Christian Hammond
// The D-Bus-only paths of xfce4-popup-applicationsmenu.c (xfce4-panel,
// Nick Schermer), xfce4-popup-whiskermenu.cpp (Graeme Gott), and
// libnotify 0.8.9 tools/notify-send.c (Christian Hammond).
// The original GPL/LGPL programs remain available for unported options.
import { DBusClient } from './dbus-js-client.mjs';

const panel = 'org.xfce.Panel';
const notify = 'org.freedesktop.Notifications';
const variant = (signature, value)=>({ signature, value });
const pluginEvent = (client, name, value)=>client.call({
	destination: panel, path: '/org/xfce/Panel', interface: panel,
	member: 'PluginEvent', signature: 'ssv', values: [name, 'popup', value]
});
const notificationCall = (client, member, signature = '', values = [])=>client.call({
	destination: notify, path: '/org/freedesktop/Notifications', interface: notify,
	member, signature, values
});

// GOption-style options; return null on options that still need the original
// program (including help/version, waiting, actions, arbitrary GVariants,
// and extra output fds). Never switch to wasm after sending a D-Bus call.
function options(argv, definitions) {
	const result = {}, rest = [];
	let positional = false;
	for(let i = 1; i < argv.length; i++) {
		const arg = argv[i];
		if(positional || arg === '-' || !arg.startsWith('-')) { rest.push(arg); continue; }
		if(arg === '--') { positional = true; continue; }
		const long = arg.startsWith('--');
		const parts = long ? arg.slice(2).split(/=(.*)/s) : [arg.slice(1,2), arg.slice(2) || undefined];
		const [key, inline] = parts;
		const def = definitions[key];
		if(!def)return null;
		const [name, takesValue, multiple] = def;
		if(!takesValue) {
			if(inline != null)return null;
			result[name] = true;
			continue;
		}
		const value = inline ?? argv[++i];
		if(value == null)return null;
		if(multiple)(result[name] ??= []).push(value);
		else result[name] = value;
	}
	return { ...result, rest };
}
const whiskerOptions = {
	pointer: ['pointer'], p: ['pointer'], center: ['center'], c: ['center'],
	instance: ['instance', true], i: ['instance', true],
};
const notifyOptions = {
	urgency: ['urgency', true], u: ['urgency', true],
	'expire-time': ['timeout', true], t: ['timeout', true],
	'app-name': ['app', true], a: ['app', true],
	icon: ['icon', true], i: ['icon', true], 'app-icon': ['appIcon', true], n: ['appIcon', true],
	category: ['category', true], c: ['category', true],
	transient: ['transient'], e: ['transient'],
	hint: ['hints', true, true], h: ['hints', true, true],
	'print-id': ['printId'], p: ['printId'], 'replace-id': ['id', true], r: ['id', true]
};
const int32 = text=>/^[+-]?\d+$/.test(text) && Number(text) >= -2147483648 && Number(text) <= 2147483647;

// Return a launch plan or null for the wasm fallback. For the applications
// menu the upstream shell script only reads argv[1], even when it is unknown.
export function planHelper(name, argv) {
	if(name === 'xfce4-popup-applicationsmenu') {
		if(['-h','--help','-V','--version'].includes(argv[1]))return null;
		return { kind: 'applications', pointer: ['-p','--pointer'].includes(argv[1]) };
	}
	if(name === 'xfce4-popup-whiskermenu') {
		const o = options(argv, whiskerOptions);
		if(!o || (o.instance != null && !int32(o.instance)))return null;
		return { kind: 'whisker', ...o };
	}
	if(name !== 'notify-send')return null;
	const o = options(argv, notifyOptions);
	if(!o || (o.timeout != null && !int32(o.timeout)) || (o.id != null && !int32(o.id)))return null;
	// GVariant text, arbitrary invalid hint conversions and GLib option
	// diagnostics must still go to notify-send until ported.
	const hints = [];
	for(const h of o.hints ?? []) {
		const match = /^([^:]+):([^:]+):([\s\S]*)$/.exec(h);
		if(!match)return null;
		const [, rawType, key, value] = match;
		switch(rawType.toLowerCase()) {
		case 'string': hints.push([key, variant('s', value)]); break;
		case 'int':
			if(!/^\d+$/.test(value) || !int32(value))return null;
			hints.push([key, variant('i', Number(value))]); break;
		case 'double':
			if(!/^\d/.test(value) || !Number.isFinite(Number(value)))return null;
			hints.push([key, variant('d', Number(value))]); break;
		case 'byte':
			if(!/^(?:0x[0-9a-f]+|\d+)$/i.test(value) || Number(value) > 255)return null;
			hints.push([key, variant('y', Number(value))]); break;
		case 'boolean':
			hints.push([key, variant('b', /^true$/i.test(value) || (/^\d+$/.test(value) && Number(value) !== 0))]); break;
		default: return null;
		}
	}
	// The upstream body is passed through g_strcompress; leave escapes to it
	// until its exact octal and invalid-UTF-8 behavior is available here.
	if(o.rest[1]?.includes('\\'))return null;
	const urgency = ['low','normal','critical'].indexOf((o.urgency ?? 'normal').toLowerCase());
	if(urgency < 0)return null;
	return { kind: 'notify', ...o, urgency, hints };
}

export async function runHelper(plan, { router, pid, write, run, signal }) {
	if(plan.kind === 'notify') {
		if(!plan.rest.length) { write(2, 'No summary specified.'); return 1; }
		if(plan.rest.length > 2) { write(2, 'Invalid number of options.'); return 1; }
	}
	let client;
	const cancel = ()=>client?.close();
	signal?.addEventListener('abort', cancel, { once: true });
	try {
		client = await DBusClient.connect(router);
		if(signal?.aborted)return 1;
		if(plan.kind === 'applications') {
			try {
				const [succeed] = await pluginEvent(client, 'applicationsmenu', variant('b', plan.pointer));
				if(succeed)return 0;
			} catch(error) { write(2, 'xfce4-panel: Failed to send D-Bus message: ' + error.message); }
			return signal?.aborted ? 1 : run(['xfdesktop', '--menu']);
		}
		if(plan.kind === 'whisker') {
			const instance = Number(plan.instance ?? 0);
			await pluginEvent(client, instance ? 'whiskermenu-' + instance : 'whiskermenu',
				variant('i', Number(!!plan.pointer) + 2 * Number(!!plan.center)));
			return 0;
		}
		// libnotify's Notify (susssasa{sv}i), with the server's spec version
		// deciding whether the icon is in app_icon, image_path or image-path.
		const info = await notificationCall(client, 'GetServerInformation');
		const [major, minor] = String(info[3] ?? '1.0').split('.').map(Number);
		const spec11 = major > 1 || (major === 1 && minor >= 1);
		const spec12 = major > 1 || (major === 1 && minor >= 2);
		const hints = new Map([['urgency', variant('y', plan.urgency)]]);
		if(plan.category != null)hints.set('category', variant('s', plan.category));
		if(plan.transient)hints.set('transient', variant('b', true));
		if(plan.icon && spec11)hints.set(spec12 ? 'image-path' : 'image_path', variant('s', plan.icon));
		for(const [key, value] of plan.hints)hints.set(key, value);
		if(!hints.has('sender-pid'))hints.set('sender-pid', variant('x', BigInt(pid)));
		const [id] = await notificationCall(client, 'Notify', 'susssasa{sv}i', [
			plan.app ?? 'notify-send', Number(plan.id ?? 0) >>> 0,
			plan.appIcon ?? (!spec11 ? plan.icon ?? '' : ''),
			plan.rest[0], plan.rest[1] ?? '', [], [...hints],
			Number(plan.timeout ?? -1)
		]);
		if(plan.printId)write(1, String(id));
		return 0;
	} catch(error) {
		if(signal?.aborted)return 1;
		write(2, (plan.kind === 'notify' ? 'Failed to show notification: ' : 'xfce4-whiskermenu-plugin: ') + error.message);
		if(plan.kind === 'notify' && plan.printId)write(1, String(Number(plan.id ?? 0)));
		return 1;
	} finally {
		signal?.removeEventListener('abort', cancel);
		client?.close();
	}
}
