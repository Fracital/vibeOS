// Thunar 4.21.7 c5787ce8, thunar/thunar-dbus-service.c (every method handler in
// source order, connect_trash_bin, parse_uri_and_display, transfer_files and
// export_on_connection), thunar-dbus-service-infos.xml and
// thunar-dbus-freedesktop-interfaces.xml.
// Copyright (c) 2006 Benedikt Meurer <benny@xfce.org>
// Copyright (c) 2009-2010 Jannis Pohlmann <jannis@xfce.org>
// Copyright (c) 2010 Daniel Morales <daniel@daniel.com.uy>
// Copyright (c) 2019 Andre Miranda <andreldm@xfce.org>
// GPL-2.0-or-later; see THUNAR.LICENSE.
// The four gdbus-codegen skeletons are exported on the application's own
// session bus connection from GApplication::dbus_register (exportOnBus).
// A GError reply carries the name g_dbus_error_encode_gerror gives it.
// exportOnConnection is the older peer-level dispatcher, kept for its tests.
import type { DBusMessage, DBusPeer } from '../../vgtk/platform/nativePorts';
import type { Bus, BusHandler } from '../../vgtk/platform/types';
import type { ThunarFile } from './thunar-file';

// a GError as thunar-file.ts's GioError carries it (domain quark string and
// enum name); this module keeps no runtime imports for its peer-level tests
interface GErrorLike { readonly domain: string; readonly code: string; readonly message: string }
class GError extends Error implements GErrorLike {
	readonly code: string;
	readonly domain: string;
	constructor(code: string, message: string, domain: string) { super(message); this.code = code; this.domain = domain; }
}
const isGError = (error: unknown): error is GErrorLike =>
	error instanceof Error && typeof (error as Partial<GErrorLike>).domain === 'string' && typeof (error as Partial<GErrorLike>).code === 'string';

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
// org.xfce.Thunar. org.xfce.Trash is an interface on FileManager, not a bus name.
export const busNames = ['org.xfce.FileManager', 'org.xfce.Thunar', 'org.freedesktop.FileManager1'] as const;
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

// the bus replies with error.name when it is a D-Bus error name
export class ThunarDBusError extends Error {
	readonly dbusName: string;
	constructor(dbusName: string, message: string) { super(message); this.dbusName = dbusName; this.name = dbusName; }
}

export interface ThunarPeerService {
	trashBinChanged(): void;
	dispose(): Promise<void>;
}

