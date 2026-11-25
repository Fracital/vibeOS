// xfconf 4.21.2, xfconf/xfconf-channel.c.
// LGPL-2.0-only. Copyright (c) 2016 Ali Abdallah, 2007-2008 Brian Tarricone.
// GObject property bindings and C varargs / named structs not implemented.
import type { Bus, Variant } from './types';
import { XfconfCache } from './xfconfCache';
import type { XfconfScalar, XfconfTransport, XfconfValue } from './xfconfCache';

const service = 'org.xfce.Xfconf';
const objectPath = '/org/xfce/Xfconf';
const missingErrors = new Set([service + '.Error.PropertyNotFound', service + '.Error.ChannelNotFound']);

function missing(error: unknown): boolean {
	if (typeof error !== 'object' || error === null) return false;
	return ('name' in error && missingErrors.has(String(error.name))) ||
		('dbusName' in error && missingErrors.has(String(error.dbusName)));
}

export function variantFor(value: XfconfValue, signature?: string, elementSignature?: string | readonly string[]): Variant {
	if (Array.isArray(value)) {
		const type = signature ?? 'av';
		if(elementSignature!==undefined&&type!=='av')throw Error('Element signatures require an av array');
		if(Array.isArray(elementSignature)&&elementSignature.length!==value.length)throw Error('Array element signature count mismatch');
		return { signature: type, value: type === 'av' ? value.map((item,i) => variantFor(item,typeof elementSignature==='string'?elementSignature:elementSignature?.[i])) : structuredClone(value) };
	}
	if(elementSignature!==undefined)throw Error('Element signatures require an array');
	const type = signature ?? (typeof value === 'boolean' ? 'b' : typeof value === 'string' ? 's' :
		typeof value === 'bigint' ? (value < 0n ? 'x' : 't') : Number.isInteger(value) && value >= -2147483648 && value <= 2147483647 ? 'i' : 'd');
	return { signature: type, value };
}

function unwrap(value: Variant | undefined): XfconfValue | undefined {
	if (!value) return undefined;
	if (value.signature === 'av') return (value.value as Variant[]).map(item => unwrap(item) as XfconfScalar);
	return structuredClone(value.value) as XfconfValue;
}

export class BusXfconfTransport implements XfconfTransport {
	constructor(private readonly bus: Bus) {}
	private call(method: string, signature: string, args: unknown[]): Promise<unknown[]> {
		return this.bus.call(service, objectPath, service, method, signature, args);
	}
	async listChannels():Promise<string[]>{
		const [value]=await this.call('ListChannels','',[]);
		return value as string[];
	}
	async isPropertyLocked(channel:string,path:string):Promise<boolean>{
		const [value]=await this.call('IsPropertyLocked','ss',[channel,path]);
		return value as boolean;
	}
	async get(channel: string, path: string): Promise<Variant | undefined> {
		try {
			const [value] = await this.call('GetProperty', 'ss', [channel, path]);
			return value as Variant;
		} catch (error) {
			if (missing(error)) return undefined;
			throw error;
		}
	}
	async getAll(channel: string, base: string): Promise<Record<string, Variant>> {
		const [value] = await this.call('GetAllProperties', 'ss', [channel, base]);
		return Array.isArray(value) ? Object.fromEntries(value as [string, Variant][]) : value as Record<string, Variant>;
	}
	async set(channel: string, path: string, value: Variant): Promise<void> {
		await this.call('SetProperty', 'ssv', [channel, path, value]);
	}
	async reset(channel: string, path: string, recursive: boolean): Promise<void> {
		await this.call('ResetProperty', 'ssb', [channel, path, recursive]);
	}
	subscribe(callback: (channel: string, path: string, value: Variant | undefined) => void): () => void {
		return this.bus.subscribe({ sender: service, path: objectPath, interfaceName: service }, signal => {
			const [channel, path, value] = signal.args;
			if (typeof channel !== 'string' || typeof path !== 'string') return;
			if (signal.member === 'PropertyChanged') callback(channel, path, value as Variant);
			if (signal.member === 'PropertyRemoved') callback(channel, path, undefined);
		});
	}
}

type ChangeHandler = (channel: XfconfChannel, path: string, value: XfconfValue | undefined) => void;
type VariantChangeHandler = (channel:XfconfChannel,path:string,value:Variant|undefined)=>void;

export class XfconfChannel {
	private readonly cache: XfconfCache;
	private readonly handlers = new Map<number, { signal: string; callback: ChangeHandler | VariantChangeHandler }>();
	private nextId = 1;

