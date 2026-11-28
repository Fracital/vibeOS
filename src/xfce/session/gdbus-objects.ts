// GLib 2.86.0 GDBus object export (gio/gdbusconnection.c, glib/ghash.c),
// as the wasm xfce4-session exports its gdbus-codegen skeletons. GDBus
// writes introspection data and lists child nodes in GHashTable bucket
// order, so the reply bytes depend on the table's hash, probing, resize and
// tombstone history; this module keeps that history the same way.
// LGPL-2.1-or-later (GLib).

// GHashTable with g_str_hash keys (ghash.c: lookup_node, insert_node,
// remove_internal, maybe_resize, resize_map/resize_set, iter_next).
const primeMod = [1, 2, 3, 7, 13, 31, 61, 127, 251, 509, 1021, 2039, 4093, 8191, 16381, 32749, 65521, 131071, 262139, 524287, 1048573, 2097143, 4194301, 8388593, 16777213, 33554393, 67108859, 134217689, 268435399, 536870909, 1073741789, 2147483647];
const encoder = new TextEncoder();
export function gStrHash(key: string): number {
	let h = 5381;
	// signed char arithmetic, as in g_str_hash
	for (const byte of encoder.encode(key)) h = (Math.imul(h, 33) + (byte > 127 ? byte - 256 : byte)) >>> 0;
	return h;
}
export class GHashTable<V> {
	private size = 0;
	private mod = 0;
	private mask = 0;
	private nnodes = 0;
	private noccupied = 0;
	private hashes: number[] = [];
	private keys: (string | undefined)[] = [];
	private values: (V | undefined)[] = [];
	constructor() {
		this.setShift(3);
		this.hashes = new Array(this.size).fill(0);
		this.keys = new Array(this.size).fill(undefined);
		this.values = new Array(this.size).fill(undefined);
	}
	get length(): number { return this.nnodes; }
	private setShift(shift: number): void {
		this.size = 1 << shift;
		this.mod = primeMod[shift];
		this.mask = this.size - 1;
	}
	private index(hash: number): number { return (Math.imul(hash, 11) >>> 0) % this.mod; }
	private lookupNode(key: string): [number, number] {
		let hash = gStrHash(key);
		if (hash < 2) hash = 2;
		let node = this.index(hash), step = 0, tombstone = -1;
		while (this.hashes[node] !== 0) {
			if (this.hashes[node] === hash && this.keys[node] === key) return [node, hash];
			if (this.hashes[node] === 1 && tombstone < 0) tombstone = node;
			step++;
			node = (node + step) & this.mask;
		}
		return [tombstone >= 0 ? tombstone : node, hash];
	}
	get(key: string): V | undefined {
		const [node] = this.lookupNode(key);
		return this.hashes[node] >= 2 ? this.values[node] : undefined;
	}
	has(key: string): boolean { return this.hashes[this.lookupNode(key)[0]] >= 2; }
	set(key: string, value: V): void {
		const [node, hash] = this.lookupNode(key);
		const old = this.hashes[node];
		if (old >= 2) { this.values[node] = value; return; }
		this.hashes[node] = hash;
		this.keys[node] = key;
		this.values[node] = value;
		this.nnodes++;
		if (old === 0) {
			this.noccupied++;
			this.maybeResize();
		}
	}
	delete(key: string): boolean {
		const [node] = this.lookupNode(key);
		if (this.hashes[node] < 2) return false;
		this.hashes[node] = 1;
		this.keys[node] = undefined;
		this.values[node] = undefined;
		this.nnodes--;
		this.maybeResize();
		return true;
	}
	private maybeResize(): void {
		if ((this.size > this.nnodes * 4 && this.size > 8) || this.size <= this.noccupied + Math.floor(this.noccupied / 16)) this.resize();
	}
	private resize(): void {
		const oldSize = this.size;
		let n = Math.trunc(this.nnodes * 1.333), shift = 0;
		while (n) { n >>= 1; shift++; }
		this.setShift(Math.max(shift, 3));
		for (let i = oldSize; i < this.size; i++) { this.hashes[i] = 0; this.keys[i] = undefined; this.values[i] = undefined; }
		const moved = new Array(Math.max(this.size, oldSize)).fill(false);
		for (let i = 0; i < oldSize; i++) {
			let hash = this.hashes[i];
			if (hash < 2) { this.hashes[i] = 0; continue; }
			if (moved[i]) continue;
			this.hashes[i] = 0;
			let key = this.keys[i], value = this.values[i];
			this.keys[i] = undefined;
			this.values[i] = undefined;
			for (;;) {
				let node = this.index(hash), step = 0;
				while (moved[node]) { step++; node = (node + step) & this.mask; }
				moved[node] = true;
				const replaced = this.hashes[node];
				this.hashes[node] = hash;
				if (replaced < 2) {
					this.keys[node] = key;
					this.values[node] = value;
					break;
				}
				hash = replaced;
				[key, this.keys[node]] = [this.keys[node], key];
				[value, this.values[node]] = [this.values[node], value];
			}
		}
		if (this.size < oldSize) {
			this.hashes.length = this.size;
			this.keys.length = this.size;
			this.values.length = this.size;
		}
		this.noccupied = this.nnodes;
	}
	// g_hash_table_iter_next order
	*entries(): Generator<[string, V]> {
		for (let i = 0; i < this.size; i++) if (this.hashes[i] >= 2) yield [this.keys[i]!, this.values[i]!];
	}
}

