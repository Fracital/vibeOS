// NT LPC/ALPC Inter-Process Message Bus (modeled on ReactOS/LibreNT ntoskrnl/lpc/).
// Integrates with NtObjectManager to register and resolve named ports such as
// \SmApiPort, \Windows\ApiPort, \LsaAuthenticationPort, and \RPC Control\*.

import {
	NtExecutiveStatus,
	NtObjectAttributes,
	normalizeNtPath,
	type NtExecutiveStatusCode,
	type NtObjectHeader,
	type NtObjectManager,
} from './objectManager';
import { NtStatus, type NtHandle } from './types';

export const WELL_KNOWN_ALPC_PORTS = {
	SM_API_PORT: '\\SmApiPort',
	WINDOWS_API_PORT: '\\Windows\\ApiPort',
	LSA_AUTH_PORT: '\\LsaAuthenticationPort',
	RPC_EPMAPPER: '\\RPC Control\\epmapper',
	RPC_LRPC: '\\RPC Control\\OLE',
} as const;

export type LpcMessageType =
	| 'LPC_REQUEST'
	| 'LPC_REPLY'
	| 'LPC_DATAGRAM'
	| 'LPC_CONNECTION_REQUEST'
	| 'LPC_PORT_CLOSED'
	| 'LPC_CLIENT_DIED';

export interface AlpcMessage<TPayload = unknown> {
	messageId: number;
	type: LpcMessageType;
	clientPid: number;
	clientTid: number;
	opcode: number | string;
	payload: TPayload;
	portName: string;
	connectionId: number;
	timestamp: number;
}

export interface AlpcMessageInput<TPayload = unknown> {
	opcode: number | string;
	payload?: TPayload;
	clientPid?: number;
	clientTid?: number;
	messageId?: number;
}

export interface AlpcReply<TResult = unknown> {
	messageId: number;
	status: NtExecutiveStatusCode;
	opcode: number | string;
	payload: TResult;
	serverPid: number;
	timestamp: number;
}

export interface AlpcReplyInput<TResult = unknown> {
	status?: NtExecutiveStatusCode;
	payload?: TResult;
}

export interface AlpcConnectionRequest {
	portName: string;
	clientPid: number;
	clientTid: number;
	connectData?: unknown;
}

export interface AlpcHandlerContext {
	portName: string;
	connectionId: number;
	serverPid: number;
	clientPid: number;
	clientTid: number;
}

export type AlpcPortHandler<TReq = unknown, TReply = unknown> = (
	message: AlpcMessage<TReq>,
	context: AlpcHandlerContext,
) => AlpcReplyInput<TReply> | Promise<AlpcReplyInput<TReply>> | TReply | Promise<TReply> | void;

export interface AlpcCreatePortOptions {
	serverPid?: number;
	maxMessageLength?: number;
	permanent?: boolean;
	acceptConnection?: (request: AlpcConnectionRequest) => boolean;
	onDisconnect?: (connectionId: number, clientPid: number) => void;
}

export interface AlpcCreatePortResult {
	status: NtExecutiveStatusCode;
	portHandle: NtHandle;
	portName: string;
	serverPid: number;
}

export interface AlpcConnectPortOptions {
	clientTid?: number;
	connectData?: unknown;
}

export interface AlpcConnectPortResult {
	status: NtExecutiveStatusCode;
	portHandle: NtHandle;
	connectionId: number;
	serverPid: number;
	portName: string;
}

export interface AlpcSendResult {
	status: NtExecutiveStatusCode;
	messageId: number;
}

export interface AlpcPortStats {
	portName: string;
	serverPid: number;
	open: boolean;
	activeConnections: number;
	totalConnections: number;
	requestsHandled: number;
	datagramsReceived: number;
}

export interface AlpcPortInfo {
	portName: string;
	serverPid: number;
	open: boolean;
	activeConnections: number;
}

interface AlpcServerPortRecord {
	id: number;
	portName: string;
	serverPid: number;
	serverHandle: NtHandle;
	objectHeader: NtObjectHeader<AlpcPortObjectBody>;
	handler: AlpcPortHandler<unknown, unknown>;
	maxMessageLength: number;
	open: boolean;
	acceptConnection?: (request: AlpcConnectionRequest) => boolean;
	onDisconnect?: (connectionId: number, clientPid: number) => void;
	connections: Set<AlpcConnectionRecord>;
	totalConnections: number;
	requestsHandled: number;
	datagramsReceived: number;
}