	constructor(readonly name: string, private readonly transport: XfconfTransport, private readonly uncached = false) {
		this.cache = new XfconfCache(name, transport, (path, value) => this.propertyChanged(path, value));
	}

	receive(path: string, value: Variant | undefined): void {
		if (this.uncached) this.propertyChanged(path, value);
		else this.cache.receive(path, value);
	}
	private propertyChanged(path: string, value: Variant | undefined): void {
		for (const [id, handler] of [...this.handlers]) {
			if(!this.handlers.has(id))continue;
			if(handler.signal==='property-changed-variant'||handler.signal==='property-changed-variant::'+path)
				(handler.callback as VariantChangeHandler)(this,path,structuredClone(value));
			else if(handler.signal==='property-changed'||handler.signal==='property-changed::'+path)
				(handler.callback as ChangeHandler)(this,path,unwrap(value));
		}
	}
	connect(signal:'property-changed-variant'|`property-changed-variant::${string}`,callback:VariantChangeHandler):number;
	connect(signal:string,callback:ChangeHandler):number;
	connect(signal:string,callback:ChangeHandler|VariantChangeHandler):number {
		const id = this.nextId++;
		this.handlers.set(id, { signal, callback });
		return id;
	}
	disconnect(id: number): void { this.handlers.delete(id); }
	async getProperty<T = XfconfValue>(path: string, fallback?: T): Promise<T | undefined> {
		return (unwrap(await this.getPropertyVariant(path)) as T | undefined) ?? fallback;
	}
	getCached<T = XfconfValue>(path: string, fallback?: T): T | undefined {
		return (unwrap(this.cache.cached(path)) as T | undefined) ?? fallback;
	}
	async setProperty(path: string, value: XfconfValue, signature?: string,elementSignature?:string|readonly string[]): Promise<void> {
		await this.setPropertyVariant(path, variantFor(value, signature,elementSignature));
	}
	getPropertyVariant(path:string):Promise<Variant|undefined>{return this.uncached?this.transport.get(this.name,path):this.cache.lookup(path);}
	getPropertiesVariants(base='/'):Promise<Record<string,Variant>>{return this.uncached?this.transport.getAll(this.name,base):this.cache.prefetch(base);}
	setPropertyVariant(path:string,value:Variant):Promise<void>{return this.uncached?this.transport.set(this.name,path,structuredClone(value)):this.cache.set(path,structuredClone(value));}
	async isPropertyLocked(path:string):Promise<boolean>{
		if(!this.transport.isPropertyLocked)throw Error('Xfconf lock inspection is unavailable');
		return this.transport.isPropertyLocked(this.name,path);
	}
	async resetProperty(path: string, recursive = false): Promise<void> { if(this.uncached)await this.transport.reset(this.name,path,recursive);else await this.cache.reset(path,recursive); }
	async hasProperty(path: string): Promise<boolean> { return (await this.getPropertyVariant(path)) !== undefined; }
	async getProperties(base = '/'): Promise<Record<string, XfconfValue>> {
		const entries = Object.entries(await this.getPropertiesVariants(base));
		return Object.fromEntries(entries.map(([path, value]) => [path, unwrap(value)!]));
	}
	async prefetch(base = '/'): Promise<void> { await this.getPropertiesVariants(base); }
}

export class XfconfClient {
	private readonly channels = new Map<string, XfconfChannel>();
	private readonly unsubscribe: () => void;
	constructor(private readonly transport: XfconfTransport) {
		this.unsubscribe = transport.subscribe((channel, path, value) => this.channels.get(channel)?.receive(path, value));
	}
	async listChannels():Promise<string[]>{
		if(!this.transport.listChannels)throw Error('Xfconf channel enumeration is unavailable');
		return this.transport.listChannels();
	}
	channel(name: string): XfconfChannel {
		let channel = this.channels.get(name);
		if (!channel) {
			channel = new XfconfChannel(name, this.transport);
			this.channels.set(name, channel);
		}
		return channel;
	}
	// xfconf-query is a distinct guest process per invocation. Do not inherit
	// the shell's optimistic writes, completed snapshots or delayed echoes.
	openQueryChannel(name: string): {channel: XfconfChannel; close(): void} {
		const channel = new XfconfChannel(name, this.transport, true);
		const off = this.transport.subscribe((source,path,value) => {
			if(source === name) channel.receive(path,value);
		});
		return {channel,close:off};
	}
	dispose(): void { this.unsubscribe(); this.channels.clear(); }
}