export const introspectHeader = '<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN"\n' +
	'                      "http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">\n' +
	'<!-- GDBus 2.86.0 -->\n<node>\n';
const standardInterfaces = [
	'  <interface name="org.freedesktop.DBus.Properties">',
	'    <method name="Get">',
	'      <arg type="s" name="interface_name" direction="in"/>',
	'      <arg type="s" name="property_name" direction="in"/>',
	'      <arg type="v" name="value" direction="out"/>',
	'    </method>',
	'    <method name="GetAll">',
	'      <arg type="s" name="interface_name" direction="in"/>',
	'      <arg type="a{sv}" name="properties" direction="out"/>',
	'    </method>',
	'    <method name="Set">',
	'      <arg type="s" name="interface_name" direction="in"/>',
	'      <arg type="s" name="property_name" direction="in"/>',
	'      <arg type="v" name="value" direction="in"/>',
	'    </method>',
	'    <signal name="PropertiesChanged">',
	'      <arg type="s" name="interface_name"/>',
	'      <arg type="a{sv}" name="changed_properties"/>',
	'      <arg type="as" name="invalidated_properties"/>',
	'    </signal>',
	'  </interface>',
	'  <interface name="org.freedesktop.DBus.Introspectable">',
	'    <method name="Introspect">',
	'      <arg type="s" name="xml_data" direction="out"/>',
	'    </method>',
	'  </interface>',
	'  <interface name="org.freedesktop.DBus.Peer">',
	'    <method name="Ping"/>',
	'    <method name="GetMachineId">',
	'      <arg type="s" name="machine_uuid" direction="out"/>',
	'    </method>',
	'  </interface>',
].join('\n') + '\n';