export async function exportOnConnection(
	peer: DBusPeer,
	readBody: (message: DBusMessage) => unknown[],
	handlers: ThunarDBusHandlers,
	machineId: () => Promise<string>,
): Promise<ThunarPeerService> {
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

// GIOErrorEnum, GFileError, GShellError and GKeyFileError in enum order: no
// D-Bus name is registered for them, so the reply carries Code<n>
const errorDomains: Record<string, readonly string[]> = {
	'g-io-error-quark': ['FAILED', 'NOT_FOUND', 'EXISTS', 'IS_DIRECTORY', 'NOT_DIRECTORY', 'NOT_EMPTY', 'NOT_REGULAR_FILE',
		'NOT_SYMBOLIC_LINK', 'NOT_MOUNTABLE_FILE', 'FILENAME_TOO_LONG', 'INVALID_FILENAME', 'TOO_MANY_LINKS', 'NO_SPACE',
		'INVALID_ARGUMENT', 'PERMISSION_DENIED', 'NOT_SUPPORTED', 'NOT_MOUNTED', 'ALREADY_MOUNTED', 'CLOSED', 'CANCELLED',
		'PENDING', 'READ_ONLY', 'CANT_CREATE_BACKUP', 'WRONG_ETAG', 'TIMED_OUT', 'WOULD_RECURSE', 'BUSY', 'WOULD_BLOCK',
		'HOST_NOT_FOUND', 'WOULD_MERGE', 'FAILED_HANDLED', 'TOO_MANY_OPEN_FILES', 'NOT_INITIALIZED', 'ADDRESS_IN_USE',
		'PARTIAL_INPUT', 'INVALID_DATA', 'DBUS_ERROR', 'HOST_UNREACHABLE', 'NETWORK_UNREACHABLE', 'CONNECTION_REFUSED',
		'PROXY_FAILED', 'PROXY_AUTH_FAILED', 'PROXY_NEED_AUTH', 'PROXY_NOT_ALLOWED', 'BROKEN_PIPE', 'NOT_CONNECTED',
		'MESSAGE_TOO_LARGE', 'NO_SUCH_DEVICE', 'DESTINATION_UNSET'],
	'g-file-error-quark': ['EXIST', 'ISDIR', 'ACCES', 'NAMETOOLONG', 'NOENT', 'NOTDIR', 'NXIO', 'NODEV', 'ROFS', 'TXTBSY',
		'FAULT', 'LOOP', 'NOSPC', 'NOMEM', 'MFILE', 'NFILE', 'BADF', 'INVAL', 'PIPE', 'AGAIN', 'INTR', 'IO', 'PERM', 'NOSYS', 'FAILED'],
	'g-shell-error-quark': ['BAD_QUOTING', 'EMPTY_STRING', 'FAILED'],
	// GSpawnError
	'g-exec-error-quark': ['FORK', 'READ', 'CHDIR', 'ACCES', 'PERM', 'TOO_BIG', 'NOEXEC', 'NAMETOOLONG', 'NOENT', 'NOMEM',
		'NOTDIR', 'LOOP', 'TXTBUSY', 'IO', 'NFILE', 'MFILE', 'INVAL', 'ISDIR', 'LIBBAD', 'FAILED'],
	'g-key-file-error-quark': ['UNKNOWN_ENCODING', 'PARSE', 'NOT_FOUND', 'KEY_NOT_FOUND', 'GROUP_NOT_FOUND', 'INVALID_VALUE'],
};
// g_dbus_error_encode_gerror for an unregistered domain
export function unmappedErrorName(domain: string, code: number): string {
	let name = 'org.gtk.GDBus.UnmappedGError.Quark._';
	for (const c of domain) name += /[A-Za-z0-9]/.test(c) ? c : '_' + c.charCodeAt(0).toString(16).padStart(2, '0');
	return name + '.Code' + code;
}
// g_dbus_method_invocation_take_error: the GError message is sent unchanged
export function toDBusError(error: unknown): Error {
	if (error instanceof ThunarDBusError) return error;
	if (isGError(error)) {
		const code = errorDomains[error.domain]?.indexOf(error.code) ?? -1;
		if (code >= 0) return new ThunarDBusError(unmappedErrorName(error.domain, code), error.message);
	}
	// GDBusError and remote errors already carry their D-Bus name
	if (error instanceof Error && /^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)+$/.test(error.name)) return error;
	return new ThunarDBusError(failed, error instanceof Error ? error.message : String(error));
}
const invalid = (message: string) => new GError('INVAL', message, 'g-file-error-quark');

// thunar_dbus_service_export_on_connection: export either all or nothing
export interface ThunarBusService {
	trashBinChanged(): void;
	dispose(): void;
}
export function exportOnBus(bus: Bus, handlers: ThunarDBusHandlers): ThunarBusService {
	const unexports: (() => void)[] = [];
	const unexportAll = () => { for (const unexport of unexports.splice(0).reverse()) unexport(); };
	try {
		for (const i of interfaces) {
			const map = handlers[i.name] as Record<string, Handler> | undefined;
			const methods: Record<string, { inSignature: string; outSignature: string }> = {};
			const exported: Record<string, BusHandler> = {};
			for (const [member, spec] of Object.entries(i.methods)) {
				const handler = map && Object.hasOwn(map, member) ? map[member] : undefined;
				if (typeof handler !== 'function') throw Error('Missing Thunar handler ' + i.name + '.' + member);
				methods[member] = { inSignature: spec.input, outSignature: spec.output };
				exported[member] = async args => {
					try { return await handler(args); } catch (error) { throw toDBusError(error); }
				};
			}
			unexports.push(bus.exportObject(i.path, i.name, exported, { methods, introspectionXml: i.xml }));
		}
	} catch (error) { unexportAll(); throw error; }
	let disposed = false;
	return {
		// thunar_dbus_trash_emit_trash_changed
		trashBinChanged() { if (!disposed) bus.emitSignal('/org/xfce/FileManager', 'org.xfce.Trash', 'TrashChanged', '', []); },
		dispose() { if (disposed) return; disposed = true; unexportAll(); },
	};
}

