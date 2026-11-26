// UDisks 2.10.1 data/org.freedesktop.UDisks2.xml interface signatures.
// Service adapter for the session BlockRegistry, not the Linux host daemon.
import { DBusClient } from "./dbus-js-client.mjs";
import { TYPE, header, readBody, types } from "./dbus-wire.mjs";

const interfaces = {
	"Manager": {
		"properties": {
			"Version": "s",
			"SupportedFilesystems": "as",
			"SupportedEncryptionTypes": "as",
			"DefaultEncryptionType": "s"
		},
		"methods": {
			"CanFormat": [
				"s",
				"(bs)"
			],
			"CanResize": [
				"s",
				"(bts)"
			],
			"CanCheck": [
				"s",
				"(bs)"
			],
			"CanRepair": [
				"s",
				"(bs)"
			],
			"LoopSetup": [
				"ha{sv}",
				"o"
			],
			"MDRaidCreate": [
				"aossta{sv}",
				"o"
			],
			"EnableModules": [
				"b",
				""
			],
			"EnableModule": [
				"sb",
				""
			],
			"GetBlockDevices": [
				"a{sv}",
				"ao"
			],
			"ResolveDevice": [
				"a{sv}a{sv}",
				"ao"
			]
		}
	},
	"Block": {
		"properties": {
			"Device": "ay",
			"PreferredDevice": "ay",
			"Symlinks": "aay",
			"DeviceNumber": "t",
			"Id": "s",
			"Size": "t",
			"ReadOnly": "b",
			"Drive": "o",
			"MDRaid": "o",
			"MDRaidMember": "o",
			"IdUsage": "s",
			"IdType": "s",
			"IdVersion": "s",
			"IdLabel": "s",
			"IdUUID": "s",
			"Configuration": "a(sa{sv})",
			"CryptoBackingDevice": "o",
			"HintPartitionable": "b",
			"HintSystem": "b",
			"HintIgnore": "b",
			"HintAuto": "b",
			"HintName": "s",
			"HintIconName": "s",
			"HintSymbolicIconName": "s",
			"UserspaceMountOptions": "as"
		},
		"methods": {
			"AddConfigurationItem": [
				"(sa{sv})a{sv}",
				""
			],
			"RemoveConfigurationItem": [
				"(sa{sv})a{sv}",
				""
			],
			"UpdateConfigurationItem": [
				"(sa{sv})(sa{sv})a{sv}",
				""
			],
			"GetSecretConfiguration": [
				"a{sv}",
				"a(sa{sv})"
			],
			"Format": [
				"sa{sv}",
				""
			],
			"OpenForBackup": [
				"a{sv}",
				"h"
			],
			"OpenForRestore": [
				"a{sv}",
				"h"
			],
			"OpenForBenchmark": [
				"a{sv}",
				"h"
			],
			"OpenDevice": [
				"sa{sv}",
				"h"
			],
			"Rescan": [
				"a{sv}",
				""
			]
		}
	},
	"PartitionTable": {
		"properties": {
			"Partitions": "ao",
			"Type": "s"
		},
		"methods": {
			"CreatePartition": [
				"ttssa{sv}",
				"o"
			],
			"CreatePartitionAndFormat": [
				"ttssa{sv}sa{sv}",
				"o"
			]
		}
	},
	"Partition": {
		"properties": {
			"Number": "u",
			"Type": "s",
			"Flags": "t",
			"Offset": "t",
			"Size": "t",
			"Name": "s",
			"UUID": "s",
			"Table": "o",
			"IsContainer": "b",
			"IsContained": "b"
		},
		"methods": {
			"SetType": [
				"sa{sv}",
				""
			],
			"SetName": [
				"sa{sv}",
				""
			],
			"SetUUID": [
				"sa{sv}",
				""
			],
			"SetFlags": [
				"ta{sv}",
				""
			],
			"Resize": [
				"ta{sv}",
				""
			],
			"Delete": [
				"a{sv}",
				""
			]
		}
	},
	"Filesystem": {
		"properties": {
			"MountPoints": "aay",
			"Size": "t"
		},
		"methods": {
			"SetLabel": [
				"sa{sv}",
				""
			],
			"SetUUID": [
				"sa{sv}",
				""
			],
			"Mount": [
				"a{sv}",
				"s"
			],
			"Unmount": [
				"a{sv}",
				""
			],
			"Resize": [
				"ta{sv}",
				""
			],
			"Check": [
				"a{sv}",
				"b"
			],
			"Repair": [
				"a{sv}",
				"b"
			],
			"TakeOwnership": [
				"a{sv}",
				""
			]
		}
	},
	"Loop": {
		"properties": {
			"BackingFile": "ay",
			"Autoclear": "b",
			"SetupByUID": "u"
		},
		"methods": {
			"Delete": [
				"a{sv}",
				""
			],
			"SetAutoclear": [
				"ba{sv}",
				""
			]
		}
	}
};