interface AlpcConnectionRecord {
	connectionId: number;
	clientPid: number;
	clientTid: number;
	clientHandle: NtHandle;
	serverPort: AlpcServerPortRecord;
	connected: boolean;
	connectData?: unknown;
}

export interface AlpcPortObjectBody {
	kind: 'server' | 'client';
	portName: string;
	serverPortId: number;
	connectionId?: number;
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
	return (
		value !== null &&
		(typeof value === 'object' || typeof value === 'function') &&
		typeof (value as { then?: unknown }).then === 'function'
	);
}

function normalizeReplyOutput<TReply>(
	raw: AlpcReplyInput<TReply> | TReply | void,
): { status: NtExecutiveStatusCode; payload: TReply } {
	if (raw === undefined) {
		return {
			status: NtStatus.STATUS_SUCCESS,
			payload: undefined as unknown as TReply,
		};
	}

	if (
		raw !== null &&
		typeof raw === 'object' &&
		('status' in raw || 'payload' in raw) &&
		Object.keys(raw as Record<string, unknown>).every((k) => k === 'status' || k === 'payload')
	) {
		const typed = raw as AlpcReplyInput<TReply>;
		return {
			status: typed.status ?? NtStatus.STATUS_SUCCESS,
			payload: typed.payload as TReply,
		};
	}

	return {
		status: NtStatus.STATUS_SUCCESS,
		payload: raw as TReply,
	};
}

export class AlpcBus {
	readonly objectManager: NtObjectManager;

	private nextServerPortId = 1;
	private nextConnectionId = 1;
	private nextMessageId = 1;

	private readonly serverPortsById = new Map<number, AlpcServerPortRecord>();
	private readonly serverPortsByPath = new Map<string, AlpcServerPortRecord>();
	private readonly connectionsById = new Map<number, AlpcConnectionRecord>();

	constructor(objectManager: NtObjectManager) {
		this.objectManager = objectManager;
	}

	/**
	 * Create a named LPC/ALPC server port registered in NtObjectManager.
	 */
	createPort<TReq = unknown, TReply = unknown>(
		name: string,
		handler: AlpcPortHandler<TReq, TReply>,
		options: AlpcCreatePortOptions = {},
	): AlpcCreatePortResult {
		const portName = normalizeNtPath(name);
		const serverPid = options.serverPid ?? 0;
		const serverPortId = this.nextServerPortId++;

		const body: AlpcPortObjectBody = {
			kind: 'server',
			portName,
			serverPortId,
		};

		const created = this.objectManager.createObject<AlpcPortObjectBody>({
			type: 'Port',
			path: portName,
			body,
			pid: serverPid,
			attributes:
				NtObjectAttributes.OBJ_CASE_INSENSITIVE |
				(options.permanent ? NtObjectAttributes.OBJ_PERMANENT : 0),
			permanent: options.permanent ?? false,
			onDelete: () => {
				const rec = this.serverPortsById.get(serverPortId);
				if (rec) {
					this.teardownServerPort(rec);
				}
			},
		});

		if (created.status !== NtStatus.STATUS_SUCCESS || !created.object) {
			return {
				status: created.status,
				portHandle: -1,
				portName,
				serverPid,
			};
		}

		const record: AlpcServerPortRecord = {
			id: serverPortId,
			portName: created.object.fullPath ?? portName,
			serverPid,
			serverHandle: created.handle,
			objectHeader: created.object,
			handler: handler as AlpcPortHandler<unknown, unknown>,
			maxMessageLength: options.maxMessageLength ?? 65536,
			open: true,
			acceptConnection: options.acceptConnection,
			onDisconnect: options.onDisconnect,
			connections: new Set(),
			totalConnections: 0,
			requestsHandled: 0,
			datagramsReceived: 0,
		};

		this.serverPortsById.set(serverPortId, record);
		this.serverPortsByPath.set(record.portName.toLowerCase(), record);

		return {
			status: NtStatus.STATUS_SUCCESS,
			portHandle: created.handle,
			portName: record.portName,
			serverPid,
		};
	}

