// Lightweight Electron-compatible IPC and contextBridge implementation.

export interface IpcMainEvent {
	sender: {
		send(channel: string, ...args: unknown[]): void;
	};
	reply(channel: string, ...args: unknown[]): void;
	returnValue?: unknown;
}

export interface IpcMainInvokeEvent {
	sender: {
		send(channel: string, ...args: unknown[]): void;
	};
}

export interface IpcRendererEvent {
	sender: IpcRenderer;
}

export type IpcMainHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown | Promise<unknown>;
export type IpcMainListener = (event: IpcMainEvent, ...args: unknown[]) => void;
export type IpcRendererListener = (event: IpcRendererEvent, ...args: unknown[]) => void;

export interface IpcMain {
	handle(channel: string, listener: IpcMainHandler): void;
	handleOnce(channel: string, listener: IpcMainHandler): void;
	removeHandler(channel: string): void;
	on(channel: string, listener: IpcMainListener): IpcMain;
	once(channel: string, listener: IpcMainListener): IpcMain;
	off(channel: string, listener: IpcMainListener): IpcMain;
	removeListener(channel: string, listener: IpcMainListener): IpcMain;
	removeAllListeners(channel?: string): IpcMain;
}

export interface IpcRenderer {
	invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;
	send(channel: string, ...args: unknown[]): void;
	on(channel: string, listener: IpcRendererListener): IpcRenderer;
	once(channel: string, listener: IpcRendererListener): IpcRenderer;
	removeListener(channel: string, listener: IpcRendererListener): IpcRenderer;
}

export interface ContextBridge {
	exposeInMainWorld(apiKey: string, api: unknown): void;
	getExposed(apiKey: string): unknown;
	clearExposed?(apiKey?: string): void;
}

export interface IpcBus {
	ipcMain: IpcMain;
	ipcRenderer: IpcRenderer;
	emitToRenderer(channel: string, ...args: unknown[]): void;
	sendFromSender(sender: unknown, channel: string, ...args: unknown[]): void;
	invokeFromSender<T = unknown>(sender: unknown, channel: string, ...args: unknown[]): Promise<T>;
}

