// Thunar 4.21.7 c5787ce8, thunar/thunar-dbus-service.c (init, export_on_connection),
// thunar-dbus-service-infos.xml and thunar-dbus-freedesktop-interfaces.xml.
// Copyright (c) 2006 Benedikt Meurer <benny@xfce.org>
// Copyright (c) 2019 Andre Miranda <andreldm@xfce.org>
// GPL-2.0-or-later; see THUNAR.LICENSE.
// GDBus skeletons replaced by the real guest DBus peer and exact XML signatures.
// Partial: application method bodies, parse_uri_and_display, connect_trash_bin and
// GLib application actions pending. No service owns names until all handlers exist.
import type { DBusMessage, DBusPeer } from '../../vgtk/platform/nativePorts';

export const interfaces = [
	{
		"name": "org.xfce.FileManager",
		"path": "/org/xfce/FileManager",
		"methods": {
			"DisplayApplicationChooserDialog": {
				"input": "sbbss",
				"output": ""
			},
			"DisplayFolder": {
				"input": "sss",
				"output": ""
			},
			"DisplayFolderAndSelect": {
				"input": "ssss",
				"output": ""
			},
			"DisplayFileProperties": {
				"input": "sss",
				"output": ""
			},
			"Launch": {
				"input": "sss",
				"output": ""
			},
			"Execute": {
				"input": "ssasss",
				"output": ""
			},
			"DisplayPreferencesDialog": {
				"input": "ss",
				"output": ""
			},
			"CopyTo": {
				"input": "sasasss",
				"output": ""
			},
			"CopyInto": {
				"input": "sassss",
				"output": ""
			},
			"MoveInto": {
				"input": "sassss",
				"output": ""
			},
			"LinkInto": {
				"input": "sassss",
				"output": ""
			},
			"UnlinkFiles": {
				"input": "sasss",
				"output": ""
			},
			"LaunchFiles": {
				"input": "sasss",
				"output": ""
			},
			"RenameFile": {
				"input": "sss",
				"output": ""
			},
			"CreateFile": {
				"input": "ssss",
				"output": ""
			},
			"CreateFileFromTemplate": {
				"input": "ssss",
				"output": ""
			}
		},
		"xml": "<interface name=\"org.xfce.FileManager\">\n  <annotation name=\"org.gtk.GDBus.C.Name\" value=\"DBusFileManager\" />\n  <method name=\"DisplayApplicationChooserDialog\">\n    <arg direction=\"in\" name=\"uri\" type=\"s\" />\n    <arg direction=\"in\" name=\"open\" type=\"b\" />\n    <arg direction=\"in\" name=\"preselect_default_checkbox\" type=\"b\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"DisplayFolder\">\n    <arg direction=\"in\" name=\"uri\" type=\"s\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"DisplayFolderAndSelect\">\n    <arg direction=\"in\" name=\"uri\" type=\"s\" />\n    <arg direction=\"in\" name=\"filename\" type=\"s\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"DisplayFileProperties\">\n    <arg direction=\"in\" name=\"uri\" type=\"s\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"Launch\">\n    <arg direction=\"in\" name=\"uri\" type=\"s\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"Execute\">\n    <arg direction=\"in\" name=\"working_directory\" type=\"s\" />\n    <arg direction=\"in\" name=\"uri\" type=\"s\" />\n    <arg direction=\"in\" name=\"files\" type=\"as\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"DisplayPreferencesDialog\">\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"CopyTo\">\n    <arg direction=\"in\" name=\"working_directory\" type=\"s\" />\n    <arg direction=\"in\" name=\"source_filenames\" type=\"as\" />\n    <arg direction=\"in\" name=\"target_filenames\" type=\"as\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"CopyInto\">\n    <arg direction=\"in\" name=\"working_directory\" type=\"s\" />\n    <arg direction=\"in\" name=\"source_filenames\" type=\"as\" />\n    <arg direction=\"in\" name=\"target_filename\" type=\"s\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"MoveInto\">\n    <arg direction=\"in\" name=\"working_directory\" type=\"s\" />\n    <arg direction=\"in\" name=\"source_filenames\" type=\"as\" />\n    <arg direction=\"in\" name=\"target_filename\" type=\"s\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"LinkInto\">\n    <arg direction=\"in\" name=\"working_directory\" type=\"s\" />\n    <arg direction=\"in\" name=\"source_filenames\" type=\"as\" />\n    <arg direction=\"in\" name=\"target_filename\" type=\"s\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"UnlinkFiles\">\n    <arg direction=\"in\" name=\"working_directory\" type=\"s\" />\n    <arg direction=\"in\" name=\"filenames\" type=\"as\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"LaunchFiles\">\n    <arg direction=\"in\" name=\"working_directory\" type=\"s\" />\n    <arg direction=\"in\" name=\"filenames\" type=\"as\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"RenameFile\">\n    <arg direction=\"in\" name=\"filename\" type=\"s\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"CreateFile\">\n    <arg direction=\"in\" name=\"parent_directory\" type=\"s\" />\n    <arg direction=\"in\" name=\"content_type\" type=\"s\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"CreateFileFromTemplate\">\n    <arg direction=\"in\" name=\"parent_directory\" type=\"s\" />\n    <arg direction=\"in\" name=\"template_uri\" type=\"s\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n</interface>"
	},
	{
		"name": "org.xfce.Trash",
		"path": "/org/xfce/FileManager",
		"methods": {
			"DisplayTrash": {
				"input": "ss",
				"output": ""
			},
			"EmptyTrash": {
				"input": "ss",
				"output": ""
			},
			"MoveToTrash": {
				"input": "asss",
				"output": ""
			},
			"QueryTrash": {
				"input": "",
				"output": "b"
			}
		},
		"xml": "<interface name=\"org.xfce.Trash\">\n  <annotation name=\"org.gtk.GDBus.C.Name\" value=\"DBusTrash\" />\n  <method name=\"DisplayTrash\">\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"EmptyTrash\">\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"MoveToTrash\">\n    <arg direction=\"in\" name=\"filenames\" type=\"as\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"QueryTrash\">\n    <arg direction=\"out\" name=\"full\" type=\"b\" />\n  </method>\n  <signal name=\"TrashChanged\" />\n</interface>"
	},
	{
		"name": "org.xfce.Thunar",
		"path": "/org/xfce/FileManager",
		"methods": {
			"BulkRename": {
				"input": "sasbss",
				"output": ""
			},
			"Terminate": {
				"input": "",
				"output": ""
			}
		},
		"xml": "<interface name=\"org.xfce.Thunar\">\n  <annotation name=\"org.gtk.GDBus.C.Name\" value=\"DBusThunar\" />\n  <method name=\"BulkRename\">\n    <arg direction=\"in\" name=\"working_directory\" type=\"s\" />\n    <arg direction=\"in\" name=\"filenames\" type=\"as\" />\n    <arg direction=\"in\" name=\"standalone\" type=\"b\" />\n    <arg direction=\"in\" name=\"display\" type=\"s\" />\n    <arg direction=\"in\" name=\"startup_id\" type=\"s\" />\n  </method>\n  <method name=\"Terminate\">\n    </method>\n</interface>"
	},
	{
		"name": "org.freedesktop.FileManager1",
		"path": "/org/freedesktop/FileManager1",
		"methods": {
			"ShowFolders": {
				"input": "ass",
				"output": ""
			},
			"ShowItems": {
				"input": "ass",
				"output": ""
			},
			"ShowItemProperties": {
				"input": "ass",
				"output": ""
			}
		},
		"xml": "<interface name=\"org.freedesktop.FileManager1\">\n  <method name=\"ShowFolders\">\n    <arg direction=\"in\" name=\"URIs\" type=\"as\" />\n    <arg direction=\"in\" name=\"StartupId\" type=\"s\" />\n  </method>\n  <method name=\"ShowItems\">\n    <arg direction=\"in\" name=\"URIs\" type=\"as\" />\n    <arg direction=\"in\" name=\"StartupId\" type=\"s\" />\n  </method>\n  <method name=\"ShowItemProperties\">\n    <arg direction=\"in\" name=\"URIs\" type=\"as\" />\n    <arg direction=\"in\" name=\"StartupId\" type=\"s\" />\n  </method>\n</interface>"
	}
] as const;