	/**
	 * Connect a client process to a named ALPC port (resolving symlinks through NtObjectManager).
	 */
	connectPort(
		name: string,
		clientPid: number,
		options: AlpcConnectPortOptions = {},
	): AlpcConnectPortResult {
		const resolved = this.objectManager.resolvePath<AlpcPortObjectBody>(name);
		if (resolved.status !== NtStatus.STATUS_SUCCESS || !resolved.object) {
			return {
				status: resolved.status,
				portHandle: -1,
				connectionId: -1,
				serverPid: -1,
				portName: normalizeNtPath(name),
			};
		}

		if (resolved.object.type !== 'Port' || resolved.object.body?.kind !== 'server') {
			return {
				status: NtExecutiveStatus.STATUS_OBJECT_TYPE_MISMATCH,
				portHandle: -1,
				connectionId: -1,
				serverPid: -1,
				portName: resolved.resolvedPath,
			};
		}

		const serverPort = this.serverPortsById.get(resolved.object.body.serverPortId);
		if (!serverPort || !serverPort.open) {
			return {
				status: NtExecutiveStatus.STATUS_PORT_DISCONNECTED,
				portHandle: -1,
				connectionId: -1,
				serverPid: -1,
				portName: resolved.resolvedPath,
			};
		}

		const clientTid = options.clientTid ?? clientPid;
		if (serverPort.acceptConnection) {
			const accepted = serverPort.acceptConnection({
				portName: serverPort.portName,
				clientPid,
				clientTid,
				connectData: options.connectData,
			});
			if (!accepted) {
				return {
					status: NtExecutiveStatus.STATUS_PORT_CONNECTION_REFUSED,
					portHandle: -1,
					connectionId: -1,
					serverPid: serverPort.serverPid,
					portName: serverPort.portName,
				};
			}
		}

		const connectionId = this.nextConnectionId++;
		const clientBody: AlpcPortObjectBody = {
			kind: 'client',
			portName: serverPort.portName,
			serverPortId: serverPort.id,
			connectionId,
		};

		const clientObj = this.objectManager.createObject<AlpcPortObjectBody>({
			type: 'Port',
			body: clientBody,
			pid: clientPid,
			onDelete: () => {
				const conn = this.connectionsById.get(connectionId);
				if (conn && conn.connected) {
					conn.connected = false;
					conn.serverPort.connections.delete(conn);
					this.connectionsById.delete(connectionId);
					conn.serverPort.onDisconnect?.(connectionId, conn.clientPid);
				}
			},
		});

		if (clientObj.status !== NtStatus.STATUS_SUCCESS) {
			return {
				status: clientObj.status,
				portHandle: -1,
				connectionId: -1,
				serverPid: serverPort.serverPid,
				portName: serverPort.portName,
			};
		}

		const connection: AlpcConnectionRecord = {
			connectionId,
			clientPid,
			clientTid,
			clientHandle: clientObj.handle,
			serverPort,
			connected: true,
			connectData: options.connectData,
		};

		serverPort.connections.add(connection);
		serverPort.totalConnections += 1;
		this.connectionsById.set(connectionId, connection);

		return {
			status: NtStatus.STATUS_SUCCESS,
			portHandle: clientObj.handle,
			connectionId,
			serverPid: serverPort.serverPid,
			portName: serverPort.portName,
		};
	}

	private resolveClientConnection(
		portHandle: NtHandle,
		clientPid?: number,
	): { connection: AlpcConnectionRecord | null; status: NtExecutiveStatusCode } {
		if (clientPid !== undefined) {
			const obj = this.objectManager.getHandleObject<AlpcPortObjectBody>(
				clientPid,
				portHandle,
				'Port',
			);
			if (!obj || obj.body?.kind !== 'client' || obj.body.connectionId === undefined) {
				return { connection: null, status: NtExecutiveStatus.STATUS_INVALID_PORT_HANDLE };
			}
			const conn = this.connectionsById.get(obj.body.connectionId);
			if (!conn || !conn.connected || !conn.serverPort.open) {
				return { connection: null, status: NtExecutiveStatus.STATUS_PORT_DISCONNECTED };
			}
			return { connection: conn, status: NtStatus.STATUS_SUCCESS };
		}

		// When clientPid is omitted, match the active connection owning this handle.
		let matched: AlpcConnectionRecord | null = null;
		for (const conn of this.connectionsById.values()) {
			if (conn.clientHandle === portHandle) {
				matched = conn;
			}
		}

		if (!matched) {
			return { connection: null, status: NtExecutiveStatus.STATUS_INVALID_PORT_HANDLE };
		}
		if (!matched.connected || !matched.serverPort.open) {
			return { connection: null, status: NtExecutiveStatus.STATUS_PORT_DISCONNECTED };
		}
		return { connection: matched, status: NtStatus.STATUS_SUCCESS };
	}