// What the handlers call on ThunarApplication and the GIO and GDK helpers.
// Each method mirrors the C function named in its comment.
export interface ThunarScreen { readonly displayName: string }
export interface ThunarDBusWindow { showAndSelectFiles(uris: readonly string[]): void | Promise<void> }
export interface ThunarDBusApplication {
	// thunar_gdk_screen_open; throws G_FILE_ERROR_FAILED
	screenOpen(display: string): ThunarScreen;
	// gdk_screen_get_default
	defaultScreen(): ThunarScreen;
	// g_get_current_dir of this process
	currentDir(): string;
	// g_chdir as thunar_util_change_working_directory uses it: the directory
	// relative names resolve against afterwards, or null when it fails
	changeWorkingDirectory(directory: string): Promise<string | null>;
	// g_file_new_for_commandline_arg relative to cwd, as a path or URI
	commandlineArg(arg: string, cwd: string): string;
	// thunar_file_get
	fileGet(location: string): Promise<ThunarFile>;
	// thunar_file_watch and the "changed" signal, for connect_trash_bin
	watchFile(file: ThunarFile, changed: () => void): () => void;
	openWindow(directory: ThunarFile, screen: ThunarScreen, startupId: string | null, forceNewWindow: boolean): Promise<ThunarDBusWindow>;
	// thunar_file_launch and thunar_file_execute
	fileLaunch(file: ThunarFile, screen: ThunarScreen, startupId: string | null): Promise<void>;
	fileExecute(file: ThunarFile, workingDirectory: string | null, screen: ThunarScreen, inTerminal: boolean, files: readonly string[], startupId: string | null): Promise<void>;
	processFilenames(workingDirectory: string, filenames: readonly string[], screen: ThunarScreen, startupId: string | null, action: 'launch' | 'select'): Promise<void>;
	bulkRename(workingDirectory: string, filenames: readonly string[], standalone: boolean, screen: ThunarScreen, startupId: string | null): Promise<void>;
	// thunar_show_chooser_dialog, the properties and preferences dialogs
	showChooserDialog(screen: ThunarScreen, file: ThunarFile, open: boolean, preselectDefaultCheckbox: boolean, startupId: string | null): Promise<void>;
	showPropertiesDialog(screen: ThunarScreen, files: readonly ThunarFile[], startupId: string | null): Promise<void>;
	showPreferencesDialog(screen: ThunarScreen, startupId: string | null): Promise<void>;
	renameFile(file: ThunarFile, screen: ThunarScreen, startupId: string | null): Promise<void>;
	createFile(parentDirectory: ThunarFile, contentType: string, screen: ThunarScreen, startupId: string | null): Promise<void>;
	createFileFromTemplate(parentDirectory: ThunarFile, templateFile: ThunarFile, screen: ThunarScreen, startupId: string | null): Promise<void>;
	copyTo(screen: ThunarScreen, sources: readonly string[], targets: readonly string[]): Promise<void>;
	copyInto(screen: ThunarScreen, sources: readonly string[], target: string): Promise<void>;
	moveInto(screen: ThunarScreen, sources: readonly string[], target: string): Promise<void>;
	linkInto(screen: ThunarScreen, sources: readonly string[], target: string): Promise<void>;
	unlinkFiles(screen: ThunarScreen, files: readonly ThunarFile[]): Promise<void>;
	trashFiles(screen: ThunarScreen, files: readonly ThunarFile[]): Promise<void>;
	emptyTrash(screen: ThunarScreen, startupId: string | null): Promise<void>;
	// g_application_quit
	quit(): void;
}