// g_dbus_interface_info_generate_xml (indent 2) of the gdbus-codegen data
// from xfsm-manager-dbus.xml and xfsm-client-dbus.xml.
export const interfaceXml: Record<string, string> = {
	'org.xfce.Session.Manager': [
	'  <interface name="org.xfce.Session.Manager">',
	'    <annotation name="org.freedesktop.DBus.GLib.CSymbol" value="xfsm_manager_dbus"/>',
	'    <annotation name="org.freedesktop.DBus.GLib.ClientCSymbol" value="xfsm_manager_dbus_client"/>',
	'    <method name="GetInfo">',
	'      <arg type="s" name="name" direction="out"/>',
	'      <arg type="s" name="version" direction="out"/>',
	'      <arg type="s" name="vendor" direction="out"/>',
	'    </method>',
	'    <method name="GetEnvironment">',
	'      <arg type="a{ss}" name="env_vars" direction="out"/>',
	'    </method>',
	'    <method name="ListClients">',
	'      <arg type="ao" name="clients" direction="out"/>',
	'    </method>',
	'    <method name="GetState">',
	'      <arg type="u" name="state" direction="out"/>',
	'    </method>',
	'    <method name="Checkpoint">',
	'      <arg type="s" name="session_name" direction="in"/>',
	'    </method>',
	'    <method name="Logout">',
	'      <arg type="b" name="show_dialog" direction="in"/>',
	'      <arg type="b" name="allow_save" direction="in"/>',
	'    </method>',
	'    <method name="Shutdown">',
	'      <arg type="b" name="allow_save" direction="in"/>',
	'    </method>',
	'    <method name="CanShutdown">',
	'      <arg type="b" name="can_shutdown" direction="out"/>',
	'    </method>',
	'    <method name="Restart">',
	'      <arg type="b" name="allow_save" direction="in"/>',
	'    </method>',
	'    <method name="CanRestart">',
	'      <arg type="b" name="can_restart" direction="out"/>',
	'    </method>',
	'    <method name="Suspend"/>',
	'    <method name="CanSuspend">',
	'      <arg type="b" name="can_suspend" direction="out"/>',
	'    </method>',
	'    <method name="Hibernate"/>',
	'    <method name="CanHibernate">',
	'      <arg type="b" name="can_hibernate" direction="out"/>',
	'    </method>',
	'    <method name="HybridSleep"/>',
	'    <method name="CanHybridSleep">',
	'      <arg type="b" name="can_hybrid_sleep" direction="out"/>',
	'    </method>',
	'    <method name="SwitchUser"/>',
	'    <method name="RegisterClient">',
	'      <arg type="s" name="app_id" direction="in"/>',
	'      <arg type="s" name="client_startup_id" direction="in"/>',
	'      <arg type="o" name="client_id" direction="out"/>',
	'    </method>',
	'    <method name="RegisterClient2">',
	'      <arg type="s" name="client_startup_id" direction="in"/>',
	'      <arg type="s" name="actual_client_startup_id" direction="out"/>',
	'      <arg type="o" name="client_id" direction="out"/>',
	'      <arg type="b" name="resumed" direction="out"/>',
	'    </method>',
	'    <method name="UnregisterClient">',
	'      <arg type="o" name="client_id" direction="in"/>',
	'    </method>',
	'    <method name="Inhibit">',
	'      <arg type="s" name="app_id" direction="in"/>',
	'      <arg type="u" name="toplevel_xid" direction="in"/>',
	'      <arg type="s" name="reason" direction="in"/>',
	'      <arg type="u" name="flags" direction="in"/>',
	'      <arg type="u" name="inhibit_cookie" direction="out"/>',
	'    </method>',
	'    <method name="Uninhibit">',
	'      <arg type="u" name="inhibit_cookie" direction="in"/>',
	'    </method>',
	'    <method name="IsInhibited">',
	'      <arg type="u" name="flags" direction="in"/>',
	'      <arg type="b" name="is_inhibited" direction="out"/>',
	'    </method>',
	'    <method name="Lock">',
	'      <arg type="b" name="locked" direction="out"/>',
	'    </method>',
	'    <signal name="StateChanged">',
	'      <arg type="u" name="old_state"/>',
	'      <arg type="u" name="new_state"/>',
	'    </signal>',
	'    <signal name="ClientRegistered">',
	'      <arg type="o" name="client"/>',
	'    </signal>',
	'    <signal name="ShutdownCancelled"/>',
	'  </interface>',
].join('\n') + '\n',
	'org.xfce.Session.Client': [
	'  <interface name="org.xfce.Session.Client">',
	'    <annotation name="org.freedesktop.DBus.GLib.CSymbol" value="xfsm_client_dbus"/>',
	'    <annotation name="org.freedesktop.DBus.GLib.ClientCSymbol" value="xfsm_client_dbus_client"/>',
	'    <method name="GetID">',
	'      <arg type="s" name="id" direction="out"/>',
	'    </method>',
	'    <method name="GetState">',
	'      <arg type="u" name="state" direction="out"/>',
	'    </method>',
	'    <method name="GetAllSmProperties">',
	'      <arg type="a{sv}" name="properties" direction="out"/>',
	'    </method>',
	'    <method name="GetSmProperties">',
	'      <arg type="as" name="names" direction="in"/>',
	'      <arg type="a{sv}" name="values" direction="out"/>',
	'    </method>',
	'    <method name="SetSmProperties">',
	'      <arg type="a{sv}" name="properties" direction="in"/>',
	'    </method>',
	'    <method name="DeleteSmProperties">',
	'      <arg type="as" name="names" direction="in"/>',
	'    </method>',
	'    <method name="Terminate"/>',
	'    <method name="EndSessionResponse">',
	'      <arg type="b" name="is_ok" direction="in"/>',
	'      <arg type="s" name="reason" direction="in"/>',
	'    </method>',
	'    <signal name="StateChanged">',
	'      <arg type="u" name="old_state"/>',
	'      <arg type="u" name="new_state"/>',
	'    </signal>',
	'    <signal name="SmPropertyChanged">',
	'      <arg type="s" name="name"/>',
	'      <arg type="v" name="value"/>',
	'    </signal>',
	'    <signal name="SmPropertyDeleted">',
	'      <arg type="s" name="name"/>',
	'    </signal>',
	'    <signal name="QueryEndSession">',
	'      <arg type="u" name="flags"/>',
	'    </signal>',
	'    <signal name="EndSession">',
	'      <arg type="u" name="flags"/>',
	'    </signal>',
	'    <signal name="CancelEndSession"/>',
	'    <signal name="Stop"/>',
	'  </interface>',
].join('\n') + '\n',
	'org.xfce.Session.Client2': [
	'  <interface name="org.xfce.Session.Client2">',
	'    <annotation name="org.freedesktop.DBus.GLib.CSymbol" value="xfsm_client2_dbus"/>',
	'    <annotation name="org.freedesktop.DBus.GLib.ClientCSymbol" value="xfsm_client2_dbus_client"/>',
	'    <method name="StateSaved">',
	'      <arg type="b" name="success" direction="in"/>',
	'    </method>',
	'    <signal name="RequestSaveState"/>',
	'    <signal name="Replaced"/>',
	'  </interface>',
].join('\n') + '\n',
};