	private buildEnvelope<TReq>(
		conn: AlpcConnectionRecord,
		type: LpcMessageType,
		msg: AlpcMessageInput<TReq>,
	): AlpcMessage<TReq> {
		return {
			messageId: msg.messageId ?? this.nextMessageId++,
			type,
			clientPid: msg.clientPid ?? conn.clientPid,
			clientTid: msg.clientTid ?? conn.clientTid,
			opcode: msg.opcode,
			payload: msg.payload as TReq,
			portName: conn.serverPort.portName,
			connectionId: conn.connectionId,
			timestamp: Date.now(),
		};
	}

	/**
	 * Send an LPC/ALPC request and await the server reply (supports sync and async handlers).
	 */
	async requestWaitReply<TReq = unknown, TReply = unknown>(
		portHandle: NtHandle,
		msg: AlpcMessageInput<TReq>,
		clientPid?: number,
	): Promise<AlpcReply<TReply>> {
		const effectivePid = clientPid ?? msg.clientPid;
		const { connection, status } = this.resolveClientConnection(portHandle, effectivePid);
		const messageId = msg.messageId ?? this.nextMessageId++;

		if (!connection) {
			return {
				messageId,
				status,
				opcode: msg.opcode,
				payload: undefined as unknown as TReply,
				serverPid: -1,
				timestamp: Date.now(),
			};
		}

		const envelope = this.buildEnvelope(connection, 'LPC_REQUEST', { ...msg, messageId });
		const context: AlpcHandlerContext = {
			portName: connection.serverPort.portName,
			connectionId: connection.connectionId,
			serverPid: connection.serverPort.serverPid,
			clientPid: envelope.clientPid,
			clientTid: envelope.clientTid,
		};

		try {
			connection.serverPort.requestsHandled += 1;
			const rawResult = await connection.serverPort.handler(envelope, context);
			const normalized = normalizeReplyOutput<TReply>(
				rawResult as AlpcReplyInput<TReply> | TReply | void,
			);
			return {
				messageId: envelope.messageId,
				status: normalized.status,
				opcode: envelope.opcode,
				payload: normalized.payload,
				serverPid: connection.serverPort.serverPid,
				timestamp: Date.now(),
			};
		} catch {
			return {
				messageId: envelope.messageId,
				status: NtExecutiveStatus.STATUS_LPC_REPLY_LOST,
				opcode: envelope.opcode,
				payload: undefined as unknown as TReply,
				serverPid: connection.serverPort.serverPid,
				timestamp: Date.now(),
			};
		}
	}

	/**
	 * Synchronous LPC/ALPC request/reply for synchronous kernel and HLE syscall paths.
	 * Returns STATUS_PENDING if the port handler returns a Promise.
	 */
	requestWaitReplySync<TReq = unknown, TReply = unknown>(
		portHandle: NtHandle,
		msg: AlpcMessageInput<TReq>,
		clientPid?: number,
	): AlpcReply<TReply> {
		const effectivePid = clientPid ?? msg.clientPid;
		const { connection, status } = this.resolveClientConnection(portHandle, effectivePid);
		const messageId = msg.messageId ?? this.nextMessageId++;

		if (!connection) {
			return {
				messageId,
				status,
				opcode: msg.opcode,
				payload: undefined as unknown as TReply,
				serverPid: -1,
				timestamp: Date.now(),
			};
		}

		const envelope = this.buildEnvelope(connection, 'LPC_REQUEST', { ...msg, messageId });
		const context: AlpcHandlerContext = {
			portName: connection.serverPort.portName,
			connectionId: connection.connectionId,
			serverPid: connection.serverPort.serverPid,
			clientPid: envelope.clientPid,
			clientTid: envelope.clientTid,
		};

		try {
			connection.serverPort.requestsHandled += 1;
			const rawResult = connection.serverPort.handler(envelope, context);
			if (isPromiseLike(rawResult)) {
				return {
					messageId: envelope.messageId,
					status: NtStatus.STATUS_PENDING,
					opcode: envelope.opcode,
					payload: undefined as unknown as TReply,
					serverPid: connection.serverPort.serverPid,
					timestamp: Date.now(),
				};
			}

			const normalized = normalizeReplyOutput<TReply>(
				rawResult as AlpcReplyInput<TReply> | TReply | void,
			);
			return {
				messageId: envelope.messageId,
				status: normalized.status,
				opcode: envelope.opcode,
				payload: normalized.payload,
				serverPid: connection.serverPort.serverPid,
				timestamp: Date.now(),
			};
		} catch {
			return {
				messageId: envelope.messageId,
				status: NtExecutiveStatus.STATUS_LPC_REPLY_LOST,
				opcode: envelope.opcode,
				payload: undefined as unknown as TReply,
				serverPid: connection.serverPort.serverPid,
				timestamp: Date.now(),
			};
		}
	}