// ThunarDBusTransferMode
const transferMode = { copyTo: 0, copyInto: 1, moveInto: 2, linkInto: 3 } as const;
type TransferMode = typeof transferMode[keyof typeof transferMode];
const strv = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : [];
const hasScheme = (value: string) => /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value);

// ThunarDBusService: the method handlers of the four skeletons
export class ThunarDBusService {
	private readonly app: ThunarDBusApplication;
	private trashBin: ThunarFile | null = null;
	private unwatchTrashBin: (() => void) | undefined;
	private exported: ThunarBusService | undefined;
	constructor(app: ThunarDBusApplication) { this.app = app; }

	// thunar_dbus_service_finalize
	dispose(): void {
		this.exported?.dispose(); this.exported = undefined;
		this.unwatchTrashBin?.(); this.unwatchTrashBin = undefined;
		this.trashBin = null;
	}

	// thunar_dbus_service_connect_trash_bin
	private async connectTrashBin(): Promise<ThunarFile> {
		if (this.trashBin === null) {
			// thunar_g_file_new_for_trash; without GVfs thunar_file_get fails here
			const trashBin = await this.app.fileGet('trash:///');
			this.trashBin = trashBin;
			this.unwatchTrashBin = this.app.watchFile(trashBin, () => this.trashBinChanged(trashBin));
		}
		return this.trashBin;
	}

	// thunar_dbus_service_parse_uri_and_display
	private async parseUriAndDisplay(uri: string, display: string): Promise<{ file: ThunarFile; screen: ThunarScreen }> {
		const screen = this.app.screenOpen(display);
		const file = await this.fileGetForUri(uri);
		return { file, screen };
	}

	// thunar_file_get_for_uri: g_file_new_for_commandline_arg, then thunar_file_get
	private fileGetForUri(uri: string): Promise<ThunarFile> {
		return this.app.fileGet(this.app.commandlineArg(uri, this.app.currentDir()));
	}

	// thunar_dbus_service_trash_bin_changed
	private trashBinChanged(trashBin: ThunarFile): void {
		if (this.trashBin !== trashBin) return;
		this.exported?.trashBinChanged();
	}

	async displayAppChooserDialog(uri: string, open: boolean, preselectDefaultCheckbox: boolean, display: string, startupId: string): Promise<void> {
		const { file, screen } = await this.parseUriAndDisplay(uri, display);
		await this.app.showChooserDialog(screen, file, open, preselectDefaultCheckbox, startupId);
	}

	async displayFolder(uri: string, display: string, startupId: string): Promise<void> {
		let parsed: { file: ThunarFile; screen: ThunarScreen };
		// the handler returns FALSE on a parse error, which leaves the call to
		// the generated skeleton: it answers UnknownMethod and drops the GError
		try { parsed = await this.parseUriAndDisplay(uri, display); }
		catch { throw new ThunarDBusError(unknownMethod, 'Method DisplayFolder is not implemented on interface org.xfce.FileManager'); }
		await this.app.openWindow(parsed.file, parsed.screen, startupId, false);
	}

	async displayFolderAndSelect(uri: string, filename: string, display: string, startupId: string): Promise<void> {
		// verify that filename is valid
		if (!filename || filename.includes('/')) throw invalid('Invalid filename "' + filename + '"');
		const { file: folder, screen } = await this.parseUriAndDisplay(uri, display);
		const window = await this.app.openWindow(folder, screen, startupId, false);
		// g_file_resolve_relative_path (folder, filename)
		const child = folder.path !== null ? pathUri(folder.path + '/' + filename) : folder.uri.replace(/\/+$/, '') + '/' + encodeURIComponent(filename);
		await window.showAndSelectFiles([child]);
	}

	async displayFileProperties(uri: string, display: string, startupId: string): Promise<void> {
		const { file, screen } = await this.parseUriAndDisplay(uri, display);
		await this.app.showPropertiesDialog(screen, [file], startupId);
	}

	async launch(uri: string, display: string, startupId: string): Promise<void> {
		const { file, screen } = await this.parseUriAndDisplay(uri, display);
		await this.app.fileLaunch(file, screen, startupId);
	}