export const UDISKS = 'org.freedesktop.UDisks2';
const root = '/org/freedesktop/UDisks2';
const manager = root + '/Manager';
const objectManager = 'org.freedesktop.DBus.ObjectManager';
const properties = 'org.freedesktop.DBus.Properties';
const introspectable = 'org.freedesktop.DBus.Introspectable';
const dbus = 'org.freedesktop.DBus.Error.';
const uerror = UDISKS + '.Error.';
const pathFor = name => root + '/block_devices/' + name;
const variant = (signature, value) => ({ signature, value });
const bytes = text => [...new TextEncoder().encode(text), 0];
const deviceNumber = ({major, minor}) =>
	((BigInt(major) & 0xfffn) << 8n) | (BigInt(minor) & 0xffn) |
	((BigInt(minor) & ~0xffn) << 12n) | ((BigInt(major) & ~0xfffn) << 32n);
const stable = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v);
const same = (a, b) => stable(a) === stable(b);
const fail = (name, message) => { throw Object.assign(new Error(message), { dbusName: name }); };
const unsupported = (what) => fail(uerror + 'NotSupported', what + ' is not supported by this session');
const record = (name, values) => Object.entries(values).map(([key, value]) =>
	[key, variant(interfaces[name].properties[key], value)]);
const iface = (name, values) => [UDISKS + '.' + name, record(name, values)];
const num = value => {
	if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) fail(dbus + 'InvalidArgs', 'Invalid byte range');
	return Number(value);
};
function options(values, allowed = []) {
	const result = Object.create(null);
	for (const [key, v] of values) {
		if (key === 'auth.no_user_interaction' && v.signature === 'b') continue;
		if (!allowed.includes(key)) unsupported('Option ' + key);
		if (Object.hasOwn(result, key)) fail(dbus + 'InvalidArgs', 'Duplicate option ' + key);
		result[key] = v;
	}
	return result;
}
function typedOption(o, key, type, fallback) {
	if (!Object.hasOwn(o, key)) return fallback;
	if (o[key].signature !== type) fail(dbus + 'InvalidArgs', 'Invalid option ' + key);
	return o[key].value;
}