	/**
	 * Send a one-way LPC/ALPC datagram message without waiting for a reply.
	 */
	sendMessage<TReq = unknown>(
		portHandle: NtHandle,
		msg: AlpcMessageInput<TReq>,
		clientPid?: number,
	): AlpcSendResult {
		const effectivePid = clientPid ?? msg.clientPid;
		const { connection, status } = this.resolveClientConnection(portHandle, effectivePid);
		const messageId = msg.messageId ?? this.nextMessageId++;

		if (!connection) {
			return { status, messageId };
		}

		const envelope = this.buildEnvelope(connection, 'LPC_DATAGRAM', { ...msg, messageId });
		const context: AlpcHandlerContext = {
			portName: connection.serverPort.portName,
			connectionId: connection.connectionId,
			serverPid: connection.serverPort.serverPid,
			clientPid: envelope.clientPid,
			clientTid: envelope.clientTid,
		};

		connection.serverPort.datagramsReceived += 1;
		try {
			const res = connection.serverPort.handler(envelope, context);
			if (isPromiseLike(res)) {
				Promise.resolve(res).catch(() => {
					// Datagrams do not propagate handler failures back to the sender.
				});
			}
		} catch {
			// Datagrams are fire-and-forget.
		}

		return {
			status: NtStatus.STATUS_SUCCESS,
			messageId: envelope.messageId,
		};
	}

	/**
	 * Disconnect a client ALPC port and close its handle in NtObjectManager.
	 */
	disconnectPort(portHandle: NtHandle, clientPid?: number): NtExecutiveStatusCode {
		const { connection, status } = this.resolveClientConnection(portHandle, clientPid);
		if (!connection) return status;

		connection.connected = false;
		connection.serverPort.connections.delete(connection);
		this.connectionsById.delete(connection.connectionId);
		this.objectManager.closeHandle(connection.clientPid, connection.clientHandle);
		connection.serverPort.onDisconnect?.(connection.connectionId, connection.clientPid);

		return NtStatus.STATUS_SUCCESS;
	}

	/**
	 * Close a listening server port and disconnect all active clients.
	 */
	closeServerPort(nameOrHandle: string | NtHandle, serverPid = 0): NtExecutiveStatusCode {
		let record: AlpcServerPortRecord | undefined;

		if (typeof nameOrHandle === 'string') {
			record = this.serverPortsByPath.get(normalizeNtPath(nameOrHandle).toLowerCase());
		} else {
			const obj = this.objectManager.getHandleObject<AlpcPortObjectBody>(
				serverPid,
				nameOrHandle,
				'Port',
			);
			if (obj && obj.body?.kind === 'server') {
				record = this.serverPortsById.get(obj.body.serverPortId);
			}
		}

		if (!record) return NtExecutiveStatus.STATUS_INVALID_PORT_HANDLE;

		this.teardownServerPort(record);
		this.objectManager.closeHandle(record.serverPid, record.serverHandle);
		return NtStatus.STATUS_SUCCESS;
	}

	private teardownServerPort(record: AlpcServerPortRecord): void {
		if (!record.open) return;
		record.open = false;
		this.serverPortsById.delete(record.id);
		this.serverPortsByPath.delete(record.portName.toLowerCase());

		for (const conn of [...record.connections]) {
			conn.connected = false;
			record.connections.delete(conn);
			this.connectionsById.delete(conn.connectionId);
			record.onDisconnect?.(conn.connectionId, conn.clientPid);
		}
	}

	listPorts(): AlpcPortInfo[] {
		return [...this.serverPortsById.values()]
			.map((p) => ({
				portName: p.portName,
				serverPid: p.serverPid,
				open: p.open,
				activeConnections: p.connections.size,
			}))
			.sort((a, b) => a.portName.toLowerCase().localeCompare(b.portName.toLowerCase()));
	}

	getPortStats(name: string): AlpcPortStats | undefined {
		const rec = this.serverPortsByPath.get(normalizeNtPath(name).toLowerCase());
		if (!rec) return undefined;
		return {
			portName: rec.portName,
			serverPid: rec.serverPid,
			open: rec.open,
			activeConnections: rec.connections.size,
			totalConnections: rec.totalConnections,
			requestsHandled: rec.requestsHandled,
			datagramsReceived: rec.datagramsReceived,
		};
	}
}
