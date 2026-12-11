// NT Object Manager,
// hierarchical object namespace, per-process handle tables,
// drive-letter path translator, and Wine/LiberNT prefix bootstrap.

import {
	NtStatus,
	type NtFsLike,
	type NtHandle,
	type NtObjectType,
	type NtStatusCode,
} from './types';

export const DEFAULT_WINE_PREFIX = '/home/user/.wine';

export const NtExecutiveStatus = {
	...NtStatus,
	STATUS_OBJECT_NAME_EXISTS: 0x40000000,
	STATUS_NO_MORE_ENTRIES: 0x8000001a,
	STATUS_OBJECT_TYPE_MISMATCH: 0xc0000024,
	STATUS_PORT_DISCONNECTED: 0xc0000037,
	STATUS_PORT_CONNECTION_REFUSED: 0xc0000041,
	STATUS_INVALID_PORT_HANDLE: 0xc0000042,
	STATUS_HANDLE_NOT_CLOSABLE: 0xc0000235,
	STATUS_LPC_REPLY_LOST: 0xc0000253,
	STATUS_TOO_MANY_LINKS: 0xc0000265,
} as const;

export type NtExecutiveStatusCode =
	| NtStatusCode
	| (typeof NtExecutiveStatus)[keyof typeof NtExecutiveStatus];

export const NtObjectAttributes = {
	OBJ_INHERIT: 0x00000002,
	OBJ_PERMANENT: 0x00000010,
	OBJ_EXCLUSIVE: 0x00000020,
	OBJ_CASE_INSENSITIVE: 0x00000040,
	OBJ_OPENIF: 0x00000080,
	OBJ_KERNEL_HANDLE: 0x00000200,
} as const;

export const DuplicateHandleOptions = {
	DUPLICATE_CLOSE_SOURCE: 0x00000001,
	DUPLICATE_SAME_ACCESS: 0x00000002,
	DUPLICATE_SAME_ATTRIBUTES: 0x00000004,
} as const;

export const MAX_SYMLINK_DEPTH = 16;

export type NtExecutiveObjectType =
	| 'Directory'
	| 'SymbolicLink'
	| 'Event'
	| 'Mutant'
	| 'Semaphore'
	| 'Section'
	| 'Port'
	| 'Process'
	| 'Thread'
	| 'Token'
	| 'Job'
	| 'Desktop'
	| 'WindowStation';

export type NtAnyObjectType = NtObjectType | NtExecutiveObjectType;

export interface NtSecurityDescriptor {
	ownerSid: string;
	groupSid?: string;
	dacl?: string;
}

export interface NtDirectoryObjectBody {
	children: Map<string, NtObjectHeader>;
}

export interface NtSymbolicLinkBody {
	target: string;
}

export interface NtObjectHeader<T = unknown> {
	id: number;
	type: NtAnyObjectType;
	name: string;
	fullPath: string | null;
	parent: NtObjectHeader<NtDirectoryObjectBody> | null;
	permanent: boolean;
	attributes: number;
	pointerCount: number;
	handleCount: number;
	createdAt: number;
	securityDescriptor?: NtSecurityDescriptor;
	body: T;
	onDelete?: (obj: NtObjectHeader<unknown>) => void;
}

export interface NtProcessHandleEntry<T = unknown> {
	handle: NtHandle;
	pid: number;
	object: NtObjectHeader<T>;
	accessMask: number;
	inherit: boolean;
	protectFromClose: boolean;
}

export interface NtResolveOptions {
	maxDepth?: number;
	followFinalSymlink?: boolean;
}

export interface NtResolveResult<T = unknown> {
	status: NtExecutiveStatusCode;
	object: NtObjectHeader<T> | null;
	resolvedPath: string;
	remainingPath: string;
	symlinksFollowed: number;
}

export interface NtCreateObjectOptions<T = unknown> {
	type: NtAnyObjectType;
	path?: string | null;
	body?: T;
	pid?: number;
	accessMask?: number;
	attributes?: number;
	permanent?: boolean;
	openIfExists?: boolean;
	securityDescriptor?: NtSecurityDescriptor;
	onDelete?: (obj: NtObjectHeader<T>) => void;
}

export interface NtOpenObjectOptions {
	expectedType?: NtAnyObjectType;
	pid?: number;
	accessMask?: number;
	attributes?: number;
	followFinalSymlink?: boolean;
	maxSymlinkDepth?: number;
}

export interface NtCreateSymbolicLinkOptions {
	pid?: number;
	accessMask?: number;
	attributes?: number;
	permanent?: boolean;
	openIfExists?: boolean;
}

export interface NtObjectOperationResult<T = unknown> {
	status: NtExecutiveStatusCode;
	handle: NtHandle;
	object: NtObjectHeader<T> | null;
	alreadyExisted?: boolean;
}

export interface NtDuplicateHandleOptions {
	desiredAccess?: number;
	inherit?: boolean;
	flags?: number;
	closeSource?: boolean;
	sameAccess?: boolean;
}

