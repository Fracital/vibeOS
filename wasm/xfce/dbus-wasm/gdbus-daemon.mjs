// Copyright (C) 2012 Red Hat, Inc.
// SPDX-License-Identifier: LGPL-2.1-or-later
// Upstream author: Alexander Larsson <alexl@redhat.com>
// Port of GLib 2.86.0 gio/gdbusdaemon.c, including the vibeOS wasm fixes.
// Original SHA256: 60a1595054c6c672dc25e3d88b1bd9d2a6c1194e9dc4b4ee97b0d47855dc4490
import { BUS, BUS_PATH, TYPE, header, makeMessage, parseMessage, readBody, messageArg, rewriteHeaders, ByteStream } from './dbus-wire.mjs';

const { method_call, method_return, error, signal } = TYPE;
const ALLOW_REPLACEMENT = 1, REPLACE_EXISTING = 2, DO_NOT_QUEUE = 4;
const encoder = new TextEncoder();
const validName = name => name.length <= 255 && (name.startsWith(':')
	? /^:[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(name)
	: /^[A-Za-z_-][A-Za-z0-9_-]*(?:\.[A-Za-z_-][A-Za-z0-9_-]*)+$/.test(name));

// GLib 2.86 GHashTable iteration for the daemon's g_str_hash tables.
// Map supplies lookup; bucket placement tracks the order visible in
// ListNames and in g_hash_table_get_values (reverse bucket order).
const hashPrimes = [7, 13, 31, 61, 127, 251, 509, 1021, 2039, 4093, 8191, 16381, 32749, 65521];
const tombstone = Symbol('tombstone');
function stringHash(key) {
	let h = 5381;
	for (const c of key) h = (Math.imul(h, 33) + c.charCodeAt(0)) >>> 0;
	return Math.max(2, h);
}
class NameTable {
	constructor() {
		this.map = new Map();
		this.buckets = Array(8).fill(null);
		this.shift = 0;
		this.occupied = 0;
	}
	get size() { return this.map.size; }
	get(key) { return this.map.get(key); }
	has(key) { return this.map.has(key); }
	index(key) { return (Math.imul(stringHash(key), 11) >>> 0) % hashPrimes[this.shift]; }
	find(key) {
		let i = this.index(key), step = 0, first = -1;
		while (this.buckets[i] !== null) {
			if (this.buckets[i] === key) return i;
			if (this.buckets[i] === tombstone && first < 0) first = i;
			i = (i + ++step) & (this.buckets.length - 1);
		}
		return first < 0 ? i : first;
	}
	set(key, value) {
		if (!this.map.has(key)) {
			const i = this.find(key);
			if (this.buckets[i] === null) this.occupied++;
			this.buckets[i] = key;
			this.map.set(key, value);
			this.maybeResize();
		} else this.map.set(key, value);
		return this;
	}
	delete(key) {
		if (!this.map.delete(key)) return false;
		this.buckets[this.find(key)] = tombstone;
		this.maybeResize();
		return true;
	}
	maybeResize() {
		const oldSize = this.buckets.length;
		if (!(oldSize > this.size * 4 && oldSize > 8) &&
			oldSize > this.occupied + Math.floor(this.occupied / 16)) return;
		this.shift = Math.max(0, Math.floor(Math.log2(Math.max(1, Math.floor(this.size * 1.333)))) - 2);
		const size = 8 << this.shift;
		if (size > oldSize) {
			this.buckets.length = size;
			this.buckets.fill(null, oldSize);
		}
		const moved = new Uint8Array(Math.max(size, oldSize));
		for (let i = 0; i < oldSize; i++) {
			const entry = this.buckets[i];
			if (entry === null || entry === tombstone) { this.buckets[i] = null; continue; }
			if (moved[i]) continue;
			let key = entry;
			this.buckets[i] = null;
			while (key !== null && key !== tombstone) {
				let k = this.index(key), step = 0;
				while (moved[k]) k = (k + ++step) & (size - 1);
				moved[k] = 1;
				[key, this.buckets[k]] = [this.buckets[k], key];
			}
		}
		this.buckets.length = size;
		this.occupied = this.size;
	}
	keys() { return this.buckets.filter(key => key !== null && key !== tombstone); }
	values() { return this.keys().map(key => this.map.get(key)); }
}

// name_owner_new, name_new, name_ref, name_unref, name_ensure, name_lookup:
// JS references replace the C reference count. Remove empty names explicitly.
function nameOwnerNew(client, flags) { return { client, flags }; }

// is_key, parse_key
function parseKey(key) {
	if (['type', 'sender', 'interface', 'member', 'path', 'path_namespace', 'destination', 'arg0namespace', 'eavesdrop'].includes(key)) return { key };
	const m = /^arg([0-9]+)(path)?$/.exec(key);
	if (!m) throw Error('Invalid match key');
	return { key: m[2] ? 'argNpath' : 'argN', arg: Number(m[1]) & 65535 };
}

// parse_value: only a quote outside single quotes can be escaped.
function parseValue(str, p) {
	let value = '', quote = '';
	for (; p < str.length; p++) {
		const c = str[p];
		if (!quote) {
			if (c === "'" || c === '\\') quote = c;
			else if (c === ',') return [value, p + 1];
			else value += c;
		} else if (quote === '\\') {
			if (c !== "'") value += '\\';
			value += c;
			quote = '';
		} else if (c === "'") quote = '';
		else value += c;
	}
	if (quote === '\\') value += '\\';
	else if (quote) throw Error('Unclosed match quote');
	return [value, p];
}

// match_new, match_free
export function matchNew(str) {
	let p = 0, eavesdrop = false, type = 0;
	const elements = [];
	while (p < str.length) {
		while (/[\t\n\v\f\r ]/.test(str[p] ?? '')) p++;
		const start = p;
		while (p < str.length && str[p] !== '=' && !/[\t\n\v\f\r ]/.test(str[p])) p++;
		const key = str.slice(start, p);
		while (/[\t\n\v\f\r ]/.test(str[p] ?? '')) p++;
		if (!key && p === str.length) break;
		if (!key || str[p++] !== '=') throw Error('Invalid match rule');
		const element = parseKey(key);
		[element.value, p] = parseValue(str, p);
		if (element.key === 'eavesdrop') {
			if (!['true', 'false'].includes(element.value)) throw Error('Invalid eavesdrop value');
			eavesdrop = element.value === 'true';
		} else if (element.key === 'type') {
			type = TYPE[element.value];
			if (!Number.isInteger(type)) throw Error('Invalid message type');
		} else elements.push(element);
	}
	return { eavesdrop, type, elements };
}

// match_equal: GLib compares element order, not a sorted set.
function matchEqual(a, b) {
	return a.eavesdrop === b.eavesdrop && a.type === b.type && a.elements.length === b.elements.length &&
		a.elements.every((e, i) => e.key === b.elements[i].key && e.arg === b.elements[i].arg && e.value === b.elements[i].value);
}

// message_get_argN and match_matches
export function matchMatches(daemon, match, message, hasDestination) {
	if (hasDestination && !match.eavesdrop || match.type && message.type !== match.type) return false;
	for (const e of match.elements) {
		let value, check = 'string';
		switch (e.key) {
			case 'sender': value = header(message, 'sender') ?? BUS; check = 'name'; break;
			case 'destination': value = header(message, 'destination'); check = 'name'; break;
			case 'interface': case 'member': case 'path': value = header(message, e.key); break;
			case 'path_namespace': value = header(message, 'path'); check = 'pathPrefix'; break;
			case 'arg0namespace': value = messageArg(message, 0, false); check = 'namespace'; break;
			case 'argN': value = messageArg(message, e.arg, false); break;
			case 'argNpath': value = messageArg(message, e.arg, true); check = 'related'; break;
		}
		if (value == null) return false;
		const wanted = e.value;
		switch (check) {
			case 'string': if (wanted !== value) return false; break;
			case 'name': if ((daemon.names.get(wanted)?.owner?.client.id ?? wanted) !== value) return false; break;
			case 'pathPrefix': if (wanted.length !== 1 && value !== wanted && !value.startsWith(wanted + '/')) return false; break;
			case 'related': if (value !== wanted && !(value.endsWith('/') && wanted.startsWith(value)) && !(wanted.endsWith('/') && value.startsWith(wanted))) return false; break;
			case 'namespace': if (value !== wanted && !value.startsWith(wanted + '.')) return false; break;
		}
	}
	return true;
}

// gdbus-daemon-generated skeleton signatures, plus GDBusConnection builtins.
const methods = {
	Hello: ['', 's'], RequestName: ['su', 'u'], ReleaseName: ['s', 'u'],
	ListQueuedOwners: ['s', 'as'], ListNames: ['', 'as'], ListActivatableNames: ['', 'as'],
	NameHasOwner: ['s', 'b'], GetNameOwner: ['s', 's'], AddMatch: ['s', ''], RemoveMatch: ['s', ''],
	GetConnectionUnixUser: ['s', 'u'], GetConnectionUnixProcessID: ['s', 'u'],
	GetConnectionSELinuxSecurityContext: ['s', 'ay'], GetId: ['', 's'], StartServiceByName: ['su', 'u'],
	ReloadConfig: ['', ''], UpdateActivationEnvironment: ['a{ss}', ''],
};
// Introspection from the patched GLib 2.86.0 skeleton.
const introspection = `<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN"
                      "http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">
<!-- GDBus 2.86.0 -->
<node>
  <interface name="org.freedesktop.DBus.Properties">
    <method name="Get">
      <arg type="s" name="interface_name" direction="in"/>
      <arg type="s" name="property_name" direction="in"/>
      <arg type="v" name="value" direction="out"/>
    </method>
    <method name="GetAll">
      <arg type="s" name="interface_name" direction="in"/>
      <arg type="a{sv}" name="properties" direction="out"/>
    </method>
    <method name="Set">
      <arg type="s" name="interface_name" direction="in"/>
      <arg type="s" name="property_name" direction="in"/>
      <arg type="v" name="value" direction="in"/>
    </method>
    <signal name="PropertiesChanged">
      <arg type="s" name="interface_name"/>
      <arg type="a{sv}" name="changed_properties"/>
      <arg type="as" name="invalidated_properties"/>
    </signal>
  </interface>
  <interface name="org.freedesktop.DBus.Introspectable">
    <method name="Introspect">
      <arg type="s" name="xml_data" direction="out"/>
    </method>
  </interface>
  <interface name="org.freedesktop.DBus.Peer">
    <method name="Ping"/>
    <method name="GetMachineId">
      <arg type="s" name="machine_uuid" direction="out"/>
    </method>
  </interface>
  <interface name="org.freedesktop.DBus">
    <method name="Hello">
      <arg type="s" name="assigned_name" direction="out"/>
    </method>
    <method name="RequestName">
      <arg type="s" name="name" direction="in"/>
      <arg type="u" name="flags" direction="in"/>
      <arg type="u" name="value" direction="out"/>
    </method>
    <method name="ReleaseName">
      <arg type="s" name="name" direction="in"/>
      <arg type="u" name="value" direction="out"/>
    </method>
    <method name="StartServiceByName">
      <arg type="s" name="name" direction="in"/>
      <arg type="u" name="flags" direction="in"/>
      <arg type="u" name="value" direction="out"/>
    </method>
    <method name="NameHasOwner">
      <arg type="s" name="name" direction="in"/>
      <arg type="b" name="has_owner" direction="out"/>
    </method>
    <method name="ListNames">
      <arg type="as" name="names" direction="out"/>
    </method>
    <method name="ListActivatableNames">
      <arg type="as" name="activatable_names" direction="out"/>
    </method>
    <method name="AddMatch">
      <arg type="s" name="rule" direction="in"/>
    </method>
    <method name="RemoveMatch">
      <arg type="s" name="rule" direction="in"/>
    </method>
    <method name="GetNameOwner">
      <arg type="s" name="name" direction="in"/>
      <arg type="s" name="unique_name" direction="out"/>
    </method>
    <method name="ListQueuedOwners">
      <arg type="s" name="name" direction="in"/>
      <arg type="as" name="queued_owners" direction="out"/>
    </method>
    <method name="GetConnectionUnixUser">
      <arg type="s" name="name" direction="in"/>
      <arg type="u" name="uid" direction="out"/>
    </method>
    <method name="GetConnectionUnixProcessID">
      <arg type="s" name="name" direction="in"/>
      <arg type="u" name="pid" direction="out"/>
    </method>
    <method name="GetConnectionSELinuxSecurityContext">
      <arg type="s" name="name" direction="in"/>
      <arg type="ay" name="security_context" direction="out"/>
    </method>
    <method name="UpdateActivationEnvironment">
      <arg type="a{ss}" name="environment" direction="in"/>
    </method>
    <method name="ReloadConfig"/>
    <method name="GetId">
      <arg type="s" name="unique_id" direction="out"/>
    </method>
    <signal name="NameOwnerChanged">
      <arg type="s" name="name"/>
      <arg type="s" name="old_owner"/>
      <arg type="s" name="new_owner"/>
    </signal>
    <signal name="NameLost">
      <arg type="s" name="name"/>
    </signal>
    <signal name="NameAcquired">
      <arg type="s" name="name"/>
    </signal>
  </interface>
</node>
`;

export class GDBusDaemon {
	// g_dbus_daemon_init: one GUID per daemon; JS worker serializes state.
	constructor({ guid, onError = console.warn, services = [], onActivate = null, activationTimeout = 25000, dropOnNativeOwner = [], onIdleTimeout = null, policy = null, fdBroker = null } = {}) {
		// g_dbus_generate_guid: three random uint32 values and epoch seconds.
		this.guid = guid ?? Array.from(crypto.getRandomValues(new Uint32Array(3)), n => n.toString(16).padStart(8, '0')).join('') + (Math.floor(Date.now() / 1000) >>> 0).toString(16).padStart(8, '0');
		this.onError = onError;
		this.policy = policy;
		this.fdBroker = fdBroker;
		this.onIdleTimeout = onIdleTimeout;
		this.idleTimer = null;
		this.closed = false;
		this.clients = new NameTable();
		this.names = new NameTable();
		this.peers = new Set();
		this.services = new Map(services);
		this.dropOnNativeOwner = new Set(dropOnNativeOwner);
		this.retiredServices = new Set();
		this.onActivate = onActivate;
		this.activationTimeout = activationTimeout;
		this.activations = new Map();
		this.nextActivationId = 1;
		this.major = 1;
		this.minor = 0;
	}
	// broadcast_message: compute all matches before transferring any buffer.
	broadcastMessage(message, hasDestination, preserveSerial, notTo) {
		const recipients = this.clients.values().reverse().filter(client => client !== notTo &&
			(!this.policy || this.policy.broadcast(message, client, hasDestination)) &&
			client.matches.some(match => matchMatches(this, match, message, hasDestination)));
		for (const client of recipients) {
			const copy = parseMessage(message.buffer.slice(0));
			if (!preserveSerial) {
				copy.serial = this.nextSerial(client);
				new DataView(copy.buffer).setUint32(8, copy.serial, copy.little);
			}
			this.send(client, copy);
		}
	}
	// send_name_owner_changed: outgoing filter supplies sender and destination.
	sendNameOwnerChanged(name, oldOwner, newOwner) {
		const message = parseMessage(makeMessage({ type: signal, flags: 1, serial: 1,
			fields: { path: BUS_PATH, interface: BUS, member: 'NameOwnerChanged' },
			signature: 'sss', values: [name, oldOwner ?? '', newOwner ?? ''] }));
		this.broadcastMessage(message, false, false, null);
	}
	// name_unqueue_owner
	nameUnqueueOwner(name, client) {
		const index = name.queue.findIndex(owner => owner.client === client);
		if (index < 0) return false;
		name.queue.splice(index, 1);
		return true;
	}
	// name_replace_owner
	nameReplaceOwner(name, owner) {
		const old = name.owner;
		if (old) {
			this.nameSignal(old.client, 'NameLost', name.name);
			if (!(old.flags & DO_NOT_QUEUE)) name.queue.unshift(old);
		}
		name.owner = owner;
		if (owner) {
			this.nameUnqueueOwner(name, owner.client);
			this.nameSignal(owner.client, 'NameAcquired', name.name);
		}
		this.sendNameOwnerChanged(name.name, old?.client.id, owner?.client.id);
		if (owner) {
			if (owner.client.nativePort && this.dropOnNativeOwner.has(name.name)) {
				this.services.delete(name.name);
				this.retiredServices.add(name.name);
			}
			this.activationOwned(name.name);
		}
		if (!name.owner && !name.queue.length) this.names.delete(name.name);
	}
	// name_release_owner
	nameReleaseOwner(name) {
		const next = name.queue.shift() ?? null;
		name.owner.flags |= DO_NOT_QUEUE;
		this.nameReplaceOwner(name, next);
	}
	// name_queue_owner
	nameQueueOwner(name, owner) {
		const other = name.queue.find(o => o.client === owner.client);
		if (other) other.flags = owner.flags;
		else name.queue.push(owner);
	}
	// client_new
	clientNew(client) {
		clearTimeout(this.idleTimer);
		this.idleTimer = null;
		client.id = ':' + this.major + '.' + this.minor;
		if (this.minor === 0xffffffff) { this.minor = 0; this.major++; }
		else this.minor++;
		this.clients.set(client.id, client);
		this.sendNameOwnerChanged(client.id, null, client.id);
	}
	// client_free, connection_closed
	clientFree(client) {
		this.fdBroker?.disconnect(client);
		this.peers.delete(client);
		if (!client.id) return;
		this.clients.delete(client.id);
		for (const name of this.names.values().reverse()) {
			if (name.owner?.client === client) this.nameReleaseOwner(name);
			this.nameUnqueueOwner(name, client);
		}
		this.sendNameOwnerChanged(client.id, client.id, null);
		// connection_closed / idle_timeout_cb: the desktop wrapper does not
		// exit when the 3000 ms idle-timeout signal is emitted.
		if (!this.closed && this.clients.size === 0) {
			this.idleTimer = setTimeout(() => {
				this.idleTimer = null;
				this.onIdleTimeout?.();
			}, 3000);
			this.idleTimer.unref?.();
		}
	}
	// handle_add_match
	handleAddMatch(client, message, rule) {
		try {
			const match = matchNew(rule);
			if (this.policy && !this.policy.match(client, match)) return this.returnError(client, message, 'AccessDenied', 'Match rule denied by system bus policy');
			client.matches.unshift(match);
		}
		catch { return this.returnError(client, message, 'MatchRuleInvalid', 'Invalid rule: ' + rule); }
		this.reply(client, message);
	}
	// handle_get_connection_selinux_security_context, handle_get_connection_unix_process_id,
	// handle_get_connection_unix_user, handle_get_id
	handleGetNameOwner(client, message, name) {
		const owner = name === BUS ? BUS : this.clients.get(name)?.id ?? this.names.get(name)?.owner?.client.id;
		if (!owner) return this.returnError(client, message, 'NameHasNoOwner', "Could not get owner of name '" + name + "': no such name");
		this.reply(client, message, 's', [owner]);
	}
	// handle_hello
	handleHello(client, message) {
		client.hello = true;
		this.reply(client, message, 's', [client.id]);
		this.nameSignal(client, 'NameAcquired', client.id);
	}
	// handle_list_activatable_names, handle_list_names, handle_list_queued_owners,
	// handle_name_has_owner: use the patched wasm behavior, including BUS omission.
	// handle_release_name
	handleReleaseName(client, message, value) {
		if (!validName(value)) return this.returnError(client, message, 'InvalidArgs', 'Given bus name "' + value + '" is not valid');
		if (value.startsWith(':')) return this.returnError(client, message, 'InvalidArgs', 'Cannot release a service starting with \':\' such as "' + value + '"');
		if (value === BUS) return this.returnError(client, message, 'InvalidArgs', 'Cannot release a service named ' + BUS + ', because that is owned by the bus');
		const name = this.names.get(value);
		let result;
		if (!name) result = 2;
		else if (name.owner?.client === client) { this.nameReleaseOwner(name); result = 1; }
		else if (this.nameUnqueueOwner(name, client)) result = 1;
		else result = 3;
		this.reply(client, message, 'u', [result]);
	}
	// handle_reload_config, handle_update_activation_environment
	// handle_remove_match
	handleRemoveMatch(client, message, rule) {
		let match;
		try { match = matchNew(rule); }
		catch { return this.returnError(client, message, 'MatchRuleInvalid', 'Invalid rule: ' + rule); }
		const index = client.matches.findIndex(other => matchEqual(match, other));
		if (index < 0) return this.returnError(client, message, 'MatchRuleNotFound', "The given match rule wasn't found and can't be removed");
		client.matches.splice(index, 1);
		this.reply(client, message);
	}
	// handle_request_name
	handleRequestName(client, message, value, flags) {
		if (!validName(value)) return this.returnError(client, message, 'InvalidArgs', 'Requested bus name "' + value + '" is not valid');
		if (value.startsWith(':')) return this.returnError(client, message, 'InvalidArgs', 'Cannot acquire a service starting with \':\' such as "' + value + '"');
		if (value === BUS) return this.returnError(client, message, 'InvalidArgs', 'Cannot acquire a service named ' + BUS + ', because that is reserved');
		if (this.policy && !this.policy.own(client, value)) return this.returnError(client, message, 'AccessDenied', 'Name ownership denied by system bus policy');
		let name = this.names.get(value);
		if (!name) {
			name = { name: value, owner: null, queue: [] };
			this.names.set(value, name);
		}
		let result;
		if (!name.owner) { this.nameReplaceOwner(name, nameOwnerNew(client, flags)); result = 1; }
		else if (name.owner.client === client) { name.owner.flags = flags; result = 4; }
		else if (!(flags & REPLACE_EXISTING) || !(name.owner.flags & ALLOW_REPLACEMENT)) {
			if (flags & DO_NOT_QUEUE) { this.nameUnqueueOwner(name, client); result = 3; }
			else { this.nameQueueOwner(name, nameOwnerNew(client, flags)); result = 2; }
		} else { this.nameReplaceOwner(name, nameOwnerNew(client, flags)); result = 1; }
		this.reply(client, message, 'u', [result]);
	}
	// handle_start_service_by_name
	handleStartServiceByName(client, message, name) {
		if (this.names.has(name)) this.reply(client, message, 'u', [2]);
		else if (!this.activate(name, client, message, true))
			this.returnError(client, message, 'ServiceUnknown', 'No support for activation for name: ' + name);
	}
	// dbus-daemon activation extension; disabled for pure GDBusDaemon parity
	// when no service files or process launcher are supplied.
	setServices(services) {
		this.services = new Map([...services].filter(([name]) => !this.retiredServices.has(name)));
	}
	activate(name, client, message, explicit) {
		const argv = this.services.get(name);
		if (!argv || !this.onActivate) return false;
		let pending = this.activations.get(name);
		if (pending) {
			pending.requests.push({ client, message, explicit });
			return true;
		}
		const id = this.nextActivationId++;
		pending = { id, requests: [{ client, message, explicit }], timer: null };
		this.activations.set(name, pending);
		pending.timer = setTimeout(() => this.activationFailed(name, id, 'Timed out activating ' + name), this.activationTimeout);
		try { this.onActivate({ name, id, argv }); }
		catch (error) { this.activationFailed(name, id, String(error)); }
		return true;
	}
	activationOwned(name) {
		const pending = this.activations.get(name);
		if (!pending) return;
		clearTimeout(pending.timer);
		this.activations.delete(name);
		for (const { client, message, explicit } of pending.requests) {
			if (client.closed) continue;
			if (explicit) this.reply(client, message, 'u', [1]);
			else this.routeMessage(client, message);
		}
	}
	activationFailed(name, id, reason) {
		const pending = this.activations.get(name);
		if (!pending || pending.id !== id) return;
		clearTimeout(pending.timer);
		this.activations.delete(name);
		for (const { client, message } of pending.requests) {
			this.fdBroker?.drop(client, message.serial);
			if (!client.closed) this.returnError(client, message, 'ServiceUnknown', reason);
		}
	}

	// return_error
	returnError(client, message, name, text) {
		this.reply(client, message, 's', [text], 'org.freedesktop.DBus.Error.' + name);
	}
	// route_message: match first, then transfer the unique destination last.
	routeMessage(client, message) {
		const dest = header(message, 'destination');
		let target = null;
		if (dest != null && dest !== BUS) {
			target = this.clients.get(dest) ?? this.names.get(dest)?.owner?.client;
			if (!target && message.type === method_call) {
				if (!(message.flags & 2) && this.activate(dest, client, message, false)) return;
				this.fdBroker?.drop(client, message.serial);
				this.returnError(client, message, 'ServiceUnknown', 'The name ' + dest + ' is unknown');
			}
		}
		if (header(message, 'fds')) {
			if (target && this.fdBroker?.deliver(client, target, message)) this.send(target, message);
			else {
				this.fdBroker?.drop(client, message.serial);
				if (target) this.returnError(client, message, 'AccessDenied', 'UNIX file descriptor recipient is not authorized');
			}
			return;
		}
		this.broadcastMessage(message, !!target, true, target);
		if (target) {
			if (message.type === method_return || message.type === error)
				this.fdBroker?.returned(client, target, header(message, 'reply'));
			this.send(target, message);
		}
		else if (dest === BUS && message.type === method_call) this.dispatch(client, message);
	}
	// filter_function (incoming): always overwrite a client-supplied sender.
	filterFunction(client, message, grants = []) {
		const rewritten = rewriteHeaders(message, { sender: client.id });
		message = parseMessage(rewritten);
		if (this.policy && !this.policy.send(client, message, this)) {
			this.fdBroker?.rejectGrants(client, grants);
			if (message.type === method_call) this.returnError(client, message, 'AccessDenied', 'Message denied by system bus policy');
			return;
		}
		const count = header(message, 'fds') ?? 0;
		if (count || grants.length) {
			if (!client.fdNegotiated || !this.fdBroker?.receive(client, message, grants)) {
				this.fdBroker?.rejectGrants(client, grants);
				if (message.type === method_call) this.returnError(client, message, 'InvalidArgs', 'Invalid or unnegotiated UNIX file descriptor list');
				return;
			}
		}
		this.routeMessage(client, message);
	}
	// filter_function (outgoing): supply implicit sender and destination.
	send(client, message) {
		if (client.closed) return;
		const updates = {};
		if (header(message, 'sender') == null) updates.sender = BUS;
		if (header(message, 'destination') == null) updates.destination = client.id;
		const buffer = Object.keys(updates).length ? rewriteHeaders(message, updates) : message.buffer;
		client.port.postMessage(buffer, [buffer]);
	}
	nextSerial(client) {
		client.serial = (client.serial + 1) >>> 0 || 1;
		return client.serial;
	}
	reply(client, message, signature = '', values = [], errorName, emptySignature = true) {
		if (message.flags & 1) return;
		const buffer = makeMessage({ type: errorName ? error : method_return, flags: 1,
			serial: this.nextSerial(client), fields: { sender: BUS, destination: client.id, reply: message.serial, error: errorName }, signature, values, little: message.little, emptySignature });
		client.port.postMessage(buffer, [buffer]);
	}
	nameSignal(client, member, name) {
		if (client.closed) return;
		const buffer = makeMessage({ type: signal, flags: 1, serial: this.nextSerial(client),
			fields: { sender: BUS, destination: client.id, path: BUS_PATH, interface: BUS, member }, signature: 's', values: [name] });
		client.port.postMessage(buffer, [buffer]);
	}
	// GDBusInterfaceSkeleton dispatch and standard GDBusConnection interfaces.
	dispatch(client, message) {
		const member = header(message, 'member'), iface = header(message, 'interface'), path = header(message, 'path');
		const sig = header(message, 'signature') ?? '';
		if (iface === BUS + '.Peer' && !sig) {
			if (member === 'Ping') return this.reply(client, message, '', [], undefined, false);
			if (member === 'GetMachineId') return this.returnError(client, message, 'Failed', 'Unable to load machine-id');
		}
		if (iface === BUS + '.Introspectable' && member === 'Introspect' && !sig && path === BUS_PATH) return this.reply(client, message, 's', [introspection]);
		if (iface === BUS + '.Properties' && path === BUS_PATH) {
			if (member === 'GetAll' && sig === 's' && readBody(message)[0] === BUS) return this.reply(client, message, 'a{sv}', [[]]);
		}
		const method = iface === BUS && path === BUS_PATH && Object.hasOwn(methods, member) ? methods[member] : null;
		if (!method) {
			if (path !== BUS_PATH || !iface) return this.returnError(client, message, 'UnknownMethod', 'Object does not exist at path \u201c' + path + '\u201d');
			if (iface === BUS) return this.returnError(client, message, 'UnknownMethod', 'No such method \u201c' + member + '\u201d');
			return this.returnError(client, message, 'UnknownMethod', 'No such interface \u201c' + iface + '\u201d on object at path ' + path);
		}
		if (sig !== method[0]) return this.returnError(client, message, 'InvalidArgs', 'Type of message, \u201c(' + sig + ')\u201d, does not match expected type \u201c(' + method[0] + ')\u201d');
		const [name, flags] = readBody(message);
		switch (member) {
			case 'AddMatch': return this.handleAddMatch(client, message, name);
			case 'GetConnectionSELinuxSecurityContext': return this.returnError(client, message, 'SELinuxSecurityContextUnknown', 'selinux context not supported');
			case 'GetConnectionUnixProcessID': return this.returnError(client, message, 'UnixProcessIdUnknown', 'connection pid not supported');
			case 'GetConnectionUnixUser': return this.returnError(client, message, 'UnixProcessIdUnknown', 'connection user not supported');
			case 'GetId': return this.reply(client, message, 's', [this.guid]);
			case 'GetNameOwner': return this.handleGetNameOwner(client, message, name);
			case 'Hello': return this.handleHello(client, message);
			case 'ListActivatableNames': return this.reply(client, message, 'as', [[...this.services.keys()]]);
			case 'ListNames': return this.reply(client, message, 'as', [[...this.clients.keys(), ...this.names.keys()]]);
			case 'ListQueuedOwners': {
				const n = this.names.get(name);
				return this.reply(client, message, 'as', [n?.owner ? [n.owner, ...n.queue].map(o => o.client.id) : []]);
			}
			case 'NameHasOwner': return this.reply(client, message, 'b', [this.names.has(name) || this.clients.has(name)]);
			case 'ReleaseName': return this.handleReleaseName(client, message, name);
			case 'ReloadConfig': return this.reply(client, message);
			case 'UpdateActivationEnvironment': return this.returnError(client, message, 'Failed', 'UpdateActivationEnvironment not implemented');
			case 'RemoveMatch': return this.handleRemoveMatch(client, message, name);
			case 'RequestName': return this.handleRequestName(client, message, name, flags);
			case 'StartServiceByName': return this.handleStartServiceByName(client, message, name);
		}
	}
	// gdbusauth.c server path, wasm_allow_mechanism: pipes have no credentials.
	authLine(client, line) {
		const send = text => {
			const bytes = encoder.encode(text + '\r\n');
			client.port.postMessage(bytes.buffer, [bytes.buffer]);
		};
		if (client.auth === 'begin') {
			if (line === 'BEGIN') { client.auth = 'ready'; this.clientNew(client); }
			else if (line === 'NEGOTIATE_UNIX_FD') {
				if (this.fdBroker && client.identity?.claimGrant) {
					client.fdNegotiated = true;
					send('AGREE_UNIX_FD');
				} else send('ERROR "Unix FD passing not supported"');
			}
			else if (line === 'CANCEL' || line.startsWith('ERROR')) { client.auth = 'auth'; client.fdNegotiated = false; send('REJECTED EXTERNAL ANONYMOUS'); }
			else send('ERROR "Unknown command"');
			return;
		}
		if (/^AUTH ANONYMOUS(?: [0-9a-fA-F]*)?$/.test(line)) {
			client.auth = 'begin';
			send('OK ' + this.guid);
		} else if (line === 'AUTH' || line.startsWith('AUTH ') || line === 'CANCEL' || line.startsWith('ERROR')) send('REJECTED EXTERNAL ANONYMOUS');
		else send('ERROR "Unknown command"');
	}
	// _g_dbus_daemon_wasm_add_stream / on_new_connection
	accept(port, onClose = null, nativePort = false, identity = null) {
		const client = { port, stream: new ByteStream(), auth: 'nul', id: null, serial: 0, matches: [], closed: false, onClose, nativePort, identity, fdNegotiated: false, hello: false };
		this.peers.add(client);
		port.onmessage = ({ data }) => {
			if (client.closed) return;
			if (data === 'eof') { this.disconnect(client); return; }
			try {
				// Ancillary grants arrive with one complete message, never mixed
				// with SASL or a partly buffered frame.
				if (data?.bytes instanceof ArrayBuffer && Array.isArray(data.grants)) {
					if (!this.fdBroker || client.auth !== 'ready' || client.stream.bytes.length)
						throw Error('Unexpected D-Bus ancillary frame');
					this.filterFunction(client, parseMessage(data.bytes), data.grants);
					return;
				}
				if (!(data instanceof ArrayBuffer)) throw Error('Expected D-Bus stream bytes');
				client.stream.push(data);
				if (client.auth === 'nul' && client.stream.bytes.length) {
					if (new Uint8Array(client.stream.take(1))[0] !== 0) throw Error('Missing SASL NUL');
					client.auth = 'auth';
				}
				while (client.auth !== 'ready') {
					const line = client.stream.line();
					if (line == null) return;
					this.authLine(client, line);
				}
				let message;
				while ((message = client.stream.message())) this.filterFunction(client, message);
			} catch (err) {
				if (Array.isArray(data?.grants)) this.fdBroker?.rejectGrants(client, data.grants);
				this.onError(err);
				this.disconnect(client);
			}
		};
		port.start?.();
		return client;
	}
	disconnect(client) {
		if (!client || client.closed) return;
		client.closed = true;
		this.clientFree(client);
		client.port.postMessage('eof');
		client.port.close();
		client.onClose?.();
	}
	close() {
		this.closed = true;
		clearTimeout(this.idleTimer);
		this.idleTimer = null;
		for (const pending of this.activations.values()) clearTimeout(pending.timer);
		this.activations.clear();
		for (const client of this.peers) this.disconnect(client);
	}
}