export function createIpcBus(): IpcBus {
	const handlers = new Map<string, IpcMainHandler>();
	const mainListeners = new Map<string, Set<IpcMainListener>>();
	const rendererListeners = new Map<string, Set<IpcRendererListener>>();

	const emitToRenderer = (channel: string, ...args: unknown[]): void => {
		const listeners = rendererListeners.get(channel);
		if (!listeners || listeners.size === 0) return;
		const event: IpcRendererEvent = { sender: renderer };
		for (const listener of [...listeners]) {
			try {
				listener(event, ...args);
			} catch (err) {
				console.error(`[electron/ipc] renderer listener error on '${channel}':`, err);
			}
		}
	};

	const senderRef = {
		send: (channel: string, ...args: unknown[]): void => {
			emitToRenderer(channel, ...args);
		},
	};

	const main: IpcMain = {
		handle(channel: string, listener: IpcMainHandler): void {
			handlers.set(channel, listener);
		},
		handleOnce(channel: string, listener: IpcMainHandler): void {
			handlers.set(channel, (event, ...args) => {
				handlers.delete(channel);
				return listener(event, ...args);
			});
		},
		removeHandler(channel: string): void {
			handlers.delete(channel);
		},
		on(channel: string, listener: IpcMainListener): IpcMain {
			let set = mainListeners.get(channel);
			if (!set) {
				set = new Set();
				mainListeners.set(channel, set);
			}
			set.add(listener);
			return main;
		},
		once(channel: string, listener: IpcMainListener): IpcMain {
			const wrapper: IpcMainListener = (event, ...args) => {
				main.off(channel, wrapper);
				listener(event, ...args);
			};
			return main.on(channel, wrapper);
		},
		off(channel: string, listener: IpcMainListener): IpcMain {
			const set = mainListeners.get(channel);
			if (set) {
				set.delete(listener);
				if (set.size === 0) mainListeners.delete(channel);
			}
			return main;
		},
		removeListener(channel: string, listener: IpcMainListener): IpcMain {
			return main.off(channel, listener);
		},
		removeAllListeners(channel?: string): IpcMain {
			if (channel === undefined) {
				mainListeners.clear();
			} else {
				mainListeners.delete(channel);
			}
			return main;
		},
	};

	const invokeFromSender = async <T = unknown>(
		sender: unknown,
		channel: string,
		...args: unknown[]
	): Promise<T> => {
		const handler = handlers.get(channel);
		if (!handler) {
			throw new Error(`No handler registered for IPC channel '${channel}'`);
		}
		const resolvedSender = (sender ?? senderRef) as IpcMainInvokeEvent['sender'];
		const event: IpcMainInvokeEvent = { sender: resolvedSender };
		return (await handler(event, ...args)) as T;
	};

	const sendFromSender = (sender: unknown, channel: string, ...args: unknown[]): void => {
		const set = mainListeners.get(channel);
		if (!set || set.size === 0) return;
		const resolvedSender = (sender ?? senderRef) as IpcMainEvent['sender'];
		const event: IpcMainEvent = {
			sender: resolvedSender,
			reply: (replyChannel: string, ...replyArgs: unknown[]) => {
				if (typeof resolvedSender.send === 'function') {
					resolvedSender.send(replyChannel, ...replyArgs);
				} else {
					emitToRenderer(replyChannel, ...replyArgs);
				}
			},
		};
		for (const listener of [...set]) {
			try {
				listener(event, ...args);
			} catch (err) {
				console.error(`[electron/ipc] main listener error on '${channel}':`, err);
			}
		}
	};

	const renderer: IpcRenderer = {
		async invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
			return await invokeFromSender<T>(senderRef, channel, ...args);
		},
		send(channel: string, ...args: unknown[]): void {
			sendFromSender(senderRef, channel, ...args);
		},
		on(channel: string, listener: IpcRendererListener): IpcRenderer {
			let set = rendererListeners.get(channel);
			if (!set) {
				set = new Set();
				rendererListeners.set(channel, set);
			}
			set.add(listener);
			return renderer;
		},
		once(channel: string, listener: IpcRendererListener): IpcRenderer {
			const wrapper: IpcRendererListener = (event, ...args) => {
				renderer.removeListener(channel, wrapper);
				listener(event, ...args);
			};
			return renderer.on(channel, wrapper);
		},
		removeListener(channel: string, listener: IpcRendererListener): IpcRenderer {
			const set = rendererListeners.get(channel);
			if (set) {
				set.delete(listener);
				if (set.size === 0) rendererListeners.delete(channel);
			}
			return renderer;
		},
	};

	return {
		ipcMain: main,
		ipcRenderer: renderer,
		emitToRenderer,
		sendFromSender,
		invokeFromSender,
	};
}

function freezeExposedValue<T>(value: T): T {
	if (value === null || typeof value !== 'object') {
		return value;
	}
	try {
		if (Array.isArray(value)) {
			return Object.freeze([...value]) as unknown as T;
		}
		const proto = Object.getPrototypeOf(value);
		if (proto === Object.prototype || proto === null) {
			return Object.freeze({ ...(value as Record<string, unknown>) }) as unknown as T;
		}
		return Object.freeze(value);
	} catch {
		return value;
	}
}

const exposedApis = new Map<string, unknown>();

export const contextBridge: ContextBridge = {
	exposeInMainWorld(apiKey: string, api: unknown): void {
		if (!apiKey || typeof apiKey !== 'string') {
			throw new TypeError('contextBridge.exposeInMainWorld requires a non-empty string key');
		}
		const frozen = freezeExposedValue(api);
		exposedApis.set(apiKey, frozen);
	},
	getExposed(apiKey: string): unknown {
		return exposedApis.get(apiKey);
	},
	clearExposed(apiKey?: string): void {
		if (apiKey === undefined) {
			exposedApis.clear();
		} else {
			exposedApis.delete(apiKey);
		}
	},
};

const defaultBus = createIpcBus();
export const ipcMain: IpcMain = defaultBus.ipcMain;
export const ipcRenderer: IpcRenderer = defaultBus.ipcRenderer;
export const emitDefaultIpcToRenderer = defaultBus.emitToRenderer;