export interface NtDuplicateHandleResult {
	status: NtExecutiveStatusCode;
	handle: NtHandle;
}

export interface NtObjectQueryInfo {
	id: number;
	type: NtAnyObjectType;
	name: string;
	fullPath: string | null;
	handleCount: number;
	pointerCount: number;
	permanent: boolean;
	attributes: number;
	accessMask: number;
	createdAt: number;
	target?: string;
	childCount?: number;
}

export interface NtObjectDirectoryEntry {
	name: string;
	type: NtAnyObjectType;
	fullPath: string;
	target?: string;
}

export interface NtHandleEntry<T = unknown> {
	handle: NtHandle;
	type: NtAnyObjectType;
	refCount: number;
	accessMask: number;
	object: T;
	closed: boolean;
}

export class NtHandleTable {
	private nextHandle = 0x100;
	private readonly entries = new Map<NtHandle, NtHandleEntry>();

	allocate<T>(type: NtAnyObjectType, object: T, accessMask = 0): NtHandle {
		const handle = this.nextHandle;
		this.nextHandle += 4;
		this.entries.set(handle, {
			handle,
			type,
			refCount: 1,
			accessMask,
			object,
			closed: false,
		});
		return handle;
	}

	get<T>(handle: NtHandle, expectedType?: NtAnyObjectType): NtHandleEntry<T> | undefined {
		const entry = this.entries.get(handle);
		if (!entry || entry.closed) return undefined;
		if (expectedType && entry.type !== expectedType) return undefined;
		return entry as NtHandleEntry<T>;
	}

	addRef(handle: NtHandle): NtStatusCode {
		const entry = this.entries.get(handle);
		if (!entry || entry.closed) return NtStatus.STATUS_INVALID_HANDLE;
		entry.refCount += 1;
		return NtStatus.STATUS_SUCCESS;
	}

	close(handle: NtHandle): NtStatusCode {
		const entry = this.entries.get(handle);
		if (!entry || entry.closed) return NtStatus.STATUS_INVALID_HANDLE;
		entry.refCount -= 1;
		if (entry.refCount <= 0) {
			entry.closed = true;
			this.entries.delete(handle);
		}
		return NtStatus.STATUS_SUCCESS;
	}

	list(): NtHandleEntry[] {
		return [...this.entries.values()].filter((e) => !e.closed);
	}
}

export class NtProcessHandleTable {
	readonly pid: number;
	private nextHandle = 0x4;
	private readonly entries = new Map<NtHandle, NtProcessHandleEntry>();

	constructor(pid: number) {
		this.pid = pid;
	}

	allocate<T>(
		object: NtObjectHeader<T>,
		accessMask = 0,
		inherit = false,
		protectFromClose = false,
	): NtHandle {
		const handle = this.nextHandle;
		this.nextHandle += 4;
		this.entries.set(handle, {
			handle,
			pid: this.pid,
			object,
			accessMask,
			inherit,
			protectFromClose,
		});
		return handle;
	}

	get<T = unknown>(handle: NtHandle): NtProcessHandleEntry<T> | undefined {
		return this.entries.get(handle) as NtProcessHandleEntry<T> | undefined;
	}

	delete(handle: NtHandle): NtProcessHandleEntry | undefined {
		const entry = this.entries.get(handle);
		if (!entry) return undefined;
		this.entries.delete(handle);
		return entry;
	}

	list(): NtProcessHandleEntry[] {
		return [...this.entries.values()];
	}

	get size(): number {
		return this.entries.size;
	}
}

export function normalizePosixPath(path: string): string {
	const raw = path.replace(/\\/g, '/');
	const parts = raw.split('/');
	const out: string[] = [];
	for (const part of parts) {
		if (!part || part === '.') continue;
		if (part === '..') {
			out.pop();
		} else {
			out.push(part);
		}
	}
	return '/' + out.join('/');
}