	async execute(workingDirectory: string, uri: string, files: readonly string[], display: string, startupId: string): Promise<void> {
		const { file, screen } = await this.parseUriAndDisplay(uri, display);
		// relative file names resolve in the working directory when g_chdir
		// into it succeeds, else in the current directory
		let base = this.app.currentDir();
		if (workingDirectory) base = await this.app.changeWorkingDirectory(workingDirectory) ?? base;
		const fileList = files.map(name => this.app.commandlineArg(name, base));
		const workingDir = this.app.commandlineArg(workingDirectory, this.app.currentDir());
		await this.app.fileExecute(file, workingDir, screen, false, fileList, startupId);
	}

	async displayPreferencesDialog(display: string, startupId: string): Promise<void> {
		const screen = this.app.screenOpen(display);
		await this.app.showPreferencesDialog(screen, startupId);
	}

	async displayTrash(display: string, startupId: string): Promise<void> {
		const trashBin = await this.connectTrashBin();
		const screen = this.app.screenOpen(display);
		await this.app.openWindow(trashBin, screen, startupId, false);
	}

	async emptyTrash(display: string, startupId: string): Promise<void> {
		const screen = this.app.screenOpen(display);
		await this.app.emptyTrash(screen, startupId);
	}

	async moveToTrash(filenames: readonly string[], display: string, _startupId: string): Promise<void> {
		const screen = this.app.screenOpen(display);
		const fileList: ThunarFile[] = [];
		// D-Bus strings are UTF-8, which is also the guest filename encoding
		for (const filename of filenames) fileList.push(await this.app.fileGet(this.app.commandlineArg(filename, this.app.currentDir())));
		await this.app.trashFiles(screen, fileList);
	}

	async queryTrash(): Promise<boolean> {
		const trashBin = await this.connectTrashBin();
		// check whether the trash bin is not empty
		return trashBin.getTrashItemCount() > 0;
	}

	async bulkRename(workingDirectory: string, filenames: readonly string[], standalone: boolean, display: string, startupId: string): Promise<void> {
		const cwd = workingDirectory ? workingDirectory : this.app.currentDir();
		const screen = this.app.screenOpen(display);
		await this.app.bulkRename(cwd, filenames, standalone, screen, startupId);
	}

	async launchFiles(workingDirectory: string, filenames: readonly string[], display: string, startupId: string): Promise<void> {
		if (!workingDirectory.startsWith('/')) throw invalid('The working directory must be an absolute path');
		if (!filenames.length) throw invalid('At least one filename must be specified');
		const screen = this.app.screenOpen(display);
		await this.app.processFilenames(workingDirectory, filenames, screen, startupId, 'launch');
	}

	async renameFile(uri: string, display: string, startupId: string): Promise<void> {
		const { file, screen } = await this.parseUriAndDisplay(uri, display);
		await this.app.renameFile(file, screen, startupId);
	}

	async createFile(parentDirectory: string, contentType: string, display: string, startupId: string): Promise<void> {
		const { file, screen } = await this.parseUriAndDisplay(parentDirectory, display);
		// fall back to plain text file if no content type is provided
		await this.app.createFile(file, contentType || 'text/plain', screen, startupId);
	}

	async createFileFromTemplate(parentDirectory: string, templateUri: string, display: string, startupId: string): Promise<void> {
		const { file, screen } = await this.parseUriAndDisplay(parentDirectory, display);
		const templateFile = await this.fileGetForUri(templateUri);
		await this.app.createFileFromTemplate(file, templateFile, screen, startupId);
	}