// Upstream application.c owns FileManager and FileManager1 in addition to
// org.xfce.Thunar. org.xfce.Trash is normally an interface on FileManager;
// the native port additionally owns that well-known name by request.
export const busNames = ['org.xfce.FileManager', 'org.xfce.Thunar', 'org.xfce.Trash', 'org.freedesktop.FileManager1'] as const;
export type InterfaceName = typeof interfaces[number]['name'];
type InterfaceMethods<I extends InterfaceName> = Extract<typeof interfaces[number], { name: I }>['methods'];
type Handler = (args: unknown[]) => Promise<unknown[]> | unknown[];
export type ThunarDBusHandlers = { [I in InterfaceName]: { [M in keyof InterfaceMethods<I>]: Handler } };

const introspectable = 'org.freedesktop.DBus.Introspectable';
const peerInterface = 'org.freedesktop.DBus.Peer';
const properties = 'org.freedesktop.DBus.Properties';
const unknownMethod = 'org.freedesktop.DBus.Error.UnknownMethod';
const invalidArgs = 'org.freedesktop.DBus.Error.InvalidArgs';
const failed = 'org.freedesktop.DBus.Error.Failed';
const standardXml = [
	'<interface name="' + introspectable + '"><method name="Introspect"><arg type="s" name="xml_data" direction="out"/></method></interface>',
	'<interface name="' + peerInterface + '"><method name="Ping"/><method name="GetMachineId"><arg type="s" name="machine_uuid" direction="out"/></method></interface>',
	'<interface name="' + properties + '"><method name="Get"><arg type="s" name="interface_name" direction="in"/><arg type="s" name="property_name" direction="in"/><arg type="v" name="value" direction="out"/></method><method name="GetAll"><arg type="s" name="interface_name" direction="in"/><arg type="a{sv}" name="properties" direction="out"/></method><method name="Set"><arg type="s" name="interface_name" direction="in"/><arg type="s" name="property_name" direction="in"/><arg type="v" name="value" direction="in"/></method><signal name="PropertiesChanged"><arg type="s" name="interface_name"/><arg type="a{sv}" name="changed_properties"/><arg type="as" name="invalidated_properties"/></signal></interface>',
];
export function introspectionXml(path: string): string {
	const children = interfaces.filter(i => i.path === path);
	if (!children.length) throw Error('Unknown Thunar object path: ' + path);
	return '<node>\n' + [...standardXml, ...children.map(i => i.xml)].join('\n') + '\n</node>';
}