// GDBusConnection map_object_path_to_eo, each object with its
// map_if_name_to_ei (g_dbus_connection_register_object and
// g_dbus_connection_unregister_object).
export class GDBusObjects {
	private readonly objects = new GHashTable<GHashTable<string>>();
	export(path: string, iface: string): void {
		let object = this.objects.get(path);
		if (!object) {
			object = new GHashTable<string>();
			this.objects.set(path, object);
		}
		object.set(iface, iface);
	}
	unexport(path: string, iface: string): void {
		const object = this.objects.get(path);
		if (!object || !object.delete(iface)) return;
		if (!object.length) this.objects.delete(path);
	}
	interfaces(path: string): string[] | undefined {
		const object = this.objects.get(path);
		return object ? [...object.entries()].map(([name]) => name) : undefined;
	}
	// g_dbus_connection_list_registered_unlocked: a fresh set filled in
	// object table order, read back in its own bucket order
	children(path: string): string[] {
		const length = path.length > 1 ? path.length + 1 : path.length;
		const set = new GHashTable<string>();
		for (const [objectPath] of this.objects.entries()) {
			if (!objectPath.startsWith(path) || objectPath.length <= length || objectPath[length - 1] !== '/') continue;
			const rest = objectPath.slice(length), end = rest.indexOf('/');
			const name = end < 0 ? rest : rest.slice(0, end);
			if (!set.has(name)) set.set(name, name);
		}
		return [...set.entries()].map(([name]) => name);
	}
	// handle_introspect and handle_generic_introspect_unlocked
	introspect(path: string): string {
		const interfaces = this.interfaces(path);
		let xml = introspectHeader;
		if (interfaces) xml += standardInterfaces + interfaces.map(name => interfaceXml[name] ?? '').join('');
		for (const child of this.children(path)) xml += '  <node name="' + child + '"/>\n';
		return xml + '</node>\n';
	}
}