	// thunar_dbus_service_transfer_files
	private async transferFiles(mode: TransferMode, workingDirectory: string, sourceFilenames: readonly string[], targetFilenames: readonly string[], display: string): Promise<void> {
		if (!sourceFilenames.length) throw invalid('At least one source filename must be specified');
		if (mode === transferMode.copyTo) {
			if (sourceFilenames.length !== targetFilenames.length) throw invalid('The number of source and target filenames must be the same');
		} else if (targetFilenames[0] === undefined) throw invalid('A destination directory must be specified');
		const screen = this.app.screenOpen(display);
		let base = this.app.currentDir();
		if (workingDirectory) base = await this.app.changeWorkingDirectory(workingDirectory) ?? base;
		const sources = sourceFilenames.map(name => this.app.commandlineArg(name, base));
		const targets = targetFilenames.map(name => this.app.commandlineArg(name, base));
		switch (mode) {
			case transferMode.copyTo: await this.app.copyTo(screen, sources, targets); break;
			case transferMode.copyInto: await this.app.copyInto(screen, sources, targets[0]); break;
			case transferMode.moveInto: await this.app.moveInto(screen, sources, targets[0]); break;
			case transferMode.linkInto: await this.app.linkInto(screen, sources, targets[0]); break;
		}
	}

	copyTo(workingDirectory: string, sources: readonly string[], targets: readonly string[], display: string, _startupId: string): Promise<void> {
		return this.transferFiles(transferMode.copyTo, workingDirectory, sources, targets, display);
	}
	copyInto(workingDirectory: string, sources: readonly string[], target: string, display: string, _startupId: string): Promise<void> {
		return this.transferFiles(transferMode.copyInto, workingDirectory, sources, [target], display);
	}
	moveInto(workingDirectory: string, sources: readonly string[], target: string, display: string, _startupId: string): Promise<void> {
		return this.transferFiles(transferMode.moveInto, workingDirectory, sources, [target], display);
	}
	linkInto(workingDirectory: string, sources: readonly string[], target: string, display: string, _startupId: string): Promise<void> {
		return this.transferFiles(transferMode.linkInto, workingDirectory, sources, [target], display);
	}

	async unlinkFiles(workingDirectory: string, filenames: readonly string[], display: string, _startupId: string): Promise<void> {
		if (!filenames.length) throw invalid('At least one filename must be specified');
		const screen = this.app.screenOpen(display);
		let base = this.app.currentDir();
		if (workingDirectory) base = await this.app.changeWorkingDirectory(workingDirectory) ?? base;
		const fileList: ThunarFile[] = [];
		for (const filename of filenames) fileList.push(await this.app.fileGet(this.app.commandlineArg(filename, base)));
		if (fileList.length) await this.app.unlinkFiles(screen, fileList);
	}

	terminate(): void {
		// leave the Gtk main loop as soon as possible; we cannot fail
		this.app.quit();
	}

	async showFolders(uris: readonly string[], startupId: string): Promise<void> {
		const screen = this.app.defaultScreen();
		for (const uri of uris) {
			// g_file_new_for_uri: a string without a scheme is no URI to GIO
			const file = hasScheme(uri) ? await this.app.fileGet(uri).catch(() => null) : null;
			if (file === null) continue;
			if (file.isDirectory()) await this.app.openWindow(file, screen, startupId, false);
		}
	}

	async showItems(uris: readonly string[], startupId: string): Promise<void> {
		const screen = this.app.defaultScreen();
		// the first GError answers the call; the remaining URIs still open
		let firstError: unknown;
		for (const uri of uris) {
			let file: ThunarFile;
			try { file = await this.fileGetForUri(uri); }
			catch (error) { firstError ??= error; continue; }
			const parent = file.getParentLocation();
			const folder = parent === null ? null : await this.app.fileGet(parent.path ?? parent.uri).catch(() => null);
			if (folder === null) continue;
			const window = await this.app.openWindow(folder, screen, startupId, false);
			await window.showAndSelectFiles([file.uri]);
		}
		if (firstError !== undefined) throw firstError;
	}

	async showItemProperties(uris: readonly string[], startupId: string): Promise<void> {
		const screen = this.app.defaultScreen();
		const files: ThunarFile[] = [];
		for (const uri of uris) {
			const file = hasScheme(uri) ? await this.app.fileGet(uri).catch(() => null) : null;
			if (file !== null) files.push(file);
		}
		if (files.length) await this.app.showPropertiesDialog(screen, files, startupId);
	}