export class ThunarDBusError extends Error {
	readonly dbusName: string;
	constructor(dbusName: string, message: string) { super(message); this.dbusName = dbusName; }
}

export interface ThunarDBusService {
	trashBinChanged(): void;
	dispose(): Promise<void>;
}

export async function exportOnConnection(
	peer: DBusPeer,
	readBody: (message: DBusMessage) => unknown[],
	handlers: ThunarDBusHandlers,
	machineId: () => Promise<string>,
): Promise<ThunarDBusService> {
	// All-or-nothing interface export. Do not replace a working wasm daemon with
	// missing handlers, even if a method is not used by xfdesktop today.
	const methods = new Map<string, { input: string; output: string; invoke: Handler }>();
	for (const i of interfaces) {
		for (const [member, spec] of Object.entries(i.methods)) {
			const map = handlers[i.name] as Record<string, Handler> | undefined;
			if (!map || !Object.hasOwn(map, member) || typeof map[member] !== 'function') throw Error('Missing Thunar handler ' + i.name + '.' + member);
			methods.set(i.name + '.' + member, { ...spec, invoke: args => map[member](args) });
		}
	}
	let ready = false;
	let disposed = false;
	const dispatch = async (message: DBusMessage) => {
		if (message.type !== 1 || disposed) return;
		const field = (id: number) => message.fields.get(id)?.value;
		const path = String(field(1));
		const iface = field(2);
		const member = String(field(3));
		const signature = field(8) ?? '';
		const respond = (sig: string, values: unknown[], error?: string) => {
			if (!disposed && !(message.flags & 1)) peer.reply(message, sig, values, error);
		};
		try {
			const local = interfaces.filter(i => i.path === path);
			if (!local.length) throw new ThunarDBusError(unknownMethod, 'Unknown object path ' + path);
			if (!ready) throw new ThunarDBusError(failed, 'Thunar is not ready');
			if (iface === introspectable && member === 'Introspect') {
				if (signature !== '') throw new ThunarDBusError(invalidArgs, 'Expected empty signature');
				respond('s', [introspectionXml(path)]); return;
			}
			if (iface === peerInterface && (member === 'Ping' || member === 'GetMachineId')) {
				if (signature !== '') throw new ThunarDBusError(invalidArgs, 'Expected empty signature');
				if (member === 'Ping') respond('', []);
				else respond('s', [await machineId()]);
				return;
			}
			if (iface === properties && ['Get','GetAll','Set'].includes(member)) {
				const expected = member === 'Get' ? 'ss' : member === 'Set' ? 'ssv' : 's';
				if (signature !== expected) throw new ThunarDBusError(invalidArgs, 'Expected ' + expected);
				const [name, property] = readBody(message);
				if (!local.some(i => i.name === name)) throw new ThunarDBusError(invalidArgs, 'No such interface ' + name);
				if (member === 'GetAll') respond('a{sv}', [[]]);
				else throw new ThunarDBusError(invalidArgs, 'No such property ' + property);
				return;
			}
			const candidates = local.filter(i => (iface === undefined || iface === i.name) && Object.hasOwn(i.methods, member));
			if (candidates.length !== 1) throw new ThunarDBusError(unknownMethod, 'Unknown method ' + member);
			const method = methods.get(candidates[0].name + '.' + member)!;
			if (signature !== method.input) throw new ThunarDBusError(invalidArgs, 'Expected ' + method.input);
			const output = await method.invoke(readBody(message));
			respond(method.output, output);
		} catch (error) {
			respond('s', [error instanceof Error ? error.message : String(error)], error instanceof ThunarDBusError ? error.dbusName : failed);
		}
	};
	const disconnect = peer.onMessage(message => { void dispatch(message).catch(console.error); });
	const acquired: string[] = [];
	const release = async () => {
		for (const name of acquired.splice(0).reverse()) {
			await peer.busCall('ReleaseName', 's', [name]).catch(() => undefined);
		}
	};
	try {
		for (const name of busNames) {
			const [result] = await peer.busCall('RequestName', 'su', [name, 4]); // DO_NOT_QUEUE
			if (result !== 1 && result !== 4) throw Error('Cannot own ' + name);
			acquired.push(name);
		}
		ready = true;
	} catch (error) {
		disposed = true;
		disconnect();
		await release();
		peer.close();
		throw error;
	}
	return {
		trashBinChanged() {
			if (!disposed) peer.signal({path:'/org/xfce/FileManager',interface:'org.xfce.Trash',member:'TrashChanged',signature:'',values:[]});
		},
		async dispose() {
			if (disposed) return;
			disposed = true;
			disconnect();
			try { await release(); } finally { peer.close(); }
		},
	};
}
