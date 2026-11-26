// Shared session registry contract. Backing objects stay on the host page.
import { fsError } from './guestFs';

export interface BlockInfo {
	path: string; name: string; major: number; minor: number; size: number;
	sectorSize: number; readOnly: boolean; backingName: string;
	parent?: string; partition?: number; offset: number;
}
export interface BlockDevice {
	info: BlockInfo;
	read(offset: number, length: number): Promise<Uint8Array>;
	write(offset: number, bytes: Uint8Array): Promise<void>;
	flush(): Promise<void>;
	discard?(offset:number,length:number):Promise<void>;
}
interface BlockLease { device: BlockDevice; release(): void | Promise<void> }
export interface RetainedFileBacking {
	readonly name:string;readonly size:number;readonly readOnly:boolean;
	read(offset:number,length:number):Promise<Uint8Array>;
	write(offset:number,bytes:Uint8Array):Promise<void>;
	flush():Promise<void>;
	close?():Promise<void>;
}
export interface RetainedFileLease {backing:RetainedFileBacking;release():void}
export interface SessionSystemBusProviders {
	[key:string]:unknown;
	rescan?(path:string):Promise<unknown>;
}
export interface SessionBlockRegistry {
	attachLoop?(backing:RetainedFileBacking,options?:{offset?:number;size?:number;readOnly?:boolean;partscan?:boolean}):BlockInfo;
	detachLoop?(path:string):Promise<void>;
	list(): BlockInfo[];
	acquire(path: string, options: {exclusive?: boolean; readOnly?: boolean}): BlockLease;
	procPartitions(): string;
	procMounts(): string;
	sysBlock(): Record<string, string | null>;
	subscribe(listener: () => void): () => void;
}
let registry: SessionBlockRegistry | undefined;
let systemProviders:SessionSystemBusProviders={};
const listeners = new Set<() => void>();
const bindings = new Map<number, {device: BlockDevice; opens: number; ended: boolean}>();
export function installSessionBlockRegistry(value: SessionBlockRegistry,providers?:SessionSystemBusProviders): void {
	if (registry === value) {
		if(providers)systemProviders={...systemProviders,...providers};
		return;
	}
	if (registry) throw Error('session block registry already installed');
	registry = value;
	if(providers)systemProviders={...providers};
	value.subscribe(() => { for (const listener of listeners) listener(); });
	for (const listener of listeners) listener();
}
// The bus receives the exact installed registry and owner-supplied providers.
// Never instantiate a second registry here or publish fabricated operations.
export function sessionSystemBusContext(drain?:()=>Promise<void>) {
	const installed=registry;
	if(!installed)return undefined;
	const providers={...systemProviders};
	// LoopSetup alone consumes the transferred open-description lease. Only
	// the registry's backing close (detach) releases it after success.
	if(installed.attachLoop&&installed.detachLoop)providers.loopSetup=async({fdLease,options}:{
		fdLease:RetainedFileLease;options:ReadonlyArray<readonly [string,{signature:string;value:unknown}]>
	})=>{
		const spec:{offset?:number;size?:number;readOnly?:boolean;partscan?:boolean}={};
		const seen=new Set<string>();
		let noPartScan=false;
		for(const [name,variant] of options){
			if(seen.has(name))throw fsError('EINVAL','duplicate LoopSetup option',name);
			seen.add(name);
			if(['read-only','no-part-scan','auth.no_user_interaction'].includes(name)){
				if(variant.signature!=='b'||typeof variant.value!=='boolean')throw fsError('EINVAL','LoopSetup option',name);
				if(name==='read-only')spec.readOnly=variant.value;
				if(name==='no-part-scan')noPartScan=variant.value;
			}else if(name==='offset'||name==='size'){
				if(variant.signature!=='t'||typeof variant.value!=='bigint'||variant.value<0n||variant.value>BigInt(Number.MAX_SAFE_INTEGER))
					throw fsError('EINVAL','LoopSetup option',name);
				if(name==='offset'||variant.value!==0n)spec[name]=Number(variant.value);
			}else throw fsError('EOPNOTSUPP','LoopSetup option',name);
		}
		// A default partition scan must not be advertised if the real
		// block provider has not been registered.
		if(!noPartScan&&!providers.rescan)throw fsError('ENOSYS','LoopSetup partition scan');
		spec.partscan=!noPartScan;
		let released=false;
		const backing:RetainedFileBacking={
			...fdLease.backing,
			async close(){if(released)return;released=true;fdLease.release();await drain?.();}
		};
		const info=installed.attachLoop!(backing,spec);
		// Linux attaches the loop even when the partition scan cannot
		// discover a usable table. A scan failure is diagnostic, not a
		// release of a backing that the live registry now owns.
		if(spec.partscan){
			try{await providers.rescan!(info.path);}
			catch(error){console.warn('LoopSetup partition scan failed',info.path,error);}
		}
		return info;
	};
	return {registry:installed,providers};
}
export function onBlockChange(listener: () => void): () => void {
	listeners.add(listener); return () => { listeners.delete(listener); };
}
export const blockInfo = (path: string): BlockInfo | undefined => registry?.list().find(d => d.path === path);
export const blockSnapshot = () => ({
	devices: registry?.list() ?? [],
	partitions: registry?.procPartitions() ?? 'major minor  #blocks  name\n\n',
	mounts: registry?.procMounts() ?? '',
	sys: registry?.sysBlock() ?? {'/sys/block': null},
});
export const blockPath = (path: string) => /^\/dev\/loop\d+(?:p\d+)?$/.test(path);
export const blockRdev = ({major,minor}: BlockInfo) => ((major & 0xfff) << 8 | (minor & 0xff) | ((minor & ~0xff) << 12)) >>> 0;
export function bindBlockLease(pid: number, device: BlockDevice): () => void {
	if (!Number.isSafeInteger(pid) || pid <= 0 || bindings.has(pid) || !blockInfo(device.info.path)) throw fsError('EINVAL','bind block lease',device.info.path);
	const binding = {device,opens:0,ended:false};
	bindings.set(pid,binding);
	return () => { binding.ended=true; if(!binding.opens)bindings.delete(pid); };
}
export function openBlock(path: string, flags: number, pid: number): BlockLease {
	const info=blockInfo(path);
	if(!info || !registry) throw fsError('ENOENT','open',path);
	const write=(flags&3)!==0;
	if (write && info.readOnly) throw fsError('EROFS','open',path);
	const binding=bindings.get(pid);
	if(binding && !binding.ended && binding.device.info.path===path) {
		if(write&&binding.device.info.readOnly)throw fsError('EROFS','open',path);
		binding.opens++;
		let closed=false;
		return {device:binding.device,release(){if(closed)return;closed=true;if(--binding.opens===0&&binding.ended)bindings.delete(pid);}};
	}
	return registry.acquire(path,{readOnly:!write});
}
export function blockIoctl(device: BlockDevice, req: number): Uint8Array {
	const out=new Uint8Array((req===0x80081272||req===0x80041272)?8:4), view=new DataView(out.buffer);
	if(req===0x80081272||req===0x80041272)view.setBigUint64(0,BigInt(device.info.size),true);
	else if(req===0x1268)view.setInt32(0,device.info.sectorSize,true);
	else if(req===0x125e)view.setInt32(0,device.info.readOnly?1:0,true);
	else throw fsError('ENOTTY','ioctl',device.info.path);
	return out;
}
export async function blockRangeIoctl(device:BlockDevice,req:number,flags:number,bytes:Uint8Array|null):Promise<Uint8Array> {
	if(req!==0x1277&&req!==0x127f)return blockIoctl(device,req);
	const path=device.info.path;
	if((flags&3)===0||device.info.readOnly)throw fsError('EBADF','ioctl',path);
	if(!bytes||bytes.length!==16)throw fsError('EINVAL','ioctl',path);
	const view=new DataView(bytes.buffer,bytes.byteOffset,16);
	const offset=view.getBigUint64(0,true),length=view.getBigUint64(8,true);
	const sector=BigInt(device.info.sectorSize);
	if(offset%sector||length%sector||offset+length>BigInt(device.info.size))throw fsError('EINVAL','ioctl',path);
	const start=Number(offset),n=Number(length);
	if(req===0x1277&&device.discard)await device.discard(start,n);
	else {
		// Image-backed logical discard returns zeros. A backing which
		// cannot punch holes must not claim physical storage reclamation.
		const zero=new Uint8Array(65536);
		for(let at=0;at<n;at+=zero.length)await device.write(start+at,zero.subarray(0,Math.min(zero.length,n-at)));
	}
	await device.flush();
	return new Uint8Array(0);
}
export type { BlockLease };