// providers are session-owned, never host filesystem/host subprocess calls.
// inspect(device): verified filesystem/partition metadata (no synthetic IDs).
// capabilities(): [{type, format, check, repair, resizeModes?}] from real tools.
// format(path,type,options), check(path,options), repair(path,options),
// mount(path,type,options)->absolute mountpoint, unmount(path,options).
// loopSetup({sender,handle,options,message})->BlockInfo requires real FD transfer.
// partition operations take the real device path and validated wire values.
// Missing providers are explicit NotSupported, not a successful no-op.
export async function startUDisks2({ router, registry, providers = {}, bus = 'system' }) {
	if (!registry) throw new TypeError('The session BlockRegistry is required');
	const client = await DBusClient.connect(router, bus);
	let closed = false;
	let unsubscribe = () => {};
	let off = () => {};
	let last = new Map();
	let tail = Promise.resolve();

	function enqueue(fn) {
		const task = tail.then(() => closed ? undefined : fn());
		tail = task.catch(error => providers.onError?.(error));
		return task;
	}
	async function snapshot() {
		const devices = registry.list();
		const mounts = registry.listMounts();
		const caps = await providers.capabilities?.() ?? [];
		const result = new Map([[manager, [iface('Manager', {
			Version: '2.10.1',
			SupportedFilesystems: caps.map(c => c.type),
			SupportedEncryptionTypes: [],
			DefaultEncryptionType: '',
		})]]]);
		for (const info of devices) {
			const path = pathFor(info.name);
			const metadata = await providers.inspect?.(registry.get(info.path)) ?? {};
			const fs = metadata.filesystem;
			const table = metadata.table;
			const partition = metadata.partition;
			const parent = devices.find(d => d.path === info.parent);
			const rows = [iface('Block', {
				Device: bytes(info.path), PreferredDevice: bytes(info.path), Symlinks: [],
				DeviceNumber: deviceNumber(info), Id: '', Size: BigInt(info.size), ReadOnly: info.readOnly,
				Drive: '/', MDRaid: '/', MDRaidMember: '/', CryptoBackingDevice: '/',
				IdUsage: fs ? 'filesystem' : metadata.usage ?? '', IdType: fs?.type ?? metadata.type ?? '',
				IdVersion: fs?.version ?? '', IdLabel: fs?.label ?? '', IdUUID: fs?.uuid ?? '',
				Configuration: [], HintPartitionable: !info.parent, HintSystem: false,
				HintIgnore: false, HintAuto: false, HintName: '', HintIconName: '',
				HintSymbolicIconName: '', UserspaceMountOptions: [],
			})];
			if (!info.parent) rows.push(iface('Loop', {
				BackingFile: bytes(info.backingName),
				Autoclear: metadata.autoclear ?? false,
				SetupByUID: metadata.setupByUID ?? 0, // UDisks uses 0 for unknown setup owner.
			}));
			if (parent) rows.push(iface('Partition', {
				Number: info.partition, Type: partition?.type ?? '', Flags: BigInt(partition?.flags ?? 0),
				Offset: BigInt(info.offset - parent.offset), Size: BigInt(info.size),
				Name: partition?.name ?? '', UUID: partition?.uuid ?? '', Table: pathFor(parent.name),
				IsContainer: partition?.isContainer ?? false, IsContained: partition?.isContained ?? false,
			}));
			if (table) rows.push(iface('PartitionTable', {
				Type: table.type,
				Partitions: devices.filter(d => d.parent === info.path).map(d => pathFor(d.name)),
			}));
			const mounted = mounts.filter(m => m.source === info.path);
			if (fs || mounted.length) rows.push(iface('Filesystem', {
				MountPoints: mounted.map(m => bytes(m.target)), Size: BigInt(fs?.size ?? 0),
			}));
			result.set(path, rows);
		}
		return result;
	}
	async function refresh(emit = true) {
		const next = await snapshot();
		if (emit) {
			for (const [path, oldRows] of last) {
				const newRows = new Map(next.get(path) ?? []);
				const removed = oldRows.filter(([name]) => !newRows.has(name)).map(([name]) => name);
				if (removed.length) client.signal({path: root, interface: objectManager, member: 'InterfacesRemoved',
					signature: 'oas', values: [path, removed]});
			}
			for (const [path, newRows] of next) {
				const oldRows = new Map(last.get(path) ?? []);
				const added = newRows.filter(([name]) => !oldRows.has(name));
				if (added.length) client.signal({path: root, interface: objectManager, member: 'InterfacesAdded',
					signature: 'oa{sa{sv}}', values: [path, added]});
				for (const [name, props] of newRows) {
					if (!oldRows.has(name)) continue;
					const old = new Map(oldRows.get(name));
					const changed = props.filter(([key, v]) => !same(v, old.get(key)));
					if (changed.length) client.signal({path, interface: properties, member: 'PropertiesChanged',
						signature: 'sa{sv}as', values: [name, changed, []]});
				}
			}
		}
		last = next;
	}
	function requireProvider(name) {
		if (typeof providers[name] !== 'function') unsupported(name);
		return providers[name].bind(providers);
	}
	function blockAt(path) {
		const info = registry.list().find(d => pathFor(d.name) === path);
		if (!info) fail(dbus + 'UnknownObject', 'Unknown block device ' + path);
		return info;
	}
	function requireWritable(info) {
		if (info.readOnly) fail(uerror + 'Failed', 'Device is read-only');
	}
	async function invoke(path, name, member, args, message) {
		if (name === 'Manager') {
			const caps = await providers.capabilities?.() ?? [];
			switch (member) {
				case 'GetBlockDevices':
					options(args[0]); return [registry.list().map(d => pathFor(d.name))];
				case 'ResolveDevice': {
					options(args[1]);
					const spec = options(args[0], ['path','uuid','label']);
					const filters = Object.entries(spec);
					if (!filters.length || filters.some(([,v]) => v.signature !== 's')) fail(dbus + 'InvalidArgs', 'Invalid device specification');
					return [[...last].filter(([p, rows]) => p !== manager && filters.every(([key,v]) => {
						const props = new Map(new Map(rows).get(UDISKS + '.Block'));
						if (key === 'path') return blockAt(p).path === v.value;
						return props.get(key === 'uuid' ? 'IdUUID' : 'IdLabel').value === v.value;
					})).map(([p]) => p)];
				}
				case 'CanFormat': case 'CanCheck': case 'CanRepair': case 'CanResize': {
					const kind = member.slice(3).toLowerCase();
					const cap = caps.find(c => c.type === args[0]);
					const available = kind === 'resize' ? !!cap?.resizeModes && !!providers.updateFilesystem : !!cap?.[kind] && !!providers[kind];
					return [kind === 'resize' ? [available, BigInt(available ? cap.resizeModes : 0), ''] : [available, '']];
				}
				case 'LoopSetup': {
					const result = await requireProvider('loopSetup')({ sender: header(message,'sender'), handle: args[0],
						options: args[1], message });
					return [pathFor(registry.get(result.path).info.name)];
				}
				default: unsupported(member);
			}
		}
		const info = blockAt(path);
		switch (name + '.' + member) {
			case 'Loop.Delete':
				options(args[0]); await registry.detachLoop(info.path); return [];
			case 'Loop.SetAutoclear':
				options(args[1]); await requireProvider('setAutoclear')(info.path, args[0]); return [];
			case 'Block.Rescan':
				options(args[0]); await requireProvider('rescan')(info.path); return [];
			case 'Block.Format':
				requireWritable(info); await requireProvider('format')(info.path, args[0], args[1]); return [];
			case 'Filesystem.Check':
				return [await requireProvider('check')(info.path, args[0])];
			case 'Filesystem.Repair':
				requireWritable(info); return [await requireProvider('repair')(info.path, args[0])];
			case 'Filesystem.Mount': {
				const props = new Map(new Map(last.get(path)).get(UDISKS + '.Block'));
				const type = typedOption(options(args[0], ['fstype','options']), 'fstype', 's', props.get('IdType').value);
				return [await requireProvider('mount')(info.path, type, args[0])];
			}
			case 'Filesystem.Unmount':
				await requireProvider('unmount')(info.path, args[0]); return [];
			case 'PartitionTable.CreatePartition': case 'PartitionTable.CreatePartitionAndFormat': {
				requireWritable(info);
				const result = await requireProvider('createPartition')(info.path, num(args[0]), num(args[1]),
					args[2], args[3], args[4], args[5], args[6]);
				return [pathFor(registry.get(result.path).info.name)];
			}
			case 'Partition.Delete':
				requireWritable(info); await requireProvider('deletePartition')(info.path, args[0]); return [];
			case 'Partition.SetType': case 'Partition.SetName': case 'Partition.SetUUID': case 'Partition.SetFlags': case 'Partition.Resize':
				requireWritable(info); await requireProvider('updatePartition')(info.path, member, args[0], args[1]); return [];
			case 'Filesystem.SetLabel': case 'Filesystem.SetUUID': case 'Filesystem.Resize': case 'Filesystem.TakeOwnership':
				requireWritable(info); await requireProvider('updateFilesystem')(info.path, member, args); return [];
			default: unsupported(member);
		}
	}
	function xml(path, rows) {
		let body = '';
		for (const [full, props] of rows ?? []) {
			const name = full.slice(UDISKS.length + 1);
			body += '<interface name="' + full + '">';
			for (const [key,v] of props) body += '<property name="' + key + '" type="' + v.signature + '" access="read"/>';
			for (const [member,[input,output]] of Object.entries(interfaces[name].methods)) {
				body += '<method name="' + member + '">' + argsXml(input,'in') + argsXml(output,'out') + '</method>';
			}
			body += '</interface>';
		}
		body += '<interface name="' + introspectable + '"><method name="Introspect"><arg type="s" direction="out"/></method></interface>';
		if (path === root) body += '<interface name="' + objectManager + '"><method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method><signal name="InterfacesAdded"><arg type="o"/><arg type="a{sa{sv}}"/></signal><signal name="InterfacesRemoved"><arg type="o"/><arg type="as"/></signal></interface>';
		if (rows) body += '<interface name="' + properties + '"><method name="Get"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="out"/></method><method name="GetAll"><arg type="s" direction="in"/><arg type="a{sv}" direction="out"/></method><method name="Set"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="in"/></method><signal name="PropertiesChanged"><arg type="s"/><arg type="a{sv}"/><arg type="as"/></signal></interface>';
		const children = [...last.keys()].filter(p => p.startsWith(path + '/')).map(p => p.slice(path.length + 1).split('/')[0]);
		for (const child of new Set(children)) body += '<node name="' + child + '"/>';
		return '<node>' + body + '</node>';
	}
	async function dispatch(message) {
		const path = header(message,'path'), full = header(message,'interface'), member = header(message,'member');
		const sig = header(message,'signature') ?? '';
		const reply = (signature, values) => { if (!(message.flags & 1)) client.reply(message, signature, values); };
		const verify = expected => { if (sig !== expected) fail(dbus + 'InvalidArgs', 'Expected signature ' + expected); };
		try {
			await refresh();
			const rows = last.get(path);
			const args = readBody(message);
			if (full === introspectable && member === 'Introspect') {
				verify('');
				if (path !== root && !rows && ![...last.keys()].some(p => p.startsWith(path + '/'))) fail(dbus + 'UnknownObject','Unknown object ' + path);
				reply('s',[xml(path,rows)]); return;
			}
			if (path === root && full === objectManager && member === 'GetManagedObjects') {
				verify(''); reply('a{oa{sa{sv}}}',[[...last]]); return;
			}
			if (!rows) fail(dbus + 'UnknownObject','Unknown object ' + path);
			if (full === properties) {
				if (member === 'GetAll' || member === 'Get' || member === 'Set') {
					verify(member === 'GetAll' ? 's' : member === 'Get' ? 'ss' : 'ssv');
					const props = new Map(rows).get(args[0]);
					if (!props) fail(dbus + 'UnknownInterface','Unknown interface ' + args[0]);
					if (member === 'GetAll') { reply('a{sv}',[props]); return; }
					const v = new Map(props).get(args[1]);
					if (!v) fail(dbus + 'UnknownProperty','Unknown property ' + args[1]);
					if (member === 'Set') fail(dbus + 'PropertyReadOnly','Property is read-only');
					reply('v',[v]); return;
				}
				fail(dbus + 'UnknownMethod','Unknown method ' + member);
			}
			if (!new Map(rows).has(full)) fail(dbus + 'UnknownInterface','Unknown interface ' + full);
			const name = full.slice(UDISKS.length + 1);
			const method = Object.hasOwn(interfaces[name].methods, member) ? interfaces[name].methods[member] : undefined;
			if (!method) fail(dbus + 'UnknownMethod','Unknown method ' + member);
			verify(method[0]);
			const result = await invoke(path,name,member,args,message);
			await refresh();
			reply(method[1],result);
		} catch (error) {
			if (!(message.flags & 1)) client.reply(message,'s',[String(error.message ?? error)],
				error.dbusName ?? (error.code === 'EBUSY' ? uerror + 'DeviceBusy' : uerror + 'Failed'));
		}
	}
	try {
		await refresh(false);
		off = client.onMessage(message => {
			if (message.type === TYPE.method_call) enqueue(() => dispatch(message));
		});
		unsubscribe = registry.subscribe(() => enqueue(() => refresh()));
		const [ownership] = await client.busCall('RequestName','su',[UDISKS,4]);
		if (ownership !== 1 && ownership !== 4) throw new Error('UDisks2 name already owned');
	} catch (error) {
		unsubscribe(); off(); client.close(); throw error;
	}
	return {
		refresh: () => enqueue(() => refresh()),
		close: () => { closed = true; unsubscribe(); off(); client.close(); },
	};
}

function argsXml(signature, direction) {
	return types(signature).map(type => '<arg type="' + type + '" direction="' + direction + '"/>').join('');
}