export function normalizeNtPath(path: string): string {
	const trimmed = path.trim();
	if (!trimmed) return '\\';
	const unified = trimmed.replace(/\//g, '\\');
	const rawParts = unified.split('\\');
	const out: string[] = [];
	for (const part of rawParts) {
		if (!part || part === '.') continue;
		if (part === '..') {
			out.pop();
		} else {
			out.push(part);
		}
	}
	return '\\' + out.join('\\');
}

function splitNtParentAndName(ntPath: string): { parentPath: string; name: string } | null {
	const norm = normalizeNtPath(ntPath);
	if (norm === '\\') return null;
	const idx = norm.lastIndexOf('\\');
	const name = norm.slice(idx + 1);
	if (!name) return null;
	const parentPath = idx === 0 ? '\\' : norm.slice(0, idx);
	return { parentPath, name };
}

function joinNtPath(parentPath: string, childName: string): string {
	if (parentPath === '\\') return `\\${childName}`;
	return `${parentPath}\\${childName}`;
}

const PRESEEDED_DIRECTORIES = [
	'\\Device',
	'\\Device\\HarddiskVolume1',
	'\\??',
	'\\BaseNamedObjects',
	'\\Sessions',
	'\\Sessions\\0',
	'\\Sessions\\0\\BaseNamedObjects',
	'\\Sessions\\1',
	'\\Sessions\\1\\BaseNamedObjects',
	'\\RPC Control',
	'\\Windows',
	'\\KnownDlls',
	'\\KernelObjects',
] as const;

export class NtObjectManager {
	readonly prefix: string;
	private readonly drives = new Map<string, string>();
	readonly handles = new NtHandleTable();
	private bootstrapped = false;

	private nextObjectId = 1;
	private readonly root: NtObjectHeader<NtDirectoryObjectBody>;
	private readonly processTables = new Map<number, NtProcessHandleTable>();

	constructor(prefix = DEFAULT_WINE_PREFIX) {
		this.prefix = normalizePosixPath(prefix || DEFAULT_WINE_PREFIX);
		this.drives.set('C', `${this.prefix}/drive_c`);
		this.drives.set('Z', '/');

		this.root = this.allocateHeader<NtDirectoryObjectBody>({
			type: 'Directory',
			name: '\\',
			fullPath: '\\',
			parent: null,
			permanent: true,
			attributes: NtObjectAttributes.OBJ_PERMANENT | NtObjectAttributes.OBJ_CASE_INSENSITIVE,
			body: { children: new Map() },
		});
		// Root directory stays pinned for the lifetime of the executive.
		this.root.pointerCount = 1;

		this.seedNamespace();
	}

	private allocateHeader<T>(params: {
		type: NtAnyObjectType;
		name: string;
		fullPath: string | null;
		parent: NtObjectHeader<NtDirectoryObjectBody> | null;
		permanent: boolean;
		attributes: number;
		body: T;
		securityDescriptor?: NtSecurityDescriptor;
		onDelete?: (obj: NtObjectHeader<unknown>) => void;
	}): NtObjectHeader<T> {
		return {
			id: this.nextObjectId++,
			type: params.type,
			name: params.name,
			fullPath: params.fullPath,
			parent: params.parent,
			permanent: params.permanent,
			attributes: params.attributes,
			pointerCount: 0,
			handleCount: 0,
			createdAt: Date.now(),
			securityDescriptor: params.securityDescriptor,
			body: params.body,
			onDelete: params.onDelete,
		};
	}

	private seedNamespace(): void {
		for (const dirPath of PRESEEDED_DIRECTORIES) {
			this.ensurePermanentDirectory(dirPath);
		}

		// Standard NT aliases in the root and DOS devices directories.
		this.seedPermanentSymlink('\\DosDevices', '\\??');
		this.seedPermanentSymlink('\\??\\C:', '\\Device\\HarddiskVolume1');
	}

	private ensurePermanentDirectory(ntPath: string): NtObjectHeader<NtDirectoryObjectBody> {
		const norm = normalizeNtPath(ntPath);
		if (norm === '\\') return this.root;
		const parts = norm.slice(1).split('\\');
		let current = this.root;
		let currentPath = '\\';
		for (const part of parts) {
			const key = part.toLowerCase();
			let child = current.body.children.get(key);
			currentPath = joinNtPath(currentPath, part);
			if (!child) {
				child = this.allocateHeader<NtDirectoryObjectBody>({
					type: 'Directory',
					name: part,
					fullPath: currentPath,
					parent: current,
					permanent: true,
					attributes: NtObjectAttributes.OBJ_PERMANENT | NtObjectAttributes.OBJ_CASE_INSENSITIVE,
					body: { children: new Map() },
				});
				child.pointerCount = 1;
				current.body.children.set(key, child);
			}
			current = child as NtObjectHeader<NtDirectoryObjectBody>;
		}
		return current;
	}

	private seedPermanentSymlink(linkPath: string, target: string): void {
		const split = splitNtParentAndName(linkPath);
		if (!split) return;
		const parent = this.ensurePermanentDirectory(split.parentPath);
		const key = split.name.toLowerCase();
		const fullPath = joinNtPath(parent.fullPath ?? '\\', split.name);
		const existing = parent.body.children.get(key);
		if (existing && existing.type === 'SymbolicLink') {
			(existing.body as NtSymbolicLinkBody).target = normalizeNtPath(target);
			return;
		}
		const linkObj = this.allocateHeader<NtSymbolicLinkBody>({
			type: 'SymbolicLink',
			name: split.name,
			fullPath,
			parent,
			permanent: true,
			attributes: NtObjectAttributes.OBJ_PERMANENT | NtObjectAttributes.OBJ_CASE_INSENSITIVE,
			body: { target: normalizeNtPath(target) },
		});
		linkObj.pointerCount = 1;
		parent.body.children.set(key, linkObj);
	}

	private getOrCreateProcessTable(pid: number): NtProcessHandleTable {
		let table = this.processTables.get(pid);
		if (!table) {
			table = new NtProcessHandleTable(pid);
			this.processTables.set(pid, table);
		}
		return table;
	}

	private tryDeleteObject(obj: NtObjectHeader): void {
		if (obj.permanent) return;
		if (obj.handleCount > 0 || obj.pointerCount > 0) return;

		if (obj.parent && obj.name) {
			const key = obj.name.toLowerCase();
			const existing = obj.parent.body.children.get(key);
			if (existing === obj) {
				obj.parent.body.children.delete(key);
			}
			obj.parent = null;
		}

		if (obj.onDelete) {
			obj.onDelete(obj);
		}
	}

	referenceObject<T>(obj: NtObjectHeader<T>): void {
		obj.pointerCount += 1;
	}

	dereferenceObject<T>(obj: NtObjectHeader<T>): void {
		if (obj.pointerCount > 0) {
			obj.pointerCount -= 1;
		}
		this.tryDeleteObject(obj);
	}

	/**
	 * Resolve a case-insensitive NT object path, following symbolic links up to
	 * MAX_SYMLINK_DEPTH (16) hops.
	 */
	resolvePath<T = unknown>(path: string, options: NtResolveOptions = {}): NtResolveResult<T> {
		const maxDepth = options.maxDepth ?? MAX_SYMLINK_DEPTH;
		const followFinalSymlink = options.followFinalSymlink ?? true;

		if (!path || !path.trim()) {
			return {
				status: NtStatus.STATUS_OBJECT_NAME_INVALID,
				object: null,
				resolvedPath: '',
				remainingPath: '',
				symlinksFollowed: 0,
			};
		}

		let currentPath = normalizeNtPath(path);
		let symlinksFollowed = 0;

		while (true) {
			if (currentPath === '\\') {
				return {
					status: NtStatus.STATUS_SUCCESS,
					object: this.root as unknown as NtObjectHeader<T>,
					resolvedPath: '\\',
					remainingPath: '',
					symlinksFollowed,
				};
			}

			const segments = currentPath.slice(1).split('\\');
			let current: NtObjectHeader = this.root;
			let restarted = false;

			for (let i = 0; i < segments.length; i++) {
				if (current.type !== 'Directory') {
					return {
						status: NtStatus.STATUS_OBJECT_PATH_NOT_FOUND,
						object: null,
						resolvedPath: current.fullPath ?? '\\',
						remainingPath: segments.slice(i).join('\\'),
						symlinksFollowed,
					};
				}

				const seg = segments[i];
				const dirBody = current.body as NtDirectoryObjectBody;
				const next = dirBody.children.get(seg.toLowerCase());
				const isLast = i === segments.length - 1;

				if (!next) {
					return {
						status: isLast
							? NtStatus.STATUS_OBJECT_NAME_NOT_FOUND
							: NtStatus.STATUS_OBJECT_PATH_NOT_FOUND,
						object: null,
						resolvedPath: current.fullPath ?? '\\',
						remainingPath: segments.slice(i).join('\\'),
						symlinksFollowed,
					};
				}

				if (next.type === 'SymbolicLink' && (!isLast || followFinalSymlink)) {
					if (symlinksFollowed >= maxDepth) {
						return {
							status: NtExecutiveStatus.STATUS_TOO_MANY_LINKS,
							object: null,
							resolvedPath: next.fullPath ?? currentPath,
							remainingPath: segments.slice(i + 1).join('\\'),
							symlinksFollowed,
						};
					}

					const target = (next.body as NtSymbolicLinkBody).target;
					const tail = segments.slice(i + 1);
					currentPath = normalizeNtPath(
						tail.length > 0 ? `${target}\\${tail.join('\\')}` : target,
					);
					symlinksFollowed += 1;
					restarted = true;
					break;
				}

				current = next;
			}

			if (!restarted) {
				return {
					status: NtStatus.STATUS_SUCCESS,
					object: current as NtObjectHeader<T>,
					resolvedPath: current.fullPath ?? currentPath,
					remainingPath: '',
					symlinksFollowed,
				};
			}
		}
	}

	/**
	 * Create a named or unnamed NT executive object and return a handle in pid's table.
	 */
	createObject<T = unknown>(options: NtCreateObjectOptions<T>): NtObjectOperationResult<T> {
		const pid = options.pid ?? 0;
		const accessMask = options.accessMask ?? 0;
		const attributes = options.attributes ?? NtObjectAttributes.OBJ_CASE_INSENSITIVE;
		const permanent = options.permanent ?? (attributes & NtObjectAttributes.OBJ_PERMANENT) !== 0;
		const openIfExists =
			options.openIfExists ?? (attributes & NtObjectAttributes.OBJ_OPENIF) !== 0;
		const inherit = (attributes & NtObjectAttributes.OBJ_INHERIT) !== 0;

		let parent: NtObjectHeader<NtDirectoryObjectBody> | null = null;
		let name = '';
		let fullPath: string | null = null;

		if (options.path != null && options.path.trim() !== '') {
			const split = splitNtParentAndName(options.path);
			if (!split) {
				return {
					status: NtStatus.STATUS_OBJECT_NAME_INVALID,
					handle: -1,
					object: null,
				};
			}

			const parentRes = this.resolvePath<NtDirectoryObjectBody>(split.parentPath);
			if (parentRes.status !== NtStatus.STATUS_SUCCESS || !parentRes.object) {
				return {
					status:
						parentRes.status === NtStatus.STATUS_OBJECT_NAME_NOT_FOUND
							? NtStatus.STATUS_OBJECT_PATH_NOT_FOUND
							: parentRes.status,
					handle: -1,
					object: null,
				};
			}

			if (parentRes.object.type !== 'Directory') {
				return {
					status: NtStatus.STATUS_NOT_A_DIRECTORY,
					handle: -1,
					object: null,
				};
			}

			parent = parentRes.object;
			name = split.name;
			const key = name.toLowerCase();
			const existing = parent.body.children.get(key);

			if (existing) {
				if (!openIfExists) {
					return {
						status: NtStatus.STATUS_OBJECT_NAME_COLLISION,
						handle: -1,
						object: null,
					};
				}
				if (existing.type !== options.type) {
					return {
						status: NtExecutiveStatus.STATUS_OBJECT_TYPE_MISMATCH,
						handle: -1,
						object: null,
					};
				}

				const table = this.getOrCreateProcessTable(pid);
				existing.handleCount += 1;
				existing.pointerCount += 1;
				const handle = table.allocate(existing, accessMask, inherit);
				return {
					status: NtStatus.STATUS_SUCCESS,
					handle,
					object: existing as NtObjectHeader<T>,
					alreadyExisted: true,
				};
			}

			fullPath = joinNtPath(parent.fullPath ?? '\\', name);
		}

		const body =
			options.body !== undefined
				? options.body
				: options.type === 'Directory'
					? ({ children: new Map<string, NtObjectHeader>() } as unknown as T)
					: (undefined as unknown as T);

		const obj = this.allocateHeader<T>({
			type: options.type,
			name,
			fullPath,
			parent,
			permanent,
			attributes,
			body,
			securityDescriptor: options.securityDescriptor,
			onDelete: options.onDelete
				? (header) => options.onDelete?.(header as NtObjectHeader<T>)
				: undefined,
		});

		if (parent && name) {
			parent.body.children.set(name.toLowerCase(), obj);
		}

		if (permanent) {
			// Permanent objects keep a namespace reference until made temporary.
			obj.pointerCount += 1;
		}

		const table = this.getOrCreateProcessTable(pid);
		obj.handleCount += 1;
		obj.pointerCount += 1;
		const handle = table.allocate(obj, accessMask, inherit);

		return {
			status: NtStatus.STATUS_SUCCESS,
			handle,
			object: obj,
			alreadyExisted: false,
		};
	}

	/**
	 * Open an existing named NT object and allocate a handle in pid's handle table.
	 */
	openObject<T = unknown>(
		path: string,
		options: NtOpenObjectOptions = {},
	): NtObjectOperationResult<T> {
		const pid = options.pid ?? 0;
		const accessMask = options.accessMask ?? 0;
		const attributes = options.attributes ?? NtObjectAttributes.OBJ_CASE_INSENSITIVE;
		const inherit = (attributes & NtObjectAttributes.OBJ_INHERIT) !== 0;
		const followFinalSymlink =
			options.followFinalSymlink ?? (options.expectedType !== 'SymbolicLink');

		const resolved = this.resolvePath<T>(path, {
			maxDepth: options.maxSymlinkDepth ?? MAX_SYMLINK_DEPTH,
			followFinalSymlink,
		});

		if (resolved.status !== NtStatus.STATUS_SUCCESS || !resolved.object) {
			return {
				status: resolved.status,
				handle: -1,
				object: null,
			};
		}

		if (options.expectedType && resolved.object.type !== options.expectedType) {
			return {
				status: NtExecutiveStatus.STATUS_OBJECT_TYPE_MISMATCH,
				handle: -1,
				object: null,
			};
		}

		const table = this.getOrCreateProcessTable(pid);
		resolved.object.handleCount += 1;
		resolved.object.pointerCount += 1;
		const handle = table.allocate(resolved.object, accessMask, inherit);

		return {
			status: NtStatus.STATUS_SUCCESS,
			handle,
			object: resolved.object,
		};
	}

	/**
	 * Create a symbolic link object in the NT namespace.
	 */
	createSymbolicLink(
		path: string,
		target: string,
		options: NtCreateSymbolicLinkOptions = {},
	): NtObjectOperationResult<NtSymbolicLinkBody> {
		const normalizedTarget = normalizeNtPath(target);
		return this.createObject<NtSymbolicLinkBody>({
			type: 'SymbolicLink',
			path,
			body: { target: normalizedTarget },
			pid: options.pid ?? 0,
			accessMask: options.accessMask ?? 0,
			attributes: options.attributes ?? NtObjectAttributes.OBJ_CASE_INSENSITIVE,
			permanent: options.permanent ?? false,
			openIfExists: options.openIfExists ?? false,
		});
	}

	/**
	 * Duplicate an existing handle from sourcePid into targetPid.
	 */
	duplicateHandle(
		sourcePid: number,
		sourceHandle: NtHandle,
		targetPid: number,
		options: NtDuplicateHandleOptions = {},
	): NtDuplicateHandleResult {
		const sourceTable = this.processTables.get(sourcePid);
		const entry = sourceTable?.get(sourceHandle);
		if (!entry) {
			return {
				status: NtStatus.STATUS_INVALID_HANDLE,
				handle: -1,
			};
		}

		const flags = options.flags ?? 0;
		const sameAccess =
			options.sameAccess ?? (flags & DuplicateHandleOptions.DUPLICATE_SAME_ACCESS) !== 0;
		const closeSource =
			options.closeSource ?? (flags & DuplicateHandleOptions.DUPLICATE_CLOSE_SOURCE) !== 0;
		const accessMask = sameAccess ? entry.accessMask : (options.desiredAccess ?? entry.accessMask);
		const inherit = options.inherit ?? entry.inherit;

		const targetTable = this.getOrCreateProcessTable(targetPid);
		entry.object.handleCount += 1;
		entry.object.pointerCount += 1;
		const newHandle = targetTable.allocate(entry.object, accessMask, inherit);

		if (closeSource) {
			this.closeHandle(sourcePid, sourceHandle);
		}

		return {
			status: NtStatus.STATUS_SUCCESS,
			handle: newHandle,
		};
	}

	/**
	 * Close a handle in a process handle table (defaults to pid 0 when called with one argument).
	 */
	closeHandle(pidOrHandle: number, maybeHandle?: NtHandle): NtExecutiveStatusCode {
		const pid = maybeHandle === undefined ? 0 : pidOrHandle;
		const handle = maybeHandle === undefined ? pidOrHandle : maybeHandle;

		const table = this.processTables.get(pid);
		if (!table) return NtStatus.STATUS_INVALID_HANDLE;

		const entry = table.get(handle);
		if (!entry) return NtStatus.STATUS_INVALID_HANDLE;
		if (entry.protectFromClose) return NtExecutiveStatus.STATUS_HANDLE_NOT_CLOSABLE;

		table.delete(handle);
		const obj = entry.object;
		if (obj.handleCount > 0) obj.handleCount -= 1;
		if (obj.pointerCount > 0) obj.pointerCount -= 1;
		this.tryDeleteObject(obj);

		return NtStatus.STATUS_SUCCESS;
	}

	/**
	 * Retrieve the underlying object header for a process handle.
	 */
	getHandleObject<T = unknown>(
		pid: number,
		handle: NtHandle,
		expectedType?: NtAnyObjectType,
	): NtObjectHeader<T> | undefined {
		const entry = this.processTables.get(pid)?.get<T>(handle);
		if (!entry) return undefined;
		if (expectedType && entry.object.type !== expectedType) return undefined;
		return entry.object;
	}

	/**
	 * Query metadata for an open object handle.
	 */
	queryObject(pid: number, handle: NtHandle): NtObjectQueryInfo | undefined {
		const entry = this.processTables.get(pid)?.get(handle);
		if (!entry) return undefined;
		return this.buildQueryInfo(entry.object, entry.accessMask);
	}

	/**
	 * Query metadata for a named object by path (follows symlinks by default).
	 */
	queryObjectByPath(
		path: string,
		options: NtResolveOptions = {},
	): NtObjectQueryInfo | undefined {
		const resolved = this.resolvePath(path, options);
		if (resolved.status !== NtStatus.STATUS_SUCCESS || !resolved.object) return undefined;
		return this.buildQueryInfo(resolved.object, 0);
	}

	private buildQueryInfo(obj: NtObjectHeader, accessMask: number): NtObjectQueryInfo {
		const info: NtObjectQueryInfo = {
			id: obj.id,
			type: obj.type,
			name: obj.name,
			fullPath: obj.fullPath,
			handleCount: obj.handleCount,
			pointerCount: obj.pointerCount,
			permanent: obj.permanent,
			attributes: obj.attributes,
			accessMask,
			createdAt: obj.createdAt,
		};

		if (obj.type === 'SymbolicLink') {
			info.target = (obj.body as NtSymbolicLinkBody).target;
		} else if (obj.type === 'Directory') {
			info.childCount = (obj.body as NtDirectoryObjectBody).children.size;
		}

		return info;
	}

	/**
	 * List entries inside an NT object directory by path or by open handle.
	 */
	listDirectory(
		pathOrHandle: string | { pid: number; handle: NtHandle },
	): NtObjectDirectoryEntry[] | undefined {
		let dirObj: NtObjectHeader<NtDirectoryObjectBody> | null = null;

		if (typeof pathOrHandle === 'string') {
			const resolved = this.resolvePath<NtDirectoryObjectBody>(pathOrHandle);
			if (resolved.status !== NtStatus.STATUS_SUCCESS || !resolved.object) return undefined;
			if (resolved.object.type !== 'Directory') return undefined;
			dirObj = resolved.object;
		} else {
			const obj = this.getHandleObject<NtDirectoryObjectBody>(
				pathOrHandle.pid,
				pathOrHandle.handle,
				'Directory',
			);
			if (!obj) return undefined;
			dirObj = obj;
		}

		const out: NtObjectDirectoryEntry[] = [];
		for (const child of dirObj.body.children.values()) {
			const entry: NtObjectDirectoryEntry = {
				name: child.name,
				type: child.type,
				fullPath: child.fullPath ?? joinNtPath(dirObj.fullPath ?? '\\', child.name),
			};
			if (child.type === 'SymbolicLink') {
				entry.target = (child.body as NtSymbolicLinkBody).target;
			}
			out.push(entry);
		}

		out.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
		return out;
	}

	/**
	 * List all open handles belonging to a process.
	 */
	listProcessHandles(pid: number): NtProcessHandleEntry[] {
		return this.processTables.get(pid)?.list() ?? [];
	}

	/**
	 * Close all open handles owned by a terminating process.
	 */
	closeProcessHandles(pid: number): number {
		const table = this.processTables.get(pid);
		if (!table) return 0;
		const handles = table.list().map((entry) => entry.handle);
		let closed = 0;
		for (const h of handles) {
			if (this.closeHandle(pid, h) === NtStatus.STATUS_SUCCESS) {
				closed += 1;
			}
		}
		this.processTables.delete(pid);
		return closed;
	}

	/**
	 * Mark a permanent object temporary so it is removed once all handles and pointers close.
	 */
	makeTemporaryObject(pid: number, handle: NtHandle): NtExecutiveStatusCode {
		const obj = this.getHandleObject(pid, handle);
		if (!obj) return NtStatus.STATUS_INVALID_HANDLE;
		if (obj.permanent) {
			obj.permanent = false;
			if (obj.pointerCount > 0) obj.pointerCount -= 1;
			this.tryDeleteObject(obj);
		}
		return NtStatus.STATUS_SUCCESS;
	}

	setDrive(letter: string, posixRoot: string): void {
		const key = letter.trim().toUpperCase().replace(/:$/, '');
		if (!/^[A-Z]$/.test(key)) {
			throw new Error(`Invalid drive letter: ${letter}`);
		}
		this.drives.set(key, normalizePosixPath(posixRoot));

		// Mirror drive letter mapping into \??\<Letter>: in the NT namespace.
		const deviceName = key === 'C' ? '\\Device\\HarddiskVolume1' : `\\Device\\Drive_${key}`;
		this.ensurePermanentDirectory(deviceName);
		this.seedPermanentSymlink(`\\??\\${key}:`, deviceName);
	}

	getDrive(letter: string): string | undefined {
		const key = letter.trim().toUpperCase().replace(/:$/, '');
		return this.drives.get(key);
	}

	listDrives(): Array<{ letter: string; target: string }> {
		return [...this.drives.entries()]
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([letter, target]) => ({ letter: `${letter}:`, target }));
	}

	/**
	 * Translate a Windows or NT namespace path into a POSIX VFS path.
	 * Supports C:\..., Z:\..., \??\C:\..., \\?\C:\..., \DosDevices\C:\...,
	 * \Device\HarddiskVolume1\..., relative Windows paths, and POSIX paths.
	 */
	windowsToPosix(inputPath: string, cwdPosix = `${this.prefix}/drive_c/Users/user`): string {
		let p = inputPath.trim();
		if (!p) return normalizePosixPath(cwdPosix);

		// Strip Win32 extended-length and NT DosDevices prefixes.
		if (p.startsWith('\\\\?\\') || p.startsWith('\\??\\')) {
			p = p.slice(4);
		} else if (/^\\DosDevices\\/i.test(p)) {
			p = p.slice('\\DosDevices\\'.length);
		} else if (/^\\Device\\HarddiskVolume1(\\|$)/i.test(p)) {
			const rest = p.slice('\\Device\\HarddiskVolume1'.length);
			p = 'C:' + (rest.startsWith('\\') ? rest : '\\' + rest);
		}

		// Already an absolute POSIX path (not starting with a drive letter).
		if (p.startsWith('/') && !/^\/[A-Za-z]:/.test(p)) {
			return normalizePosixPath(p);
		}

		// Drive-letter path: C:, C:\foo, C:/foo, C:relative.
		const driveMatch = /^([A-Za-z]):(.*)$/.exec(p);
		if (driveMatch) {
			const letter = driveMatch[1].toUpperCase();
			const rest = driveMatch[2].replace(/\\/g, '/');
			const root = this.drives.get(letter) ?? `${this.prefix}/drive_${letter.toLowerCase()}`;
			if (!rest || rest === '/') {
				return normalizePosixPath(root);
			}
			const trimmedRest = rest.startsWith('/') ? rest.slice(1) : rest;
			if (root === '/') {
				return normalizePosixPath('/' + trimmedRest);
			}
			return normalizePosixPath(`${root}/${trimmedRest}`);
		}

		// Rooted on current drive (e.g. \Windows\System32).
		if (p.startsWith('\\')) {
			const curWin = this.posixToWindows(cwdPosix);
			const curDrive = curWin[0]?.toUpperCase() || 'C';
			const root = this.drives.get(curDrive) ?? `${this.prefix}/drive_c`;
			const rest = p.replace(/\\/g, '/').replace(/^\/+/, '');
			return normalizePosixPath(root === '/' ? `/${rest}` : `${root}/${rest}`);
		}

		// Relative path.
		const rel = p.replace(/\\/g, '/');
		const base = normalizePosixPath(cwdPosix);
		return normalizePosixPath(base === '/' ? `/${rel}` : `${base}/${rel}`);
	}

	/**
	 * Translate a POSIX VFS path into a Windows drive-letter path.
	 * Maps ${prefix}/drive_c -> C:\ and other paths -> Z:\ (or matching custom drive).
	 */
	posixToWindows(posixPath: string, cwdPosix = '/home/user'): string {
		let abs = posixPath.trim();
		if (!abs) abs = cwdPosix;
		if (!abs.startsWith('/')) {
			abs = `${normalizePosixPath(cwdPosix)}/${abs}`;
		}
		abs = normalizePosixPath(abs);

		// Prefer the longest non-root drive match first (e.g. C: before Z:).
		const candidates = [...this.drives.entries()]
			.filter(([, target]) => target !== '/')
			.sort(([, a], [, b]) => b.length - a.length);

		for (const [letter, target] of candidates) {
			if (abs === target) {
				return `${letter}:\\`;
			}
			if (abs.startsWith(target + '/')) {
				const rel = abs.slice(target.length + 1).replace(/\//g, '\\');
				return `${letter}:\\${rel}`;
			}
		}

		// Fallback to Z: mapped to /.
		if (abs === '/') return 'Z:\\';
		return `Z:\\${abs.slice(1).replace(/\//g, '\\')}`;
	}

	/**
	 * Auto-bootstrap the Wine/LiberNT prefix directory tree in the VFS.
	 */
	async bootstrapPrefix(fs: NtFsLike): Promise<void> {
		if (this.bootstrapped) {
			if (await fs.exists(`${this.prefix}/drive_c/Windows/System32`)) {
				return;
			}
		}

		const driveC = `${this.prefix}/drive_c`;
		const dirs = [
			this.prefix,
			`${this.prefix}/dosdevices`,
			driveC,
			`${driveC}/Windows`,
			`${driveC}/Windows/System32`,
			`${driveC}/Windows/System32/drivers`,
			`${driveC}/Windows/System32/drivers/etc`,
			`${driveC}/Windows/SysWOW64`,
			`${driveC}/Windows/Temp`,
			`${driveC}/Program Files`,
			`${driveC}/Program Files (x86)`,
			`${driveC}/ProgramData`,
			`${driveC}/Users`,
			`${driveC}/Users/user`,
			`${driveC}/Users/user/Desktop`,
			`${driveC}/Users/user/Documents`,
			`${driveC}/Users/user/AppData`,
			`${driveC}/Users/user/AppData/Local`,
			`${driveC}/Users/user/AppData/Local/Temp`,
			`${driveC}/Temp`,
		];

		// one recursive mkdir per leaf directory, all in flight at once: on the OPFS
		// guest fs every call queues behind the desktop's own file traffic, and the
		// serial exists-then-mkdir walk cost about a second of each desktop launch
		const leaves = dirs.filter((d) => !dirs.some((other) => other.startsWith(`${d}/`)));
		const winIni = `${driveC}/Windows/win.ini`;
		const hostsPath = `${driveC}/Windows/System32/drivers/etc/hosts`;
		await Promise.all(
			leaves.map((dir) =>
				fs.mkdir(dir, { recursive: true }).catch(async (err: unknown) => {
					if (!(await fs.exists(dir))) throw err;
				}),
			),
		);
		const [hasWinIni, hasHosts] = await Promise.all([fs.exists(winIni), fs.exists(hostsPath)]);
		await Promise.all([
			hasWinIni
				? undefined
				: fs.writeFile(
						winIni,
						'[windows]\r\nload=\r\nrun=\r\n[Desktop]\r\nWallpaper=(None)\r\n[LiberNT]\r\nRuntime=nt-compat-ts\r\n',
					),
			hasHosts ? undefined : fs.writeFile(hostsPath, '127.0.0.1 localhost\r\n::1 localhost\r\n'),
		]);

		this.bootstrapped = true;
	}
}