	// thunar_dbus_service_init: the handle-* signal connections
	handlers(): ThunarDBusHandlers {
		const s = String, b = (value: unknown) => value === true;
		return {
			'org.xfce.FileManager': {
				DisplayApplicationChooserDialog: async ([uri, open, preselect, display, id]) => { await this.displayAppChooserDialog(s(uri), b(open), b(preselect), s(display), s(id)); return []; },
				DisplayFolder: async ([uri, display, id]) => { await this.displayFolder(s(uri), s(display), s(id)); return []; },
				DisplayFolderAndSelect: async ([uri, filename, display, id]) => { await this.displayFolderAndSelect(s(uri), s(filename), s(display), s(id)); return []; },
				DisplayFileProperties: async ([uri, display, id]) => { await this.displayFileProperties(s(uri), s(display), s(id)); return []; },
				Launch: async ([uri, display, id]) => { await this.launch(s(uri), s(display), s(id)); return []; },
				Execute: async ([wd, uri, files, display, id]) => { await this.execute(s(wd), s(uri), strv(files), s(display), s(id)); return []; },
				DisplayPreferencesDialog: async ([display, id]) => { await this.displayPreferencesDialog(s(display), s(id)); return []; },
				CopyTo: async ([wd, sources, targets, display, id]) => { await this.copyTo(s(wd), strv(sources), strv(targets), s(display), s(id)); return []; },
				CopyInto: async ([wd, sources, target, display, id]) => { await this.copyInto(s(wd), strv(sources), s(target), s(display), s(id)); return []; },
				MoveInto: async ([wd, sources, target, display, id]) => { await this.moveInto(s(wd), strv(sources), s(target), s(display), s(id)); return []; },
				LinkInto: async ([wd, sources, target, display, id]) => { await this.linkInto(s(wd), strv(sources), s(target), s(display), s(id)); return []; },
				UnlinkFiles: async ([wd, files, display, id]) => { await this.unlinkFiles(s(wd), strv(files), s(display), s(id)); return []; },
				LaunchFiles: async ([wd, files, display, id]) => { await this.launchFiles(s(wd), strv(files), s(display), s(id)); return []; },
				RenameFile: async ([uri, display, id]) => { await this.renameFile(s(uri), s(display), s(id)); return []; },
				CreateFile: async ([parent, type, display, id]) => { await this.createFile(s(parent), s(type), s(display), s(id)); return []; },
				CreateFileFromTemplate: async ([parent, template, display, id]) => { await this.createFileFromTemplate(s(parent), s(template), s(display), s(id)); return []; },
			},
			'org.xfce.Trash': {
				DisplayTrash: async ([display, id]) => { await this.displayTrash(s(display), s(id)); return []; },
				EmptyTrash: async ([display, id]) => { await this.emptyTrash(s(display), s(id)); return []; },
				MoveToTrash: async ([files, display, id]) => { await this.moveToTrash(strv(files), s(display), s(id)); return []; },
				QueryTrash: async () => [await this.queryTrash()],
			},
			'org.xfce.Thunar': {
				BulkRename: async ([wd, files, standalone, display, id]) => { await this.bulkRename(s(wd), strv(files), b(standalone), s(display), s(id)); return []; },
				Terminate: () => { this.terminate(); return []; },
			},
			'org.freedesktop.FileManager1': {
				ShowFolders: async ([uris, id]) => { await this.showFolders(strv(uris), s(id)); return []; },
				ShowItems: async ([uris, id]) => { await this.showItems(strv(uris), s(id)); return []; },
				ShowItemProperties: async ([uris, id]) => { await this.showItemProperties(strv(uris), s(id)); return []; },
			},
		};
	}

	// thunar_dbus_service_export_on_connection
	exportOnConnection(bus: Bus): void {
		if (this.exported) return;
		this.exported = exportOnBus(bus, this.handlers());
	}
}
// g_file_new_for_path canonicalizes, then g_file_get_uri escapes each segment
function pathUri(path: string): string {
	const components: string[] = [];
	for (const component of path.split('/')) {
		if (!component || component === '.') continue;
		if (component === '..') components.pop();
		else components.push(component);
	}
	return 'file:///' + components.map(encodeURIComponent).join('/');
}
